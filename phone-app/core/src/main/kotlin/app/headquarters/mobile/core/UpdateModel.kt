package app.headquarters.mobile.core

import java.io.File
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the "PCs" screen shows about the self-update (#117). */
data class UpdateState(
    val version: String,
    val message: String? = null,
    val note: String? = null,
    val canCheck: Boolean = true,
    val canUpdate: Boolean = false,
    val canCancel: Boolean = false,
)

/**
 * The self-update (#117, ADR 0016 section 8). Nothing happens without a tap: [check] asks the PCs,
 * [update] downloads, verifies and hands the file to Android, and only while the app is visible.
 */
class UpdateModel internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val checker: StatusChecker,
    private val source: UpdateSource,
    private val packages: AppPackages,
    private val folder: File,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
) {
    constructor(
        store: PcStore,
        box: SecretBox,
        checker: StatusChecker,
        packages: AppPackages,
        folder: File,
        scope: CoroutineScope,
    ) : this(store, box, checker, RelayHttp(), packages, folder, scope, Dispatchers.IO)

    private class Offer(val pc: Pc, val app: PublishedApp)

    /** What one PC said in a check; [offer] is null when it has nothing published. */
    private sealed interface Answer {
        class Asked(val offer: Offer?) : Answer
        class NotAsked(val name: String) : Answer
        data object Removed : Answer
    }

    private val installed = packages.installed()
    private val mutable = MutableStateFlow(UpdateState("Version ${installed.versionName}"))
    val state: StateFlow<UpdateState> = mutable.asStateFlow()

    private val visible = MutableStateFlow(false)

    /** Guards the fields below and every change of the state: a task that was given up changes nothing. */
    private val lock = Any()
    private var task = 0
    private var job: Job? = null
    private var offer: Offer? = null

    /** Leftovers of an earlier run. */
    private val cleared = scope.launch(work) { empty() }

    fun show() {
        visible.value = true
    }

    fun hide() {
        visible.value = false
    }

    /** Asks every PC. While Android's window is waited for, this gives that session up. */
    fun check(): Unit = synchronized(lock) {
        if (!mutable.value.canCheck) return
        offer = null
        mutable.value = UpdateState(mutable.value.version, "Checking for an update...", canCheck = false)
        start { id -> ask(id) }
    }

    fun update(): Unit = synchronized(lock) {
        val chosen = offer
        if (!mutable.value.canUpdate || chosen == null) return
        mutable.value = downloading(chosen, 0)
        start { id -> download(id, chosen) }
    }

    fun cancel(): Unit = synchronized(lock) {
        if (!mutable.value.canCancel) return
        task++
        job?.cancel()
        mutable.value = shown("Cancelled. Nothing was installed.", again = true)
    }

    private fun start(body: suspend (Int) -> Unit) {
        val id = ++task
        job?.cancel()
        job = scope.launch { body(id) }
    }

    private fun show(id: Int, state: () -> UpdateState) = synchronized(lock) {
        if (id == task) mutable.value = state()
    }

    private fun shown(message: String, again: Boolean = false) =
        mutable.value.copy(message = message, canCheck = true, canUpdate = again, canCancel = false)

    private fun downloading(chosen: Offer, percent: Long) = mutable.value.copy(
        message = "Downloading version ${chosen.app.versionName}... $percent %",
        canCheck = false,
        canUpdate = false,
        canCancel = true,
    )

    // ---- the check ----

    private suspend fun ask(id: Int) {
        val answers = try {
            val pcs = withContext(work) { store.load().pcs }
            coroutineScope { pcs.map { async { ask(it) } }.awaitAll() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emptyList()
        }
        val asked = answers.filterIsInstance<Answer.Asked>()
        // The first of the list wins a tie.
        val best = asked.mapNotNull { it.offer }.maxByOrNull { it.app.versionCode }
        val newer = best != null && best.app.versionCode > installed.versionCode
        val message = when {
            asked.isEmpty() -> "No update found (no PC could be asked)"
            best == null -> "No update found (nothing is published on your PCs)"
            newer -> "Version ${best.app.versionName} is available"
            else -> "You have the newest version"
        }
        val others = answers.filterIsInstance<Answer.NotAsked>().joinToString { it.name }
        synchronized(lock) {
            if (id != task) return
            offer = best.takeIf { newer }
            mutable.value = shown(message, again = newer)
                .copy(note = if (asked.isNotEmpty() && others.isNotEmpty()) "Not asked: $others" else null)
        }
    }

    private suspend fun ask(pc: Pc): Answer = try {
        // Only a connected PC is asked: an update check never adds wrong keys to the lockout.
        checker.checkOne(pc.id)
        val answer = if (checker.statuses.value[pc.id] == RelayStatus.Connected) {
            withKey(pc) { source.app(pc.address, it) }
        } else {
            null
        }
        val stored = stored(pc.id)
        when {
            stored == null -> Answer.Removed

            answer == null || !stored.sameAccess(pc) -> Answer.NotAsked(pc.name)

            answer is ReadAnswer.Ok -> Answer.Asked(
                answer.value.takeIf { it.applicationId == installed.applicationId }?.let { Offer(pc, it) },
            )

            answer == ReadAnswer.Missing -> Answer.Asked(null)

            else -> {
                if (answer is ReadAnswer.Failed) record(pc, answer.status)
                Answer.NotAsked(pc.name)
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Answer.NotAsked(pc.name)
    }

    private suspend fun stored(id: PcId): Pc? = withContext(work) { store.load().pcs.find { it.id == id } }

    /** Runs [use] with the opened read key and wipes it; null when the stored key cannot be read. */
    private suspend fun <T> withKey(pc: Pc, use: suspend (Secret) -> T): T? {
        val key = withContext(work) { runCatching { box.open(pc.id, pc.readKey) }.getOrNull() } ?: return null
        return try {
            use(key)
        } finally {
            key.bytes.fill(0)
        }
    }

    private suspend fun record(pc: Pc, status: RelayStatus) {
        if (status == RelayStatus.KeyRejected || status is RelayStatus.Locked) checker.record(pc, status)
    }

    // ---- the download ----

    private suspend fun download(id: Int, chosen: Offer) {
        val file = File(folder, "${UUID.randomUUID()}.apk")
        try {
            cleared.join()
            withContext(work) {
                empty()
                folder.mkdirs()
            }
            handOver(id, chosen, file)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            show(id) { shown("The phone could not store the download. Nothing was installed.") }
        } finally {
            withContext(NonCancellable + work) { file.delete() }
        }
    }

    private suspend fun handOver(id: Int, chosen: Offer, file: File) {
        val app = chosen.app
        val pc = stored(chosen.pc.id)?.takeIf { it.sameAccess(chosen.pc) }
            ?: return show(id) { shown(GONE) }
        // A PC that has refused the key or locked the phone is not asked again.
        val known = checker.statuses.value[pc.id]
        if (known == RelayStatus.KeyRejected || known is RelayStatus.Locked) return stopped(id, known)
        val answer = withKey(pc) { key ->
            source.apk(pc.address, key, app.size, file) { bytes ->
                show(id) { downloading(chosen, (bytes * 100 / app.size).coerceAtMost(100)) }
            }
        } ?: return stopped(id, RelayStatus.KeyRejected)
        when (answer) {
            is Download.Done -> if (answer.size != app.size || answer.sha256 != app.sha256) {
                show(id) { shown("The download is damaged. Nothing was installed.") }
            } else {
                install(id, chosen, file)
            }

            Download.Gone -> show(id) { shown(GONE) }

            Download.Busy -> show(id) { shown("The PC is busy. Nothing was installed. Try again.", again = true) }

            Download.NotStored ->
                show(id) { shown("The phone could not store the download. Nothing was installed.") }

            is Download.Failed -> {
                record(pc, answer.status)
                stopped(id, answer.status)
            }
        }
    }

    private fun stopped(id: Int, status: RelayStatus) =
        show(id) { shown("The download stopped: ${statusText(status)}. Nothing was installed.", again = true) }

    /** The checks of the file itself, then Android. */
    private suspend fun install(id: Int, chosen: Offer, file: File) {
        val inside = withContext(work) { runCatching { packages.inFile(file) }.getOrNull() }
        if (inside == null || inside.applicationId != installed.applicationId ||
            inside.versionCode <= installed.versionCode
        ) {
            return show(id) { shown("This file is not a newer version of this app. Nothing was installed.") }
        }
        visible.first { it }
        show(id) {
            shown("Confirm in Android's install window. If it does not show, tap \"Check for update\".")
        }
        val result = try {
            packages.install(file)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            InstallResult.Refused
        }
        show(id) {
            when (result) {
                InstallResult.Installed ->
                    shown("Version ${chosen.app.versionName} is installed. Open the app again.")

                InstallResult.Cancelled ->
                    shown("Not installed. You still have version ${installed.versionName}.", again = true)

                InstallResult.OtherSignature ->
                    shown("Android refused this version: it was signed with another key. Nothing was changed.")

                InstallResult.NoSpace -> shown("Not enough free space on the phone. Nothing was installed.")

                InstallResult.Refused -> shown("Android did not install this version. Nothing was changed.")
            }
        }
    }

    private fun empty() {
        folder.listFiles()?.forEach { it.delete() }
    }

    private companion object {
        const val GONE = "This version is no longer on the PC. Nothing was installed."
    }
}
