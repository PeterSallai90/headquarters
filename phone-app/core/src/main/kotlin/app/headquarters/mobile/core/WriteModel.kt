package app.headquarters.mobile.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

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

/** Writing: drafts, targets, the one write under way and its result (#138). */
class WriteModel(
    private val sync: MessageSync,
    private val messages: MessagesModel,
    private val writer: RelayWriter,
    private val checker: StatusChecker,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val shown = MutableStateFlow(WriteState())

    val state: StateFlow<WriteState> = shown.asStateFlow()

    /** The field of the thread or of the form changed. */
    fun type(text: String): Unit = TODO("#138")

    /** A tap on an open question. */
    fun selectQuestion(id: String): Unit = TODO("#138")

    /** "Send as new message". */
    fun sendAsNew(): Unit = TODO("#138")

    /** "Send", in the thread or in the form. */
    fun send(): Unit = TODO("#138")

    /** A choice button. */
    fun choose(id: String, choice: PrivateText): Unit = TODO("#138")

    fun askDelete(id: String): Unit = TODO("#138")

    fun confirmDelete(): Unit = TODO("#138")

    fun cancelDelete(): Unit = TODO("#138")

    fun selectPc(id: PcId): Unit = TODO("#138")

    fun selectAccount(code: String): Unit = TODO("#138")

    /** Null is "Any session". */
    fun selectSession(name: String?): Unit = TODO("#138")

    /** The app was left. */
    fun leave(): Unit = TODO("#138")
}
