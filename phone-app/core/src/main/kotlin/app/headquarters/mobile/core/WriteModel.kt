package app.headquarters.mobile.core

import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * The bottom field of the open thread.
 *
 * @param target "Answer to: <start of the question>" or "New message to <session>"
 * @param question the id of the question that is answered; null: the text goes as a new message
 * @param canSend the Send button
 * @param blocked why sending is not possible
 * @param result what the last write of this thread said
 */
data class Compose(
    val text: PrivateText,
    val target: PrivateText,
    val question: String?,
    val canSend: Boolean,
    val blocked: PrivateText?,
    val result: PrivateText?,
)

data class FormPc(val id: PcId, val name: String)

/** @param listening null: unknown, so no dot */
data class FormAccount(val code: String, val label: String, val listening: Boolean?)

/**
 * The "New message" screen.
 *
 * @param sessions the listening sessions of the chosen account
 * @param session the chosen one; null is "Any session"
 */
data class NewMessageForm(
    val pcs: List<FormPc>,
    val pc: PcId?,
    val accounts: List<FormAccount>,
    val account: String?,
    val sessions: List<String>,
    val session: String?,
    val text: PrivateText,
    val canSend: Boolean,
    val blocked: PrivateText?,
    val result: PrivateText?,
)

/** The question before a delete; [warning] is set for an open question. */
data class DeleteQuestion(val id: String, val warning: String?)

/**
 * @param compose set while a thread is open
 * @param form set while "New message" is shown
 * @param busy "Waiting for your fingerprint..." or "Sending...": fields and buttons are disabled
 * @param buttonsBlocked why the choice and "Delete" buttons are disabled
 */
data class WriteState(
    val compose: Compose? = null,
    val form: NewMessageForm? = null,
    val delete: DeleteQuestion? = null,
    val busy: String? = null,
    val buttonsBlocked: String? = null,
)

private const val NO_ANSWER_WARNING = "The session waiting for it gets no answer."
private const val BAD_SESSION = "This session name cannot be used."

/** A longer paste is dropped, so that the field never holds more than can be sent by far. */
private const val PASTE_LIMIT = 131_072

/**
 * Writing: drafts, targets, the one write under way and its result (#138).
 *
 * Confined to the one thread of [scope] (the main thread in the app), as [MessageSync] is. [state] is
 * computed at once in every action, so that a text field never loses a letter. Typed text is kept in
 * memory only.
 */
class WriteModel(
    private val sync: MessageSync,
    private val messages: MessagesModel,
    private val writer: RelayWriter,
    private val checker: StatusChecker,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** Where the text of a thread goes. */
    private sealed interface Target {
        /** The newest open question, else a new message. */
        data object Automatic : Target

        class Question(val id: String, val start: PrivateText) : Target

        data object NewMessage : Target
    }

    /** What the last write of a thread or of the form said. */
    private sealed interface Said {
        class Line(val text: String) : Said

        /** The message takes no answer: the words follow what is known about it. */
        class Closed(val pc: PcId, val id: String, val notice: Boolean) : Said
    }

    /** The bottom field of one thread, and what the thread showed last. */
    private class Draft {
        var text = ""
        var tooLong = false
        var target: Target = Target.Automatic
        var said: Said? = null
        var title = ""
        var pcName = ""
        var sendTo: SendTo? = null
    }

    /** The "New message" screen. */
    private class Form {
        var pc: PcId? = null

        /** The PC the form is filled in for, chosen or preselected; the form goes with it. */
        var filledFor: PcId? = null
        var account: String? = null
        var session: String? = null

        /** The session follows who listens, until the owner chooses one or types. */
        var follows = true
        var text = ""
        var tooLong = false
        var said: Said? = null
    }

    /**
     * The write under way; [thread] is null for the form, and [form] is the one it was sent from. PC,
     * target and text are fixed at the tap.
     */
    private class Write(
        val pc: PcId,
        val request: WriteRequest,
        val thread: ThreadKey?,
        val clearsText: Boolean,
        val form: Form? = null,
    ) {
        var sending = false
        var job: Job? = null
    }

    private class Deleting(val thread: ThreadKey, val id: String)

    /** What the bottom field would do now. */
    private class Plan(val target: String, val question: String?, val request: WriteRequest, val blocked: String?)

    /** What "Send" of the form would do now. */
    private class FormPlan(
        val pc: PcMessages?,
        val sessions: List<String>,
        val request: WriteRequest.NewMessage,
        val blocked: String?,
    )

    private val shown = MutableStateFlow(WriteState())
    private val drafts = HashMap<ThreadKey, Draft>()
    private var form = Form()
    private var current: Write? = null
    private var deleting: Deleting? = null

    val state: StateFlow<WriteState> = shown.asStateFlow()

    init {
        scope.launch { combine(sync.state, messages.state) { _, _ -> }.collect { update() } }
    }

    /** The field of the thread or of the form changed. */
    fun type(text: String) {
        if (current != null) return
        when (val screen = messages.screen) {
            is Screen.OpenThread -> typeInThread(screen.key, text)
            Screen.NewMessage -> typeInForm(text)
            else -> return
        }
        update()
    }

    /** A tap on an open question. */
    fun selectQuestion(id: String) {
        val key = idleThread() ?: return
        val draft = draft(key)
        draft.said = null
        val question = sync.find(key.pc, id)
        if (question?.isOpenQuestion == true) {
            draft.target = Target.Question(id, PrivateText(preview(question.text.value)))
        }
        update()
    }

    /** "Send as new message". */
    fun sendAsNew() {
        val key = idleThread() ?: return
        val draft = draft(key)
        draft.said = null
        draft.target = Target.NewMessage
        update()
    }

    /** "Send", in the thread or in the form. */
    fun send() {
        if (current != null) return
        when (val screen = messages.screen) {
            is Screen.OpenThread -> sendInThread(screen.key)
            Screen.NewMessage -> sendForm()
            else -> {}
        }
    }

    /** A choice button. */
    fun choose(id: String, choice: PrivateText) {
        val key = idleThread() ?: return
        val draft = draft(key)
        draft.said = null
        if (deviceProblem(key.pc) == null && isOpen(key.pc, id)) {
            val request = WriteRequest.Answer(id, choice)
            val problem = textProblem(request, choice.value)
            if (problem == null) return start(Write(key.pc, request, key, clearsText = false))
            draft.said = Said.Line(problem)
        }
        update()
    }

    fun askDelete(id: String) {
        val key = idleThread() ?: return
        draft(key).said = null
        if (deviceProblem(key.pc) == null && sync.find(key.pc, id) != null) deleting = Deleting(key, id)
        update()
    }

    fun confirmDelete() {
        val asked = deleting ?: return
        deleting = null
        val pc = asked.thread.pc
        if (current == null && deviceProblem(pc) == null && sync.find(pc, asked.id) != null) {
            start(Write(pc, WriteRequest.Delete(asked.id), asked.thread, clearsText = false))
        } else {
            update()
        }
    }

    fun cancelDelete() {
        deleting = null
        update()
    }

    fun selectPc(id: PcId) {
        if (current != null) return
        form.said = null
        val other = id != formPc()?.id
        form.pc = id
        if (other) sessionAnew()
        update()
    }

    fun selectAccount(code: String) {
        if (current != null || code !in ACCOUNTS) return
        form.said = null
        if (code != form.account) {
            form.account = code
            sessionAnew()
        }
        update()
    }

    /** Null is "Any session". */
    fun selectSession(name: String?) {
        if (current != null) return
        form.said = null
        form.session = name
        form.follows = false
        update()
    }

    /** "New message" with this PC, account and session chosen (#139). Typed text stays. */
    internal fun writeTo(pc: PcId, account: String, session: String) {
        if (current != null) return
        form.said = null
        form.pc = pc
        form.filledFor = pc
        form.account = account
        form.session = session
        form.follows = false
        update()
    }

    /**
     * The app was left. A write that still waits for the fingerprint is given up; one that is being sent
     * goes on, and its result is shown on return.
     */
    fun leave() {
        val write = current ?: return
        if (write.sending) return
        giveUp(write, Said.Line(CANCELLED))
        update()
    }

    private fun openKey(): ThreadKey? = (messages.screen as? Screen.OpenThread)?.key

    /** The open thread, while no write is under way. */
    private fun idleThread(): ThreadKey? = openKey()?.takeIf { current == null }

    private fun viewOf(key: ThreadKey): ThreadView? = messages.state.value.thread?.takeIf { it.key == key }

    private fun draft(key: ThreadKey): Draft = drafts.getOrPut(key) { Draft() }

    private fun isOpen(pc: PcId, id: String): Boolean = sync.find(pc, id)?.isOpenQuestion == true

    private fun typeInThread(key: ThreadKey, text: String) {
        val view = viewOf(key) ?: return
        val draft = draft(key)
        draft.said = null
        draft.tooLong = text.length > PASTE_LIMIT
        if (draft.tooLong) return
        draft.text = text
        // Once the owner types, the target does not change by itself.
        if (text.isNotEmpty() && draft.target == Target.Automatic) {
            draft.target = view.questions.firstOrNull { isOpen(key.pc, it.id) }
                ?.let { Target.Question(it.id, it.start) } ?: Target.NewMessage
        }
    }

    private fun typeInForm(text: String) {
        form.said = null
        form.tooLong = text.length > PASTE_LIMIT
        if (form.tooLong) return
        if (text.isNotEmpty() && form.follows && form.account != null) {
            form.session = preselected()
            form.follows = false
        }
        form.text = text
        // With several PCs and none chosen, the text belongs to none of them.
        form.filledFor = formPc()?.id
    }

    private fun sendInThread(key: ThreadKey) {
        val view = viewOf(key) ?: return
        val draft = draft(key)
        draft.said = null
        val plan = plan(key, view, draft)
        if (plan.blocked == null) start(Write(key.pc, plan.request, key, clearsText = true)) else update()
    }

    private fun sendForm() {
        form.said = null
        val plan = formPlan()
        val pc = plan.pc
        if (plan.blocked == null && pc != null) {
            start(Write(pc.id, plan.request, thread = null, clearsText = true, form = form))
        } else {
            update()
        }
    }

    /** Sets "Waiting for your fingerprint..." before anything can wait, so a second tap does nothing. */
    private fun start(write: Write) {
        current = write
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
                // Its words may hold what was typed: they are dropped.
                if (looked) WriteResult.Unsure else null
            }
            // Given up meanwhile: nothing was sent, and that was said then.
            if (current !== write) return
            current = null
            if (result == null) say(write, Said.Line(NOTHING_SENT)) else apply(write, result)
            update()
        } finally {
            // The work ended without a result, and not because it was given up here.
            if (current === write) {
                current = null
                if (!write.sending) say(write, Said.Line(CANCELLED))
                update()
            }
        }
    }

    /**
     * Runs directly before the request, on this thread and without waiting: is this write still wanted?
     * From a yes on, the app does not cancel it any more.
     */
    private fun lastLook(write: Write): Boolean {
        if (current !== write || !sync.isVisible || !sync.has(write.pc) || !stillThere(write)) return false
        write.sending = true
        update()
        return true
    }

    /** What an answer or a delete is for is still as it was. */
    private fun stillThere(write: Write): Boolean = when (val request = write.request) {
        is WriteRequest.Answer -> isOpen(write.pc, request.id)
        is WriteRequest.Delete -> sync.find(write.pc, request.id) != null
        else -> true
    }

    private fun idOf(request: WriteRequest): String? = when (request) {
        is WriteRequest.Answer -> request.id
        is WriteRequest.Delete -> request.id
        else -> null
    }

    /** Ends a write that was not sent yet; the fingerprint window closes with it. */
    private fun giveUp(write: Write, said: Said) {
        current = null
        say(write, said)
        write.job?.cancel()
    }

    private fun say(write: Write, said: Said) {
        val thread = write.thread
        if (thread == null) write.form?.said = said else draft(thread).said = said
    }

    /**
     * What the relay's answer means here. The model's own state is set first and the sync is told after,
     * because the sync publishes at once.
     */
    private fun apply(write: Write, result: WriteResult) {
        val status = if (result == WriteResult.CodeRejected) RelayStatus.Connected else statusAfter(result)
        status?.let { checker.report(write.pc, it) }
        val request = write.request
        val id = idOf(request)
        when (result) {
            WriteResult.Accepted -> accepted(write)
            is WriteResult.Created -> if (request is WriteRequest.NewMessage) created(write, request, result.id)
            is WriteResult.NotOpen -> if (id != null) {
                say(write, Said.Closed(write.pc, id, result.notice))
                sync.reload(write.pc)
            }

            WriteResult.Gone -> if (id != null) {
                say(write, Said.Line(GONE))
                sync.removed(write.pc, id)
            }

            is WriteResult.Failed -> {
                say(write, Said.Line("${textOf(result)}. Nothing was sent."))
                sync.reload(write.pc)
            }

            WriteResult.Unsure -> {
                say(write, Said.Line(UNSURE))
                sync.reload(write.pc)
            }

            // The last look said no, although the write was not given up here.
            WriteResult.Withdrawn -> say(
                write,
                if (id != null && !stillThere(write)) Said.Closed(write.pc, id, false) else Said.Line(CANCELLED),
            )

            WriteResult.MustReenter, WriteResult.NoWriteCode -> {
                say(write, Said.Line(textOf(result)))
                sync.wake()
            }

            else -> say(write, Said.Line(textOf(result)))
        }
    }

    /** An answer or a delete was taken. */
    private fun accepted(write: Write) {
        when (val request = write.request) {
            is WriteRequest.Answer -> {
                // After a choice, typed text stays.
                if (write.clearsText) write.thread?.let(::clear)
                val answer = Answer(request.text, "phone", Instant.ofEpochMilli(now()).toString())
                sync.answered(write.pc, request.id, answer)
            }

            is WriteRequest.Delete -> sync.removed(write.pc, request.id)
            else -> {}
        }
    }

    private fun clear(key: ThreadKey) {
        val draft = draft(key)
        draft.text = ""
        draft.tooLong = false
        draft.target = Target.Automatic
    }

    private fun created(write: Write, request: WriteRequest.NewMessage, id: String) {
        val message = Message(
            id = id,
            session = request.session.orEmpty(),
            account = request.account,
            text = request.text,
            choices = emptyList(),
            from = "phone",
            created = Instant.ofEpochMilli(now()).toString(),
            state = "open",
            kind = "task",
            answer = null,
        )
        val pc = sync.state.value.pcs.find { it.id == write.pc }
        val nobody = nobodyListens(pc?.presence, request.session, request.account)
        val said = Said.Line(if (nobody) STORED else SENT)
        val thread = write.thread
        if (thread != null) {
            clear(thread)
            say(write, said)
            sync.added(write.pc, message)
            return
        }
        // The form is another one already when its PC went while the message was on its way.
        val same = form === write.form
        if (same) form = Form()
        sync.added(write.pc, message)
        // The thread of the new message opens, unless the owner has gone elsewhere meanwhile.
        if (!same || messages.screen != Screen.NewMessage || pc == null) return
        val key = keyOf(write.pc, message)
        val draft = draft(key)
        draft.said = said
        draft.title = titleOf(key, message)
        draft.pcName = pcNameOf(key, pc)
        messages.openThread(key)
    }

    /**
     * True only when it is known that no listener would take the task. A listener without a name is seen
     * only in the state of its account.
     */
    private fun nobodyListens(presence: Presence?, session: String?, account: String?): Boolean {
        if (presence == null) return false
        val wanted = session?.let(::sessionKey)
        val taken = presence.sessions.any {
            (account == null || it.account == null || it.account == account) && (wanted == null || it.key == wanted)
        }
        if (taken) return false
        val accounts = if (account == null) ACCOUNTS else listOf(account)
        return accounts.none { code -> presence.accounts[code] == true && presence.sessions.none { it.account == code } }
    }

    // ---- the form ----

    private fun formPc(): PcMessages? {
        val pcs = sync.state.value.pcs
        return pcs.find { it.id == form.pc } ?: pcs.singleOrNull()
    }

    /** The listening sessions of the chosen account. */
    private fun formSessions(): List<String> {
        val account = form.account ?: return emptyList()
        return formPc()?.presence?.sessions?.filter { it.account == account }?.map { it.session }?.distinct()
            .orEmpty()
    }

    private fun preselected(): String? = formSessions().singleOrNull()

    /** Another PC or account: the session chosen before does not belong to it. */
    private fun sessionAnew() {
        form.session = preselected()
        form.follows = form.text.isEmpty()
    }

    private fun formPlan(): FormPlan {
        val pc = formPc()
        val session = if (form.follows) preselected() else form.session
        val account = form.account
        val request = WriteRequest.NewMessage(session, account, PrivateText(form.text))
        val blocked = busy()
            ?: (if (pc == null) noPc() else deviceProblem(pc.id))
            ?: draftProblem(form.text, form.tooLong, request)
            ?: (if (account == null) "Choose an account." else null)
            ?: BAD_SESSION.takeIf { session != null && !usableSession(session) }
        return FormPlan(pc, formSessions(), request, blocked)
    }

    private fun noPc(): String = if (sync.state.value.pcs.isEmpty()) "Add a PC first." else "Choose a PC."

    private fun formState(): NewMessageForm? {
        if (messages.screen != Screen.NewMessage) return null
        val plan = formPlan()
        val presence = plan.pc?.presence
        return NewMessageForm(
            pcs = sync.state.value.pcs.map { FormPc(it.id, it.name) },
            pc = plan.pc?.id,
            accounts = ACCOUNTS.map { code ->
                FormAccount(code, ACCOUNT_LABELS.getValue(code), presence?.let { it.accounts[code] == true })
            },
            account = form.account,
            sessions = plan.sessions,
            session = plan.request.session,
            text = plan.request.text,
            canSend = plan.blocked == null,
            blocked = plan.blocked?.let(::PrivateText),
            result = form.said?.let { PrivateText(words(it)) },
        )
    }

    // ---- the thread ----

    private fun plan(key: ThreadKey, view: ThreadView, draft: Draft): Plan {
        val question = when (val target = draft.target) {
            Target.Automatic -> view.questions.firstOrNull { isOpen(key.pc, it.id) }
                ?.let { Target.Question(it.id, it.start) }

            is Target.Question -> target
            Target.NewMessage -> null
        }
        val sendTo = draft.sendTo?.takeIf { view.items.isEmpty() } ?: view.sendTo
        val text = PrivateText(draft.text)
        val request = question?.let { WriteRequest.Answer(it.id, text) }
            ?: WriteRequest.NewMessage(sendTo.session, sendTo.account, text)
        val blocked = busy()
            ?: deviceProblem(key.pc)
            ?: draftProblem(draft.text, draft.tooLong, request)
            ?: if (question != null) {
                if (isOpen(key.pc, question.id)) null else closedText(sync.find(key.pc, question.id))
            } else {
                BAD_SESSION.takeIf { sendTo.session != null && !usableSession(sendTo.session) }
            }
        val target = question?.let { "Answer to: ${it.start.value}" }
            ?: "New message to ${sendTo.session ?: ANY_SESSION}"
        return Plan(target, question?.id, request, blocked)
    }

    private fun composeState(): Compose? {
        val key = openKey() ?: return null
        val view = viewOf(key) ?: return null
        val draft = drafts[key] ?: Draft()
        val plan = plan(key, view, draft)
        return Compose(
            text = PrivateText(draft.text),
            target = PrivateText(plan.target),
            question = plan.question,
            canSend = plan.blocked == null,
            blocked = plan.blocked?.let(::PrivateText),
            result = draft.said?.let { PrivateText(words(it)) },
        )
    }

    // ---- both ----

    private fun busy(): String? = current?.let { if (it.sending) SENDING else ASKING }

    private fun deviceProblem(id: PcId): String? = deviceProblem(sync.state.value.pcs.find { it.id == id })

    private fun draftProblem(text: String, tooLong: Boolean, request: WriteRequest): String? =
        if (tooLong) TOO_LONG else textProblem(request, text)

    private fun words(said: Said): String = when (said) {
        is Said.Line -> said.text
        is Said.Closed -> if (said.notice) NO_ANSWER_TAKEN else closedText(sync.find(said.pc, said.id))
    }

    /** Why a question takes no answer, from the message as it is known now. */
    private fun closedText(message: Message?): String = when {
        message == null || message.state == "deleted" -> DELETED
        message.kind != "question" -> NO_ANSWER_TAKEN
        message.state == "open" -> "Already answered or deleted. Loading it..."
        message.state == "answered" -> message.answer
            ?.let { "Already answered. ${answerLabel(it.from)}: ${preview(it.text.value)}" } ?: "Already answered"

        else -> NO_ANSWER_TAKEN
    }

    /** Brings everything in line with what is known now, then computes [state]. */
    private fun update() {
        tidy()
        shown.value = WriteState(
            compose = composeState(),
            form = formState(),
            delete = deleting?.let { asked ->
                DeleteQuestion(asked.id, NO_ANSWER_WARNING.takeIf { isOpen(asked.thread.pc, asked.id) })
            },
            busy = busy(),
            buttonsBlocked = openKey()?.let { busy() ?: deviceProblem(it.pc) },
        )
    }

    private fun tidy() {
        // A write that still waits for the fingerprint ends when its reason is gone.
        current?.takeUnless { it.sending }?.let { write ->
            val id = idOf(write.request)
            if (!sync.has(write.pc)) {
                giveUp(write, Said.Line(CANCELLED))
            } else if (id != null && !stillThere(write)) {
                giveUp(write, Said.Closed(write.pc, id, false))
            }
        }
        // What was typed for a PC goes with it.
        drafts.keys.filterNot { sync.has(it.pc) }.forEach {
            drafts.remove(it)
            messages.release(it)
        }
        if (form.filledFor?.let(sync::has) == false) form = Form()
        if (messages.screen == Screen.NewMessage) formPc()?.let { form.filledFor = it.id }
        val open = openKey()
        deleting?.let { if (it.thread != open || sync.find(it.thread.pc, it.id) == null) deleting = null }
        open?.let(::viewOf)?.let { view ->
            val draft = draft(view.key)
            draft.title = view.title
            draft.pcName = view.pcName
            if (view.items.isNotEmpty()) draft.sendTo = view.sendTo
        }
        for ((key, draft) in drafts.toList()) {
            val writing = current?.let { it.thread == key } == true
            val target = draft.target
            if (draft.text.isEmpty() && !writing && target is Target.Question && !isOpen(key.pc, target.id)) {
                draft.target = Target.Automatic
            }
            if (draft.text.isNotEmpty() || draft.said != null || writing) {
                val unsent = preview(draft.text).takeIf { it.isNotEmpty() }?.let(::PrivateText)
                messages.hold(key, draft.title, draft.pcName, unsent)
            } else {
                messages.release(key)
            }
        }
    }
}
