package app.headquarters.mobile.core

import java.time.ZoneId
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * One started session on "Sessions".
 *
 * @param freshNote why "Start fresh" is not offered by this PC
 */
data class SessionRow(
    val id: String,
    val project: String,
    val account: String,
    val accountLabel: String,
    val started: String,
    val state: String,
    val canStop: Boolean,
    val canStartFresh: Boolean,
    val freshNote: String?,
    val canOpenThread: Boolean,
)

/**
 * One PC on "Sessions".
 *
 * @param notice why there is no list, or what is missing on the PC
 * @param old the list may be out of date
 * @param blocked why the write code of this PC cannot be used
 */
data class SessionsPc(
    val id: PcId,
    val name: PrivateText,
    val notice: String?,
    val old: Boolean,
    val blocked: String?,
    val empty: String?,
    val rows: List<SessionRow>,
)

data class StartPc(val id: PcId, val name: PrivateText)

/**
 * "Start a session". Only listed values can be chosen.
 *
 * @param model the chosen model; null for "Default" and while none is chosen
 * @param defaultModel "Default" is the chosen one
 */
data class StartForm(
    val pcs: List<StartPc>,
    val pc: PcId?,
    val projects: List<StarterProject>,
    val project: String?,
    val accounts: List<FormAccount>,
    val account: String?,
    val models: List<String>,
    val model: String?,
    val defaultModel: Boolean,
    val canStart: Boolean,
    val blocked: String?,
)

/**
 * @param form set while "Start a session" is shown
 * @param confirm the question before a stop or "Start fresh"; [confirmButton] is its yes
 * @param busy a write is under way: Start, Stop and "Start fresh" are disabled
 * @param startAgain "Start again" is offered under [result]
 */
data class SessionsState(
    val pcs: List<SessionsPc> = emptyList(),
    val form: StartForm? = null,
    val confirm: PrivateText? = null,
    val confirmButton: String? = null,
    val busy: String? = null,
    val result: String? = null,
    val startAgain: Boolean = false,
)

private const val REFRESH_MILLIS = 5_000L

/**
 * "Sessions" and "Start a session" (#139): what each PC has started, and the one write under way.
 *
 * Confined to the one thread of [scope] (the main thread in the app), as [WriteModel] is. PCs, their status
 * and write code come from [MessageSync]. A list is read only from a connected PC, so that a wrong key is
 * never tried a second time. Nothing is stored: a closed app sends nothing later.
 */
class SessionsModel internal constructor(
    private val sync: MessageSync,
    private val messages: MessagesModel,
    private val writes: WriteModel,
    private val writer: RelayWriter,
    private val checker: StatusChecker,
    private val store: PcStore,
    private val box: SecretBox,
    private val relay: RelayReads,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val zone: ZoneId = ZoneId.systemDefault(),
    private val now: () -> Long = System::currentTimeMillis,
) {
    constructor(
        sync: MessageSync,
        messages: MessagesModel,
        writes: WriteModel,
        writer: RelayWriter,
        checker: StatusChecker,
        store: PcStore,
        box: SecretBox,
        scope: CoroutineScope,
    ) : this(sync, messages, writes, writer, checker, store, box, RelayHttp(), scope, Dispatchers.IO)

    /** What was last read of one PC. */
    private class Listing {
        var connected = false
        var offer: Starter? = null

        /** The relay does not have the call. */
        var tooOld = false

        /** The last read failed: [offer] may be old. */
        var failed = false
        var reading: Job? = null

        /** A session was started from here, and no list was read since. */
        var started = false

        /** A session is starting, as far as is known: a failed read does not change that. */
        val isStarting: Boolean
            get() = connected && (started || offer?.sessions?.any { it.state == SessionState.Starting } == true)
    }

    /** What is chosen on "Start a session"; a null [model] is "Default". */
    private data class Choice(
        val pc: PcId? = null,
        val project: String? = null,
        val account: String? = null,
        val model: String? = null,
    )

    /** The open confirmation. */
    private class Asked(val pc: PcId, val session: String, val fresh: Boolean)

    /** The write under way; [old] is the session a stop or "Start fresh" is for. */
    private class Write(val pc: PcId, val request: WriteRequest, val old: StartedSession?) {
        var sending = false

        /** [old] had left the list at the last look. */
        var ended = false
        var job: Job? = null
    }

    /**
     * What the last write said.
     *
     * @param starting the new session's id: the line goes when that is not starting any more
     * @param again what "Start again" fills in
     */
    private class Said(val text: String, val pc: PcId, val starting: String? = null, val again: Choice? = null)

    /** What "Start" would send now, as far as it is offered. */
    private class Plan(
        val pc: PcMessages?,
        val offer: Starter?,
        val project: String?,
        val account: String?,
        val model: String?,
        val blocked: String?,
    )

    private val shown = MutableStateFlow(SessionsState())
    private val listings = HashMap<PcId, Listing>()
    private var choice = Choice()
    private var asked: Asked? = null
    private var current: Write? = null
    private var said: Said? = null

    /** The app is visible and one of the two screens is open. */
    private var active = false
    private var lastScreen: Screen? = null
    private var timer: Job? = null

    val state: StateFlow<SessionsState> = shown.asStateFlow()

    init {
        scope.launch { combine(sync.state, messages.state) { _, _ -> }.collect { follow() } }
    }

    /** "Refresh": an offline PC is tried again, and every connected one is read. */
    fun refresh() {
        sync.wake()
        listings.keys.toList().forEach(::read)
    }

    fun selectPc(id: PcId) = choose { if (id == plan().pc?.id) copy(pc = id) else Choice(pc = id) }

    fun selectProject(id: String) = choose { copy(project = id) }

    fun selectAccount(code: String) = choose { copy(account = code) }

    /** Null is "Default". */
    fun selectModel(model: String?) = choose { copy(model = model) }

    /** "Start". */
    fun start() {
        if (current != null) return
        val plan = plan()
        val pc = plan.pc
        if (plan.blocked != null || pc == null || plan.project == null || plan.account == null) return
        begin(Write(pc.id, WriteRequest.StartSession(plan.project, plan.account, plan.model), old = null))
    }

    fun askStop(pc: PcId, id: String) = ask(Asked(pc, id, fresh = false))

    fun askStartFresh(pc: PcId, id: String) = ask(Asked(pc, id, fresh = true))

    /** The yes of the confirmation. The first tap takes the question away. */
    fun confirm() {
        val question = asked ?: return
        asked = null
        val old = allowed(question)
        if (current != null || old == null) return update()
        val request = if (question.fresh) WriteRequest.StartFresh(old.id) else WriteRequest.StopSession(old.id)
        begin(Write(question.pc, request, old))
    }

    fun cancel() {
        asked = null
        update()
    }

    /** "Start again": the form with the choice of the old session. Nothing is sent. */
    fun startAgain() {
        val again = said?.again ?: return
        if (current != null) return
        choice = again
        said = null
        messages.openStartSession()
        update()
    }

    /** "Open thread": the thread of the session, or "New message" to it while there is none. */
    fun openThread(pc: PcId, id: String) {
        val offer = listings[pc]?.offer ?: return
        val session = offer.sessions.find { it.id == id } ?: return
        val name = session.session ?: "${projectName(offer, session)} ${session.account}"
        val key = ThreadKey(pc, sessionKey(name), null)
        val known = sync.state.value.pcs.any { it.id == pc && it.messages.any { m -> keyOf(pc, m) == key } }
        if (known) {
            messages.openFromSessions(Screen.OpenThread(key))
        } else {
            messages.openFromSessions(Screen.NewMessage)
            writes.writeTo(pc, session.account, name)
        }
    }

    /**
     * The app was left. A write that still waits for the fingerprint is given up; one that is being sent
     * goes on, and its result is shown on return.
     */
    fun leave() {
        val write = current ?: return
        if (write.sending) return
        giveUp(write)
        update()
    }

    // ---- reading ----

    /** The screen, the visibility or a PC changed. */
    private fun follow() {
        val screen = messages.screen
        val nowActive = sync.isVisible && (screen == Screen.Sessions || screen == Screen.StartSession)
        val opened = nowActive && !active
        active = nowActive
        // An earlier result is not carried into a new "Start a session"; the waiting line stays.
        if (screen == Screen.StartSession && lastScreen == Screen.Sessions && said?.starting == null) said = null
        lastScreen = screen
        if (screen != Screen.Sessions) asked = null
        val pcs = sync.state.value.pcs
        val ids = pcs.mapTo(HashSet()) { it.id }
        listings.keys.filterNot { it in ids }.forEach { listings.remove(it)?.reading?.cancel() }
        for (pc in pcs) {
            val listing = listings.getOrPut(pc.id) { Listing() }
            val connected = pc.status == RelayStatus.Connected
            // The change is the trigger: a PC that stays connected is not asked again and again.
            val cameBack = connected && !listing.connected
            listing.connected = connected
            if (!active) {
                listing.reading?.cancel()
            } else if (opened || cameBack) {
                read(pc.id)
            }
        }
        update()
    }

    /** Reads the list of one PC anew; the answer of an earlier read is not taken any more. */
    private fun read(id: PcId) {
        val listing = listings[id] ?: return
        listing.reading?.cancel()
        if (!active || !listing.connected) return
        listing.reading = scope.launch { load(id, listing) }
    }

    private suspend fun load(id: PcId, listing: Listing) {
        try {
            val pc = stored(id) ?: return
            if (pc.readKeyRejected || pc.lockedUntil > now()) return
            // An unreadable key: the sync says so for this PC.
            val key = withContext(work) { box.open(pc.id, pc.readKey) } ?: return
            val answer = try {
                relay.starter(pc.address, key)
            } finally {
                key.bytes.fill(0)
            }
            // The answer counts only if the PC still has the same address and key.
            if (stored(id)?.sameAccess(pc) != true) return
            take(pc, listing, answer)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            listing.failed = true
            update()
        }
    }

    private suspend fun stored(id: PcId): Pc? = withContext(work) { store.load().pcs.find { it.id == id } }

    private suspend fun take(pc: Pc, listing: Listing, answer: ReadAnswer<Starter>) {
        when (answer) {
            is ReadAnswer.Ok -> listed(pc.id, listing, answer.value, tooOld = false)
            ReadAnswer.Missing -> listed(pc.id, listing, offer = null, tooOld = true)
            else -> {
                listing.failed = true
                update()
                val status = (answer as? ReadAnswer.Failed)?.status
                if (status == RelayStatus.KeyRejected || status is RelayStatus.Locked) checker.record(pc, status)
                sync.reload(pc.id)
            }
        }
    }

    private fun listed(pc: PcId, listing: Listing, offer: Starter?, tooOld: Boolean) {
        listing.offer = offer
        listing.tooOld = tooOld
        listing.failed = false
        listing.started = false
        val line = said
        if (line?.pc == pc && line.starting != null &&
            offer?.sessions?.any { it.id == line.starting && it.state == SessionState.Starting } != true
        ) {
            said = null
        }
        update()
    }

    /** While the screen is shown and a session is starting, its PC is read every 5 seconds. */
    private fun keepTime() {
        if (!active || listings.values.none { it.isStarting }) {
            timer?.cancel()
            timer = null
        } else if (timer == null) {
            timer = scope.launch {
                while (true) {
                    delay(REFRESH_MILLIS)
                    listings.filterValues { it.isStarting && it.reading?.isActive != true }.keys.toList()
                        .forEach(::read)
                }
            }
        }
    }

    // ---- writing ----

    private fun choose(change: Choice.() -> Choice) {
        if (current != null) return
        said = null
        choice = choice.change()
        update()
    }

    private fun ask(question: Asked) {
        if (current != null || allowed(question) == null) return
        said = null
        asked = question
        update()
    }

    /** The session of a confirmation, while its button is enabled. */
    private fun allowed(question: Asked): StartedSession? {
        val pc = sync.state.value.pcs.find { it.id == question.pc } ?: return null
        val row = blockOf(pc).rows.find { it.id == question.session } ?: return null
        val enabled = if (question.fresh) row.canStartFresh else row.canStop
        return if (enabled) sessionOf(question.pc, question.session) else null
    }

    private fun sessionOf(pc: PcId, id: String): StartedSession? =
        listings[pc]?.offer?.sessions?.find { it.id == id }

    /** Sets "Waiting for your fingerprint..." before anything can wait, so a second tap does nothing. */
    private fun begin(write: Write) {
        current = write
        said = null
        val job = scope.launch(start = CoroutineStart.LAZY) { run(write) }
        write.job = job
        update()
        job.start()
    }

    private suspend fun run(write: Write) {
        var looked = false
        try {
            val result = try {
                writer.send(write.pc, write.request) { lastLook(write).also { looked = it } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (looked) WriteResult.Unsure else null
            }
            // Given up meanwhile: nothing was sent, and that was said then.
            if (current !== write) return
            current = null
            if (result == null) said = Said(NOTHING_SENT, write.pc) else apply(write, result)
            update()
        } finally {
            // The work ended without a result, and not because it was given up here.
            if (current === write) {
                current = null
                if (!write.sending) said = Said(CANCELLED, write.pc)
                update()
            }
        }
    }

    /**
     * Runs directly before the request, on this thread and without waiting: is this write still wanted?
     * From a yes on, the app does not cancel it any more.
     */
    private fun lastLook(write: Write): Boolean {
        if (current !== write || !sync.isVisible || !sync.has(write.pc)) return false
        if (write.old != null && sessionOf(write.pc, write.old.id) == null) {
            write.ended = true
            return false
        }
        write.sending = true
        update()
        return true
    }

    /** Ends a write that was not sent yet; the fingerprint window closes with it. */
    private fun giveUp(write: Write) {
        current = null
        said = Said(CANCELLED, write.pc)
        write.job?.cancel()
    }

    private fun apply(write: Write, result: WriteResult) {
        val status = if (result == WriteResult.CodeRejected) RelayStatus.Connected else statusAfter(result)
        status?.let { checker.report(write.pc, it) }
        val old = write.old
        var starting: String? = null
        var again: Choice? = null
        when (result) {
            is WriteResult.Created -> {
                starting = result.id
                listings[write.pc]?.started = true
                // "Start fresh": the old session is gone at once. A new one appears only from a read.
                if (old != null) remove(write.pc, old.id)
                if (write.request is WriteRequest.StartSession) choice = Choice()
            }

            WriteResult.Accepted -> if (old != null) remove(write.pc, old.id)
            is WriteResult.StartRefused -> if (result.oldStopped == true && old != null) {
                remove(write.pc, old.id)
                again = Choice(write.pc, old.project, old.account, old.model)
            }

            WriteResult.MustReenter, WriteResult.NoWriteCode -> sync.wake()
            is WriteResult.Failed, WriteResult.Unsure -> sync.reload(write.pc)
            else -> {}
        }
        said = Said(sessionResultText(write.request, result, write.ended), write.pc, starting, again)
        // An answer from before the write must not come last. A rejected key or a locked PC is not asked.
        val refused = (result as? WriteResult.Failed)?.status
        if (refused == RelayStatus.KeyRejected || refused is RelayStatus.Locked) {
            listings[write.pc]?.reading?.cancel()
        } else {
            read(write.pc)
        }
        // Back to "Sessions" after a start, unless the owner has gone elsewhere.
        if (result is WriteResult.Created && write.request is WriteRequest.StartSession &&
            messages.screen == Screen.StartSession
        ) {
            messages.openSessions()
        }
    }

    private fun remove(pc: PcId, id: String) {
        val listing = listings[pc] ?: return
        val offer = listing.offer ?: return
        listing.offer = offer.copy(sessions = offer.sessions.filterNot { it.id == id })
    }

    // ---- what the screens show ----

    private fun busy(): String? = current?.let {
        when {
            !it.sending -> ASKING
            it.request is WriteRequest.StartFresh -> STARTING_FRESH
            else -> SENDING
        }
    }

    /** Why this PC has no list, or what is missing on it. */
    private fun problemOf(pc: PcMessages, listing: Listing?): String? {
        val status = pc.status ?: return CHECKING_PC
        if (status != RelayStatus.Connected) return statusText(status)
        if (listing?.tooOld == true) return CHANNEL_TOO_OLD
        val offer = listing?.offer ?: return if (listing?.failed == true) LIST_NOT_READ else LOADING
        return when {
            !offer.configured -> NOT_SET_UP
            offer.projects.isEmpty() || offer.accounts.isEmpty() -> NOTHING_OFFERED
            else -> null
        }
    }

    private fun projectName(offer: Starter, session: StartedSession): String =
        offer.projects.find { it.id == session.project }?.name
            ?: session.session?.removeSuffix(" ${session.account}")
            ?: session.project

    private fun blockOf(pc: PcMessages): SessionsPc {
        val listing = listings[pc.id]
        val offer = listing?.offer
        val old = offer != null && (pc.old || listing.failed)
        val usable = current == null && !old && deviceProblem(pc) == null
        val rows = offer?.sessions.orEmpty().map { session ->
            SessionRow(
                id = session.id,
                project = projectName(checkNotNull(offer), session),
                account = session.account,
                accountLabel = ACCOUNT_LABELS.getValue(session.account),
                started = timeText(millisOf(session.started), zone),
                state = stateText(session.state),
                canStop = usable,
                canStartFresh = usable && offer.startFresh && session.state != SessionState.Starting,
                freshNote = UPDATE_CHANNEL.takeIf { !offer.startFresh },
                canOpenThread = session.state == SessionState.Listening,
            )
        }
        return SessionsPc(
            id = pc.id,
            name = PrivateText(pc.name),
            notice = problemOf(pc, listing),
            old = old,
            blocked = codeProblem(pc),
            empty = NO_SESSIONS.takeIf { offer?.configured == true && rows.isEmpty() },
            rows = rows,
        )
    }

    private fun plan(): Plan {
        val pcs = sync.state.value.pcs
        val pc = pcs.find { it.id == choice.pc } ?: pcs.singleOrNull()
        val listing = pc?.let { listings[it.id] }
        val offer = listing?.offer
        // A value that is not offered is shown as not chosen; a model never turns into "Default" by itself.
        val project = choice.project?.takeIf { id -> offer?.projects?.any { it.id == id } == true }
        val account = choice.account?.takeIf { offer?.accounts?.contains(it) == true }
        val model = choice.model?.takeIf { offer?.models?.contains(it) == true }
        val blocked = busy()
            ?: if (pc == null) {
                if (pcs.isEmpty()) "Add a PC first." else "Choose a PC."
            } else {
                deviceProblem(pc)
                    ?: problemOf(pc, listing)
                    ?: LIST_OLD.takeIf { listing?.failed == true }
                    ?: "Choose a project.".takeIf { project == null }
                    ?: "Choose an account.".takeIf { account == null }
                    ?: "Choose a model.".takeIf { choice.model != null && model == null }
            }
        return Plan(pc, offer, project, account, model, blocked)
    }

    private fun formState(): StartForm? {
        if (messages.screen != Screen.StartSession) return null
        val plan = plan()
        return StartForm(
            pcs = sync.state.value.pcs.map { StartPc(it.id, PrivateText(it.name)) },
            pc = plan.pc?.id,
            projects = plan.offer?.projects.orEmpty(),
            project = plan.project,
            accounts = plan.offer?.accounts.orEmpty().map { FormAccount(it, ACCOUNT_LABELS.getValue(it), null) },
            account = plan.account,
            models = plan.offer?.models.orEmpty(),
            model = plan.model,
            defaultModel = choice.model == null,
            canStart = plan.blocked == null,
            blocked = plan.blocked,
        )
    }

    private fun question(asked: Asked): PrivateText? {
        if (!asked.fresh) return PrivateText(STOP_QUESTION)
        val offer = listings[asked.pc]?.offer ?: return null
        val session = sessionOf(asked.pc, asked.session) ?: return null
        val pc = sync.state.value.pcs.find { it.id == asked.pc } ?: return null
        val account = ACCOUNT_LABELS.getValue(session.account)
        val model = session.model ?: "Default"
        return PrivateText(freshQuestion(projectName(offer, session), account, model, pc.name))
    }

    /** Brings everything in line with what is known now, then computes [state]. */
    private fun update() {
        // What a write or a question is for may be gone.
        current?.takeUnless { it.sending || sync.has(it.pc) }?.let(::giveUp)
        if (choice.pc?.let(sync::has) == false) choice = Choice()
        asked?.let { if (sessionOf(it.pc, it.session) == null) asked = null }
        shown.value = SessionsState(
            pcs = sync.state.value.pcs.map(::blockOf),
            form = formState(),
            confirm = asked?.let(::question),
            confirmButton = asked?.let { if (it.fresh) "Start fresh" else "Stop" },
            busy = busy(),
            result = said?.text,
            startAgain = said?.again != null,
        )
        keepTime()
    }
}
