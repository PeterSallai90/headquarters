package app.headquarters.mobile.core

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface RelayStatus {
    data object Connected : RelayStatus
    data object Offline : RelayStatus
    data object KeyRejected : RelayStatus
    data class Locked(val minutes: Int) : RelayStatus
    data object CertificateError : RelayStatus
    data object NotARelay : RelayStatus
}

/** A status in the words of the screens. */
internal fun statusText(status: RelayStatus): String = when (status) {
    RelayStatus.Connected -> "connected"
    RelayStatus.Offline -> "offline"
    RelayStatus.KeyRejected -> "key rejected"
    is RelayStatus.Locked ->
        "locked, try again in ${status.minutes} ${if (status.minutes == 1) "minute" else "minutes"}"
    RelayStatus.CertificateError -> "certificate error"
    RelayStatus.NotARelay -> "not a channel relay"
}

/** What [StatusChecker.first] did: it sent the request itself, or took over what another one found out. */
internal sealed interface First<out T> {
    class Sent<T>(val answer: T) : First<T>
    class Taken(val status: RelayStatus) : First<Nothing>
}

/** Checks PCs side by side, with one running first request per PC. */
class StatusChecker internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val http: RelayCheck,
    private val work: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long,
) {
    constructor(store: PcStore, box: SecretBox) : this(store, box, RelayHttp(), now = System::currentTimeMillis)

    /** What a running request was started for: a changed PC gets a request of its own. */
    private data class Running(val id: PcId, val address: String, val readKey: List<Byte>)

    /** Completed with what the request found out; null when it found out nothing. */
    private val running = HashMap<Running, CompletableDeferred<RelayStatus?>>()
    private val unreadable = ConcurrentHashMap.newKeySet<PcId>()
    private val known = MutableStateFlow<Map<PcId, RelayStatus>>(emptyMap())

    /** The last known status of each PC; a PC without one is not in the map. */
    val statuses: StateFlow<Map<PcId, RelayStatus>> = known.asStateFlow()

    /**
     * Returns when every check has ended.
     *
     * @param manual true for "Check connection", which always sends; an automatic check skips a PC
     *   whose key was rejected or that is still locked
     */
    suspend fun checkAll(manual: Boolean) {
        val pcs = withContext(work) { store.load().pcs }
        val ids = pcs.map { it.id }.toSet()
        // After "Check connection" no old result is shown as if it were the new one.
        known.update { all -> if (manual) emptyMap() else all.filterKeys { it in ids } }
        coroutineScope {
            for (pc in pcs) launch { check(pc, manual) }
        }
    }

    /** The automatic check of one PC. A check of it that is already running counts. */
    internal suspend fun checkOne(id: PcId) {
        val pc = withContext(work) { store.load().pcs.find { it.id == id } } ?: return
        check(pc, manual = false)
    }

    /** What another request to this PC found out. */
    internal fun report(id: PcId, status: RelayStatus) {
        known.update { it + (id to status) }
    }

    /** The PC was changed or removed: what was known about it no longer counts. */
    internal fun forget(id: PcId) {
        unreadable.remove(id)
        known.update { it - id }
    }

    /** True when the stored read key of this PC could not be decrypted. */
    internal fun readKeyUnreadable(id: PcId): Boolean = id in unreadable

    private suspend fun check(pc: Pc, manual: Boolean) {
        if (!manual) {
            if (pc.readKeyRejected) return report(pc.id, RelayStatus.KeyRejected)
            val left = pc.lockedUntil - now()
            if (left > 0) return report(pc.id, RelayStatus.Locked(minutesFor(left, 60_000)))
        }
        val first = first(pc, send = { ask(pc) }, statusOf = { it })
        if (first is First.Taken) record(pc, first.status)
    }

    /**
     * The first request to a PC, shared by the check and the message loop: the relay counts every wrong
     * key, so while one of them is asking, the other one waits and takes over what it found out. When
     * that told nothing (an old relay, or the request was given up), the one that waited sends its own.
     *
     * @param statusOf what an answer says about the PC; null when it says nothing
     */
    internal suspend fun <T> first(pc: Pc, send: suspend () -> T, statusOf: (T) -> RelayStatus?): First<T> {
        val key = Running(pc.id, pc.address, pc.readKey.ct.toList())
        while (true) {
            val mine = CompletableDeferred<RelayStatus?>()
            val earlier = synchronized(running) {
                running[key].also { if (it == null) running[key] = mine }
            }
            if (earlier != null) {
                return First.Taken(earlier.await() ?: continue)
            }
            var found: RelayStatus? = null
            try {
                val answer = send()
                found = statusOf(answer)
                return First.Sent(answer)
            } finally {
                synchronized(running) { running.remove(key) }
                mine.complete(found)
            }
        }
    }

    /** The request of the status check. Null when nothing was sent: the stored key cannot be read. */
    private suspend fun ask(pc: Pc): RelayStatus? {
        val readKey = withContext(work) { runCatching { box.open(pc.id, pc.readKey) }.getOrNull() }
        if (readKey == null) {
            unreadable.add(pc.id)
            report(pc.id, RelayStatus.KeyRejected)
            return null
        }
        unreadable.remove(pc.id)
        val status = try {
            http.events(pc.address, readKey)
        } finally {
            readKey.bytes.fill(0)
        }
        record(pc, status)
        return status
    }

    /**
     * Records what a request to [pc] found out. The answer counts only if the PC is still there with
     * the same address and key; false when it is not.
     */
    internal suspend fun record(pc: Pc, status: RelayStatus): Boolean {
        var current = false
        withContext(work) {
            runCatching {
                store.update(pc.id) { stored ->
                    if (!stored.sameAccess(pc)) {
                        stored
                    } else {
                        current = true
                        stored.after(status, now())
                    }
                }
            }
        }
        if (current) report(pc.id, status)
        return current
    }
}

internal fun Pc.sameAccess(other: Pc): Boolean =
    address == other.address && readKey.ct.contentEquals(other.readKey.ct)

/** What a status means for later automatic requests. */
internal fun Pc.after(status: RelayStatus, now: Long): Pc = when (status) {
    RelayStatus.Connected -> copy(readKeyRejected = false, lockedUntil = 0)
    RelayStatus.KeyRejected -> copy(readKeyRejected = true)
    is RelayStatus.Locked -> copy(lockedUntil = now + status.minutes * 60_000L)
    else -> this
}
