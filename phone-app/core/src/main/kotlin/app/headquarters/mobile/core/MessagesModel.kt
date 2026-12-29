package app.headquarters.mobile.core

import java.time.ZoneId
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface Screen {
    data object Messages : Screen
    data object Pcs : Screen
    data object NewMessage : Screen
    data object Sessions : Screen
    data object StartSession : Screen
    data object Exam : Screen
    data class OpenThread(val key: ThreadKey) : Screen
}

data class MessagesState(
    val screen: Screen,
    val notices: List<String>,
    val threads: List<ThreadRow>,
    val emptyText: String?,
    val noPcs: Boolean,
    val thread: ThreadView?,
)

/** How the line at the top ends for a PC at its first check: that is no problem yet. */
const val CHECKING = ": checking..."

/** As long as the id of a message can be; our ids of PCs are shorter. */
private const val LONGEST_ID = 64

private const val NOT_SENT = "Not sent: "
private const val NO_PCS = "No PCs yet"
private const val NO_MESSAGES = "No messages. Start /listen in a Claude session on a PC, or tap New message."

/** Screen state and actions of "Messages" and of one thread. */
class MessagesModel(
    private val sync: MessageSync,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val zone: ZoneId,
) {
    /**
     * What the owner chose: the screen, and the messages after "Show all".
     *
     * @param back where "Back" goes
     */
    private class Chosen(
        val screen: Screen,
        val expanded: Set<String> = emptySet(),
        val back: Screen = Screen.Messages,
    )

    /**
     * A thread that stays open without messages, as it was last shown.
     *
     * @param unsent the start of its typed text; null when there is none
     */
    private data class Held(val title: String, val pcName: String, val unsent: PrivateText?)

    private val chosen = MutableStateFlow(Chosen(Screen.Messages))
    private val held = MutableStateFlow<Map<ThreadKey, Held>>(emptyMap())
    private val shown = MutableStateFlow(MessagesState(Screen.Messages, emptyList(), emptyList(), null, false, null))

    val state: StateFlow<MessagesState> = shown.asStateFlow()

    init {
        scope.launch {
            combine(sync.state, chosen, held, ::Triple).collect { (known, choice, kept) ->
                val next = withContext(work) { build(known, choice, kept) }
                // A thread whose last message went is closed, unless it was held meanwhile.
                val screen = choice.screen
                if (screen is Screen.OpenThread && next.thread == null && known.read &&
                    (screen.key !in held.value || known.pcs.none { it.id == screen.key.pc })
                ) {
                    chosen.compareAndSet(choice, Chosen(Screen.Messages))
                } else {
                    shown.value = next
                }
            }
        }
    }

    /** The app became visible. */
    fun show() = sync.show()

    /** The app is no longer visible. */
    fun hide() = sync.hide()

    /** "Refresh". */
    fun refresh() = sync.refresh()

    fun openThread(key: ThreadKey) {
        chosen.value = Chosen(Screen.OpenThread(key))
    }

    /** A thread or "New message" opened on "Sessions": "Back" returns there. */
    internal fun openFromSessions(screen: Screen) {
        chosen.value = Chosen(screen, back = Screen.Sessions)
    }

    /** The thread of a sent "New message": "Back" goes where it would have gone from the form. */
    internal fun openSent(key: ThreadKey) {
        chosen.update { Chosen(Screen.OpenThread(key), back = it.back) }
    }

    /**
     * A tapped notification. Any app can send these ids, so they are only looked up in the stored
     * messages; unknown ones open the list. With the app closed the list is read first, and a screen
     * chosen meanwhile stays.
     */
    fun openFromNotification(pc: String?, message: String?) {
        val list = Chosen(Screen.Messages)
        chosen.value = list
        if (pc == null || message == null || pc.length > LONGEST_ID || message.length > LONGEST_ID) return
        scope.launch {
            val id = PcId(pc)
            val known = sync.state.first { it.read }
            val found = known.pcs.find { it.id == id }?.messages?.find { it.id == message } ?: return@launch
            chosen.compareAndSet(list, Chosen(Screen.OpenThread(keyOf(id, found))))
        }
    }

    /** "PCs". */
    fun openPcs() {
        chosen.value = Chosen(Screen.Pcs)
    }

    /** "New message". */
    fun openNewMessage() {
        chosen.value = Chosen(Screen.NewMessage)
    }

    /** "Sessions". */
    fun openSessions() {
        chosen.value = Chosen(Screen.Sessions)
    }

    /** "Start a session". */
    fun openStartSession() {
        chosen.value = Chosen(Screen.StartSession)
    }

    /** "Exam practice". */
    fun openExam() {
        chosen.value = Chosen(Screen.Exam)
    }

    /** The screen as chosen now; [state] follows it a little later. */
    internal val screen: Screen get() = chosen.value.screen

    /** The thread holds typed text, a result or a write: it stays open when its last message goes. */
    internal fun hold(key: ThreadKey, title: String, pcName: String, unsent: PrivateText?) {
        held.update { it + (key to Held(title, pcName, unsent)) }
    }

    internal fun release(key: ThreadKey) {
        held.update { it - key }
    }

    /** "Back": to "Sessions" from what was opened there, otherwise to "Messages". */
    fun back() {
        chosen.update { Chosen(it.back) }
    }

    /** "Show all" of one message. */
    fun showAll(message: String) = chosen.update { Chosen(it.screen, it.expanded + message, it.back) }

    private fun build(known: SyncState, choice: Chosen, kept: Map<ThreadKey, Held>): MessagesState {
        val noPcs = known.read && known.pcs.isEmpty()
        val written = rowsOf(known.pcs, zone)
        val rows = unsentRows(known.pcs, kept, written) + written
        val emptyText = when {
            noPcs -> NO_PCS
            known.read && rows.isEmpty() && known.pcs.none { it.starting } -> NO_MESSAGES
            else -> null
        }
        val thread = (choice.screen as? Screen.OpenThread)?.let {
            threadViewOf(known.pcs, it.key, choice.expanded, zone) ?: emptyThread(known, it.key, kept[it.key])
        }
        return MessagesState(choice.screen, known.pcs.mapNotNull(::noticeOf), rows, emptyText, noPcs, thread)
    }

    /** The held threads that have typed text and no message any more, by title. */
    private fun unsentRows(pcs: List<PcMessages>, kept: Map<ThreadKey, Held>, written: List<ThreadRow>): List<ThreadRow> {
        val listed = written.mapTo(HashSet()) { it.key }
        return kept.mapNotNull { (key, was) ->
            val text = was.unsent?.takeUnless { key in listed } ?: return@mapNotNull null
            val pc = pcs.find { it.id == key.pc } ?: return@mapNotNull null
            ThreadRow(
                key = key,
                title = was.title,
                pcName = was.pcName,
                preview = PrivateText(NOT_SENT + text.value),
                time = "",
                question = false,
                listening = listensTo(pc, key),
                old = pc.old,
            )
        }.sortedWith(compareBy<ThreadRow, String>(String.CASE_INSENSITIVE_ORDER) { it.title }.thenBy { it.pcName })
    }

    /** A held thread without messages, while its PC is listed. */
    private fun emptyThread(known: SyncState, key: ThreadKey, was: Held?): ThreadView? {
        if (was == null || known.pcs.none { it.id == key.pc }) return null
        val session = was.title.takeIf { key.session.isNotEmpty() }?.let(::collapsed)
        return ThreadView(key, was.title, was.pcName, emptyList(), sendTo = SendTo(session, key.account))
    }

    /** The line at the top for a PC that is not read. */
    private fun noticeOf(pc: PcMessages): String? {
        val status = pc.status ?: return "${pc.name}$CHECKING"
        if (status == RelayStatus.Connected) return null
        val from = pc.updatedAt?.let { ", shown from ${timeText(it, zone)}" }.orEmpty()
        return "${pc.name}: ${statusText(status)}$from"
    }
}
