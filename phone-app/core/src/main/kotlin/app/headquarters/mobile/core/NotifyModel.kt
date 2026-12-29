package app.headquarters.mobile.core

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the notifications need from Android. */
interface NotifyPlatform {
    /** The app and its channel for questions may notify. */
    fun allowed(): Boolean

    /** Exempt from battery optimisation and not "Restricted". */
    fun unlimitedBattery(): Boolean

    /** Starts the service; false when Android refuses. */
    fun start(): Boolean

    /** Shows the notification, or replaces the one with the same tag. */
    fun show(notice: Notice)

    fun cancel(tag: String)

    /** The tags of the notifications that are still shown. */
    fun active(): Set<String>
}

/** What is missing for notifications to arrive, or to arrive on time. */
enum class Missing { Blocked, Battery }

/** What the screen has to do next, after the switch was turned on. */
enum class Step { AskPermission, ExplainBattery }

/** The part "Notifications" of the screen "PCs". [line] says how they are doing. */
data class NotifyState(
    val on: Boolean,
    val textOnLockScreen: Boolean,
    val line: PrivateText?,
    val missing: List<Missing>,
    val step: Step?,
)

private const val NO_PC = "Add a PC to get notifications."
private const val REFUSED = "Android did not let notifications start. Open the app again."

/**
 * The switch, the service and the notifications (#116, ADR 0020). It only reads what the sync found
 * out and never sends anything to a PC itself.
 *
 * Confined to the one thread of [scope], as the sync is.
 */
class NotifyModel(
    private val sync: MessageSync,
    private val messages: MessagesModel,
    private val store: PcStore,
    private val files: NotifyStore,
    private val platform: NotifyPlatform,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
) {
    // Both files are small and are read at once: at the start of the phone the answer is needed now.
    private var settings = files.settings()
    private var listed: List<PcId> = store.load().pcs.map { it.id }
    private var names: List<String> = store.load().pcs.map { it.name }

    private var serviceRuns = false
    private var refused = false
    private var step: Step? = null
    private var locked = false

    /** How the notifications that are shown were posted. */
    private var posted = LockView(locked = false, textOnLockScreen = settings.textOnLockScreen)

    /** As in the file; null until it was read. */
    private var notified: Map<PcId, PcNotified>? = null
    private var summary: Int? = null

    /** Something other than the sync changed. */
    private val changes = MutableStateFlow(0)

    private val shown = MutableStateFlow(NotifyState(false, false, null, emptyList(), null))
    private val wish = MutableStateFlow(false)
    private val statusLine = MutableStateFlow(PrivateText(""))
    private val stayAwake = MutableStateFlow(false)

    val state: StateFlow<NotifyState> = shown.asStateFlow()

    /** The service should run. It ends itself when this is false. */
    val wanted: StateFlow<Boolean> = wish.asStateFlow()

    /** The text of the ongoing notification. It changes only while the service is [wanted]. */
    val ongoing: StateFlow<PrivateText> = statusLine.asStateFlow()

    /** The phone must not sleep: the service runs and a PC can be asked. */
    val awake: StateFlow<Boolean> = stayAwake.asStateFlow()

    init {
        publish()
        scope.launch { combine(sync.state, changes) { _, _ -> }.collect { bringInLine() } }
    }

    /** The switch. */
    fun turnOn() {
        save(settings.copy(on = true))
        refused = false
        readList()
        step = if (platform.allowed()) batteryStep() else Step.AskPermission
        start()
        changed()
    }

    fun turnOff() {
        save(settings.copy(on = false))
        refused = false
        step = null
        publish()
        changed()
    }

    /** Android's question about notifications was answered, either way. */
    fun permissionAnswered() {
        if (!settings.on) return
        step = batteryStep()
        start()
        changed()
    }

    /** The explanation of the battery exemption was closed. */
    fun notNow() {
        step = null
        publish()
    }

    fun setTextOnLockScreen(shown: Boolean) {
        save(settings.copy(textOnLockScreen = shown))
        publish()
        changed()
    }

    /** The app was opened, perhaps back from Android's settings. */
    fun look() {
        readList()
        start()
        changed()
    }

    /** The phone or the app was started. Not in a coroutine: Android allows the start only for a moment. */
    fun startIfWanted() {
        settings = files.settings()
        readList()
        start()
    }

    fun serviceStarted() {
        serviceRuns = true
        refused = false
        readList()
        publish()
        if (wish.value) sync.startBackground()
        changed()
    }

    fun serviceEnded() {
        serviceRuns = false
        sync.stopBackground()
        publish()
    }

    /** The phone was locked or unlocked. */
    fun locked(now: Boolean) {
        if (locked == now) return
        locked = now
        changed()
    }

    private fun changed() = changes.update { it + 1 }

    private fun batteryStep() = if (platform.unlimitedBattery()) null else Step.ExplainBattery

    private fun save(new: NotifySettings) {
        settings = new
        // A write that fails loses the choice at the next start of the app, and nothing else.
        runCatching { files.save(new) }.getOrElse { }
    }

    private fun readList() {
        val pcs = store.load().pcs
        listed = pcs.map { it.id }
        names = pcs.map { it.name }
    }

    private fun start() {
        publish()
        if (!wish.value) return
        refused = !platform.start()
        publish()
    }

    /** Brings Android's notifications in line with what is known. Only the collector calls it. */
    private suspend fun bringInLine() {
        val pcs = withContext(work) { store.load().pcs }
        val old = notified ?: withContext(work) { files.notified() }
        val changedList = pcs.map { it.id } != listed
        listed = pcs.map { it.id }
        names = pcs.map { it.name }
        if (changedList) start() else publish()
        // From here to the stored ids nothing waits, so the switch cannot come in between.
        val view = LockView(locked, settings.textOnLockScreen)
        val new: Map<PcId, PcNotified>
        if (settings.on) {
            val known = sync.state.value
            val outcome = notifyOutcome(
                stored = old,
                listed = listed,
                state = known,
                samePc = sync.samePc.value,
                onScreen = (messages.screen as? Screen.OpenThread)?.key?.takeIf { sync.isVisible },
                view = view,
                restyle = view != posted,
                summary = summary,
                shown = platform.active(),
                allowed = platform.allowed(),
            )
            outcome.cancel.forEach(platform::cancel)
            // Posted first and stored afterwards: if the app ends in between, the same tag is posted again.
            for (notice in outcome.post) platform.show(notice)
            summary = outcome.summary
            // Before the list is read there is no text to post again.
            if (known.read) posted = view
            new = outcome.notified
        } else {
            notifyTags(old, platform.active()).forEach(platform::cancel)
            summary = 0
            posted = view
            new = emptyMap()
        }
        notified = new
        if (new != old) withContext(work) { runCatching { files.save(new) } }
    }

    private fun publish() {
        val on = settings.on
        val allowed = platform.allowed()
        val wantedNow = on && listed.isNotEmpty() && allowed
        val known = sync.state.value
        val pcs = if (known.read && known.pcs.isNotEmpty()) {
            known.pcs.map { it.name to it.status }
        } else {
            names.map { it to null }
        }
        val text = PrivateText(ongoingText(pcs))
        val allRejected = known.read && known.pcs.isNotEmpty() &&
            known.pcs.all { it.status == RelayStatus.KeyRejected }
        wish.value = wantedNow
        // A service that was told to end would post a new text once more, and it could stay.
        if (wantedNow) statusLine.value = text
        stayAwake.value = serviceRuns && wantedNow && !allRejected
        val line = when {
            !on -> null
            listed.isEmpty() -> PrivateText(NO_PC)
            !allowed -> null
            refused -> PrivateText(REFUSED)
            serviceRuns -> text
            else -> null
        }
        val missing = if (on) {
            listOfNotNull(
                Missing.Blocked.takeUnless { allowed },
                Missing.Battery.takeUnless { platform.unlimitedBattery() },
            )
        } else {
            emptyList()
        }
        shown.value = NotifyState(on, settings.textOnLockScreen, line, missing, step)
    }
}
