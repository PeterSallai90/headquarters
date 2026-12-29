package app.headquarters.mobile.core

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Whether a write code is stored for a PC. */
internal enum class CodeState { Has, None, Lost }

/** What the sync knows about one PC. [messages] are oldest first. */
internal class PcMessages(
    val id: PcId,
    val name: String,
    val messages: List<Message>,
    /** Who listens; null when that is unknown. */
    val presence: Presence?,
    val writeCode: CodeState,
    /** Null before the first answer. */
    val status: RelayStatus?,
    /** When the messages were last up to date; null: never. */
    val updatedAt: Long?,
    /** Connected, a cursor is known and no first page of a full load is shown: nothing is missing. */
    val complete: Boolean,
) {
    /** What is shown of it may be out of date. */
    val old: Boolean get() = status != null && status != RelayStatus.Connected

    /** Still at its first check or load. */
    val starting: Boolean get() = status == null || (status == RelayStatus.Connected && updatedAt == null)
}

/**
 * [pcs] in the order of the stored list, without later entries of the same PC. [read] is false until
 * the list was read once.
 */
internal class SyncState(val read: Boolean, val pcs: List<PcMessages>)

private const val PAGE = 50
private const val SKIP_LIMIT = 20
private const val POLL_SECONDS = 25
private const val PAUSE_MILLIS = 250L
private const val FIRST_BACK_OFF_MILLIS = 5_000L
private const val LONGEST_BACK_OFF_MILLIS = 60_000L
private const val LONGEST_BACKGROUND_BACK_OFF_MILLIS = 300_000L

/** 5 s shifted by this is above the longest wait. */
private const val LONGEST_SHIFT = 6

/** The loop starts again from the top. */
private class Restart : Exception()

/** The loop is over until the owner does something. */
private class Ended : Exception()

/**
 * Keeps the messages of every stored PC up to date (ADR 0017): one loop per PC while the app is
 * visible or the notification service runs. It only reads from the PCs; what a write changed is told
 * to it.
 *
 * Confined to the one thread of [scope] (the main thread in the app), so it needs no locks of its
 * own; files, Keystore and list are touched in [work].
 */
class MessageSync internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val checker: StatusChecker,
    private val cache: MessageCache,
    private val relay: RelayReads,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val now: () -> Long,
) {
    constructor(
        store: PcStore,
        box: SecretBox,
        checker: StatusChecker,
        cache: MessageCache,
        scope: CoroutineScope,
        work: CoroutineDispatcher,
    ) : this(store, box, checker, cache, RelayHttp(), scope, work, System::currentTimeMillis)

    /** What is kept of one PC in memory. */
    private class Entry(val id: PcId, var address: String) {
        var name = ""
        var writeCode = CodeState.None
        var job: Job? = null

        /** What the newest loop remembers. */
        var run: Run? = null

        /** Ends a wait early. */
        val nudge = Channel<Unit>(Channel.CONFLATED)

        /** The cache file was read. */
        var loaded = false

        /** The PC was removed: nothing is saved any more. */
        var forgotten = false

        var machineId: String? = null

        /** The relay itself told [machineId] since the app started. */
        var confirmed = false

        /** The messages and the cursor belong together: the messages may be ahead, never behind. */
        var messages: List<Message> = emptyList()
        var cursor: String? = null
        var updatedAt: Long? = null

        /** The first page of a full load, shown while the rest is loaded. */
        var firstPage: List<Message>? = null

        /** Load everything again. */
        var full = false

        var presence: Presence? = null
        var status: RelayStatus? = null

        /** To be saved now, and to be saved when the loop ends. */
        var changed = false
        var touched = false

        /** Drops the messages; the PC id stays. */
        fun empty() {
            messages = emptyList()
            firstPage = null
            cursor = null
            updatedAt = null
            presence = null
            changed = false
            touched = false
        }
    }

    /** What one loop remembers between its requests. */
    private class Run(
        /** "Refresh": one request is sent although the key was rejected or the PC is locked. */
        var manual: Boolean,
    ) {
        var failures = 0
        var resets = 0

        /** The relay took the key since the loop last started from the top. */
        var accepted = false
    }

    private val entries = HashMap<PcId, Entry>()
    private var order = emptyList<PcId>()
    private var listRead = false
    private var visible = false

    /** The notification service runs. */
    private var background = false
    private val running: Boolean get() = visible || background

    private var cleaned = false
    private val reconciling = Mutex()

    /** Held by whoever reads or writes the file of a PC: a loop holds it as long as it runs. */
    private val locks = HashMap<PcId, Mutex>()

    /** PCs whose new address or key the status check is trying: no loop for them until it has ended. */
    private val trying = HashMap<PcId, Any>()

    private val duplicates = MutableStateFlow<Map<PcId, PcId>>(emptyMap())
    private val known = MutableStateFlow(SyncState(false, emptyList()))

    /** A later entry for a PC, to the earlier one. */
    val samePc: StateFlow<Map<PcId, PcId>> = duplicates.asStateFlow()

    internal val state: StateFlow<SyncState> = known.asStateFlow()

    /**
     * The app became visible: the caches are shown at once, then each PC is updated. Loops that run
     * already for the service start again, as after a change of the network.
     */
    fun show() {
        if (visible) return
        visible = true
        reconcile(manual = false, again = background)
    }

    /** The app is no longer visible: every request is cancelled, unless the service still wants them. */
    fun hide() {
        visible = false
        quieten()
    }

    /** The notification service runs: the loops also run without a screen. */
    fun startBackground() {
        if (background) return
        background = true
        if (!visible) reconcile(manual = false)
    }

    /** The notification service ended. While the app is visible nothing changes. */
    fun stopBackground() {
        if (!background) return
        background = false
        if (!visible) quieten()
    }

    /** Ends a poll on a connection that may be dead, and every wait. */
    fun networkChanged() {
        if (running) entries.values.forEach(::startAgain)
    }

    private fun quieten() {
        entries.values.forEach {
            if (!background) it.job?.cancel()
            it.presence = null
        }
        publish()
    }

    /**
     * Starts a running loop again from the top. One whose key was not accepted yet is not interrupted,
     * because the relay would count a wrong key twice; only its waiting ends.
     */
    private fun startAgain(entry: Entry) {
        val run = entry.run ?: return
        if (entry.job?.isActive != true) return
        if (run.accepted) {
            entry.job?.cancel()
            start(entry, manual = false)
        } else {
            run.failures = 0
            entry.nudge.trySend(Unit)
        }
    }

    /** The stored list or a status may have changed: new PCs are read, waiting loops try again. */
    fun wake() {
        if (running) reconcile(manual = false)
    }

    /** "Refresh": every PC is loaded again, completely. */
    fun refresh() {
        if (running) reconcile(manual = true)
    }

    /**
     * A PC was saved with a new address or read key. The relay counts every wrong key, so the new one
     * is tried by one request, the status check, and this PC's loop starts after it. A check that the
     * list starts at the same time joins that request. No other PC waits.
     */
    fun checkFirst(id: PcId) {
        // Nothing is sent from here while neither the app nor the service wants it.
        if (!running) return
        entries[id]?.let {
            it.job?.cancel()
            it.presence = null
        }
        val mine = Any()
        trying[id] = mine
        scope.launch {
            try {
                checker.checkOne(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The loop finds out by itself.
            } finally {
                // A later save has a check of its own to wait for.
                if (trying[id] === mine) trying.remove(id)
            }
            wake()
        }
    }

    /** The PC was removed, or its address changed: its loop ends and its cache goes. */
    fun forget(id: PcId) {
        val entry = entries.remove(id)
        entry?.forgotten = true
        entry?.job?.cancel()
        release(id)
        duplicates.update { it - id }
        publish()
        scope.launch {
            lockOf(id).withLock { withContext(work) { runCatching { cache.delete(id) } } }
        }
    }

    /** The app is visible. */
    internal val isVisible: Boolean get() = visible

    /** False once the PC was removed or its address changed, until it is read again. */
    internal fun has(id: PcId): Boolean = id in entries

    /** The newest known version of a message. */
    internal fun find(pc: PcId, id: String): Message? =
        entries[pc]?.let { entry -> (entry.firstPage ?: entry.messages).find { it.id == id } }

    /** The relay took the answer. A version of the relay that came first stays. */
    internal fun answered(pc: PcId, id: String, answer: Answer) {
        if (find(pc, id)?.isOpenQuestion != true) return
        applied(pc) { all ->
            all.map { if (it.id == id && it.isOpenQuestion) it.copy(state = "answered", answer = answer) else it }
        }
    }

    /** The relay stored a new message. A version of the relay that came first stays. */
    internal fun added(pc: PcId, message: Message) {
        if (find(pc, message.id) != null) return
        applied(pc) { all -> if (all.any { it.id == message.id }) all else keep(byTime(all + message)) }
    }

    /** The message is not on the PC any more. */
    internal fun removed(pc: PcId, id: String) = applied(pc) { all -> all.filterNot { it.id == id } }

    /**
     * Applies what a write changed, without moving the cursor: the messages may be ahead of it, so the
     * relay's own version comes with the next change (ADR 0017, rule 9).
     */
    private fun applied(pc: PcId, change: (List<Message>) -> List<Message>) {
        val entry = entries[pc] ?: return
        entry.messages = change(entry.messages)
        entry.firstPage = entry.firstPage?.let(change)
        entry.changed = true
        publish()
    }

    /**
     * Reads this PC again at once: its loop starts anew, because a poll on a dead connection lasts long.
     * As with every start, nothing is sent to a PC that rejected the key or is locked.
     */
    internal fun reload(id: PcId) {
        if (!running) return
        val entry = entries[id] ?: return
        entry.job?.cancel()
        start(entry, manual = false)
    }

    private fun lockOf(id: PcId): Mutex = locks.getOrPut(id) { Mutex() }

    /** Brings the loops in line with the stored list. */
    private fun reconcile(manual: Boolean, again: Boolean = false) {
        scope.launch {
            reconciling.withLock {
                if (!running) return@withLock
                val stored = withContext(work) { store.load().pcs }
                val ids = stored.map { it.id }.toSet()
                if (!cleaned) {
                    withContext(work) { runCatching { cache.cleanUp(ids) } }
                    cleaned = true
                }
                (entries.keys - ids).forEach(::forget)
                order = stored.map { it.id }
                for (pc in stored) {
                    val entry = entries.getOrPut(pc.id) { Entry(pc.id, pc.address) }
                    entry.name = pc.name
                    entry.writeCode = when {
                        pc.writeCodeLost -> CodeState.Lost
                        pc.writeCode == null -> CodeState.None
                        else -> CodeState.Has
                    }
                    if (!entry.loaded) load(entry)
                }
                // Everything that was kept is shown before the first request.
                listRead = true
                publish()
                if (running) {
                    stored.forEach { pc ->
                        val entry = entries[pc.id] ?: return@forEach
                        if (again && entry.job?.isActive == true) startAgain(entry) else start(entry, manual)
                    }
                }
            }
        }
    }

    private suspend fun load(entry: Entry) {
        val cached = lockOf(entry.id).withLock {
            withContext(work) { runCatching { cache.load(entry.id) }.getOrNull() }
        }
        entry.loaded = true
        if (cached == null) return
        entry.machineId = cached.machineId
        entry.messages = cached.messages
        entry.cursor = cached.cursor
        entry.updatedAt = cached.updatedAt.takeIf { it > 0 }
    }

    /** Never two loops for one PC: a new one waits until the old one has ended. */
    private fun start(entry: Entry, manual: Boolean) {
        if (entry.id in trying) {
            // "Refresh" is not lost: the loop loads everything when it starts.
            if (manual) entry.full = true
            return
        }
        if (!manual) {
            if (entry.job?.isActive == true) {
                entry.nudge.trySend(Unit)
                return
            }
            // A later entry of a PC stays ended as long as the earlier one is as it was.
            if (entry.confirmed && entry.id in duplicates.value) return
        }
        entry.job?.cancel()
        if (manual) entry.full = true
        val run = Run(manual)
        entry.run = run
        entry.job = scope.launch {
            lockOf(entry.id).withLock { run(entry, run) }
        }
    }

    private suspend fun run(entry: Entry, run: Run) {
        try {
            while (true) {
                try {
                    follow(entry, run)
                } catch (e: Restart) {
                    // From the top.
                } catch (e: Ended) {
                    return
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // Nothing is known to end here; if something does, the app must not stop.
                    run.manual = false
                    show(entry, RelayStatus.NotARelay)
                    pause(entry, backOffMillis(++run.failures))
                }
            }
        } finally {
            withContext(NonCancellable) { save(entry) }
        }
    }

    /** Asks who the PC is, loads what is missing, then waits for changes. Ends only by throwing. */
    private suspend fun follow(entry: Entry, run: Run): Nothing {
        entry.nudge.tryReceive()
        run.accepted = false
        identify(entry, run)
        // The first look is answered at once, so that "up to date" is known.
        var wait = 0
        while (true) {
            if (entry.full || entry.cursor == null) {
                loadAll(entry, run)
            } else if (!update(entry, run, wait)) {
                entry.full = true
                // A relay that always says so must not cause one load after the other.
                if (++run.resets > 1) pause(entry, backOffMillis(run.resets - 1))
                continue
            }
            if (entry.changed) save(entry)
            // Who listens is shown on the screens only.
            if (visible) presence(entry, run)
            wait = POLL_SECONDS
            delay(PAUSE_MILLIS)
        }
    }

    private suspend fun identify(entry: Entry, run: Run) {
        when (val answer = ask(entry, run) { pc, key -> firstInfo(pc, key) }) {
            is ReadAnswer.Ok -> learned(entry, answer.value)
            // A relay without /info.
            ReadAnswer.Missing -> unidentified(entry)
            else -> backOff(entry, run, RelayStatus.NotARelay)
        }
    }

    /** The first request of a loop, shared with the status check (ADR 0017, rule 8). */
    private suspend fun firstInfo(pc: Pc, key: Secret): ReadAnswer<String> {
        val first = checker.first(pc, send = { relay.info(pc.address, key) }, statusOf = ::statusOf)
        return when (first) {
            is First.Sent -> first.answer
            // The check was let in: the key was just accepted, so asking who the PC is costs no attempt.
            is First.Taken -> if (first.status == RelayStatus.Connected) {
                relay.info(pc.address, key)
            } else {
                ReadAnswer.Failed(first.status)
            }
        }
    }

    /** What an answer of /info says about the PC; an old relay without it says nothing. */
    private fun statusOf(answer: ReadAnswer<String>): RelayStatus? = when (answer) {
        is ReadAnswer.Ok -> RelayStatus.Connected
        is ReadAnswer.Failed -> answer.status
        ReadAnswer.Missing -> null
        ReadAnswer.BadCursor, ReadAnswer.TooLarge -> RelayStatus.NotARelay
    }

    /** Who the PC is, is unknown: a kept id goes, also from the file, and no PC counts as the same. */
    private suspend fun unidentified(entry: Entry) {
        entry.confirmed = false
        val others = duplicates.value.containsValue(entry.id)
        release(entry.id)
        duplicates.update { it - entry.id }
        if (entry.machineId != null) {
            entry.machineId = null
            entry.changed = true
            save(entry)
        }
        publish()
        if (others) wake()
    }

    /** The relay told its PC id: the cache of another PC goes, and one PC is listed only once. */
    private suspend fun learned(entry: Entry, id: String) {
        if (entry.machineId != null && entry.machineId != id) discard(entry)
        entry.confirmed = true
        if (entry.machineId != id) {
            entry.machineId = id
            entry.touched = true
        }
        val at = order.indexOf(entry.id)
        val earlier = order.take(maxOf(at, 0)).firstOrNull { entries[it]?.machineId == id }
        if (earlier != null) {
            duplicates.update { it + (entry.id to earlier) }
            entry.empty()
            publish()
            // Only the id is kept.
            entry.changed = true
            save(entry)
            throw Ended()
        }
        duplicates.update { it - entry.id }
        order.drop(at + 1).mapNotNull { entries[it] }.filter { it.machineId == id }.forEach { replace(it, entry.id) }
        publish()
    }

    /** [later] turned out to be the same PC as [first]: its messages are dropped. */
    private fun replace(later: Entry, first: PcId) {
        if (duplicates.value[later.id] == first) return
        duplicates.update { it + (later.id to first) }
        later.empty()
        // One that did not say who it is since the start asks itself; it may be another PC by now.
        if (!later.confirmed) return
        later.job?.cancel()
        later.changed = true
        scope.launch { lockOf(later.id).withLock { save(later) } }
    }

    /** No entry is a later entry of [first] any more. */
    private fun release(first: PcId) {
        duplicates.update { all -> all.filterValues { it != first } }
    }

    /** What is known belongs to another PC: memory and file are emptied. */
    private suspend fun discard(entry: Entry) {
        entry.empty()
        entry.machineId = null
        entry.confirmed = false
        val others = duplicates.value.containsValue(entry.id)
        release(entry.id)
        duplicates.update { it - entry.id }
        publish()
        if (others) wake()
        withContext(work) { runCatching { cache.delete(entry.id) } }
    }

    /** Loads everything; messages, cursor and file are replaced only when that is complete. */
    private suspend fun loadAll(entry: Entry, run: Run) {
        // Newest first, one per id; a later page wins.
        val loaded = LinkedHashMap<String, Message>()
        var characters = 0L
        var cursor: String? = null
        var limit = PAGE
        var skipped = 0
        // The newest messages, then the open ones, so that no old question is left out.
        for (open in listOf(false, true)) {
            var offset: Int? = 0
            while (offset != null) {
                val at: Int = offset
                val size = limit
                when (val answer = ask(entry, run) { pc, key -> relay.messages(pc.address, key, size, at, open) }) {
                    ReadAnswer.TooLarge -> if (limit > 1) {
                        limit /= 2
                    } else {
                        // One message that never fits is left out; a relay where nothing fits is not one.
                        if (++skipped > SKIP_LIMIT) backOff(entry, run, RelayStatus.NotARelay)
                        offset = at + 1
                    }

                    is ReadAnswer.Ok -> {
                        val page = answer.value
                        skipped = 0
                        if (cursor == null) {
                            // The cursor of the same snapshot as the first page.
                            cursor = page.cursor
                            entry.firstPage = keep(merge(entry.messages, page.messages.reversed()))
                            entry.status = RelayStatus.Connected
                            publish()
                        }
                        for (message in page.messages) {
                            val before = if (message.state == "deleted") {
                                loaded.remove(message.id)
                            } else {
                                characters += message.size
                                loaded.put(message.id, message)
                            }
                            characters -= before?.size ?: 0
                        }
                        offset = page.nextOffset?.takeIf { it > at }
                        if (!open && (loaded.size >= KEPT_MESSAGES || characters >= KEPT_CHARACTERS)) offset = null
                    }

                    else -> backOff(entry, run, RelayStatus.NotARelay)
                }
            }
        }
        entry.messages = keep(byTime(loaded.values.reversed()))
        entry.cursor = cursor
        entry.firstPage = null
        entry.full = false
        entry.changed = true
        run.failures = 0
        upToDate(entry)
    }

    /** Takes the changes since the cursor. False when the cursor is no good any more. */
    private suspend fun update(entry: Entry, run: Run, wait: Int): Boolean {
        val cursor = checkNotNull(entry.cursor)
        return when (val answer = ask(entry, run) { pc, key -> relay.changes(pc.address, key, cursor, wait) }) {
            is ReadAnswer.Ok -> {
                val changes = answer.value
                if (!changes.reset) {
                    if (changes.messages.isNotEmpty()) {
                        entry.messages = keep(merge(entry.messages, byTime(changes.messages)))
                    }
                    if (changes.messages.isNotEmpty() || changes.cursor != cursor) {
                        entry.changed = true
                    } else {
                        entry.touched = true
                    }
                    entry.cursor = changes.cursor
                    run.failures = 0
                    run.resets = 0
                    upToDate(entry)
                }
                !changes.reset
            }

            ReadAnswer.BadCursor, ReadAnswer.TooLarge -> false
            else -> backOff(entry, run, RelayStatus.NotARelay)
        }
    }

    private fun upToDate(entry: Entry) {
        entry.updatedAt = now()
        entry.status = RelayStatus.Connected
        publish()
    }

    private suspend fun presence(entry: Entry, run: Run) {
        val presence = when (val answer = ask(entry, run) { pc, key -> relay.presence(pc.address, key) }) {
            is ReadAnswer.Ok -> answer.value
            // A relay without /presence: no dots.
            ReadAnswer.Missing -> null
            else -> backOff(entry, run, RelayStatus.NotARelay)
        }
        // The app may have been left while the answer was on its way.
        if (!visible) return
        if (presence != entry.presence) {
            entry.presence = presence
            publish()
        }
    }

    /**
     * One request. The PC is read from the list before it, and its answer counts only if the PC still
     * has the same address and key. A failure is handled here and never returned.
     */
    private suspend fun <T> ask(
        entry: Entry,
        run: Run,
        call: suspend (pc: Pc, key: Secret) -> ReadAnswer<T>,
    ): ReadAnswer<T> {
        val pc = stored(entry)
        if (!run.manual) {
            if (pc.readKeyRejected) end(entry, RelayStatus.KeyRejected)
            val left = pc.lockedUntil - now()
            if (left > 0) {
                show(entry, RelayStatus.Locked(minutesFor(left, 60_000)))
                pause(entry, left)
                throw Restart()
            }
        }
        val key = withContext(work) { runCatching { box.open(pc.id, pc.readKey) }.getOrNull() }
            ?: end(entry, RelayStatus.KeyRejected)
        val answer = try {
            call(pc, key)
        } finally {
            key.bytes.fill(0)
        }
        if (!stored(entry).sameAccess(pc)) throw Restart()
        // A 404 can come from an old relay before it looks at the key: it says nothing about it.
        if (answer != ReadAnswer.Missing) run.manual = false
        if (answer != ReadAnswer.Missing && answer !is ReadAnswer.Failed) run.accepted = true
        if (answer is ReadAnswer.Failed) {
            val status = answer.status
            if (status == RelayStatus.KeyRejected) {
                checker.record(pc, status)
                end(entry, status)
            }
            if (status is RelayStatus.Locked) checker.record(pc, status)
            backOff(entry, run, status)
        }
        // "Refresh" got through although the list still says no: the next start may ask again.
        if (answer is ReadAnswer.Ok && (pc.readKeyRejected || pc.lockedUntil > now())) {
            checker.record(pc, RelayStatus.Connected)
        }
        return answer
    }

    /** The PC as stored now. A changed address drops what was read from the old one. */
    private suspend fun stored(entry: Entry): Pc {
        val pc = withContext(work) { store.load().pcs.find { it.id == entry.id } }
        if (pc == null) {
            forget(entry.id)
            throw Ended()
        }
        if (pc.address != entry.address) {
            entry.address = pc.address
            discard(entry)
            throw Restart()
        }
        return pc
    }

    private fun show(entry: Entry, status: RelayStatus) {
        entry.status = status
        entry.presence = null
        publish()
    }

    private fun end(entry: Entry, status: RelayStatus): Nothing {
        show(entry, status)
        throw Ended()
    }

    private suspend fun backOff(entry: Entry, run: Run, status: RelayStatus): Nothing {
        // "Refresh" is used up, also when only 404 came back: the list says again what may be sent.
        run.manual = false
        show(entry, status)
        pause(entry, backOffMillis(++run.failures))
        throw Restart()
    }

    /** Decided when the wait begins: with a screen the owner is waiting, without one the battery counts. */
    private fun backOffMillis(failures: Int): Long =
        (FIRST_BACK_OFF_MILLIS shl (failures - 1).coerceIn(0, LONGEST_SHIFT))
            .coerceAtMost(if (visible) LONGEST_BACK_OFF_MILLIS else LONGEST_BACKGROUND_BACK_OFF_MILLIS)

    /** Waits; [wake] ends it early. */
    private suspend fun pause(entry: Entry, millis: Long) {
        withTimeoutOrNull(millis) { entry.nudge.receive() }
    }

    /** Writes what is known, if the PC is still stored with the same address. */
    private suspend fun save(entry: Entry) {
        if (entry.forgotten || !(entry.changed || entry.touched)) return
        val data = CachedMessages(entry.machineId, entry.cursor, entry.updatedAt ?: 0, entry.messages)
        val address = entry.address
        withContext(work) {
            // A write that fails is made up for by the next one.
            runCatching {
                if (store.load().pcs.any { it.id == entry.id && it.address == address }) cache.save(entry.id, data)
            }
        }
        entry.changed = false
        entry.touched = false
    }

    private fun publish() {
        val hidden = duplicates.value
        val pcs = order.mapNotNull { id ->
            entries[id]?.takeUnless { id in hidden }?.let {
                val messages = it.firstPage ?: it.messages
                val complete = it.status == RelayStatus.Connected && it.cursor != null && it.firstPage == null
                PcMessages(it.id, it.name, messages, it.presence, it.writeCode, it.status, it.updatedAt, complete)
            }
        }
        known.value = SyncState(listRead, pcs)
    }
}
