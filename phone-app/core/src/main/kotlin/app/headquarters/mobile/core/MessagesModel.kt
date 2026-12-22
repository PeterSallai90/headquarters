package app.headquarters.mobile.core

import java.time.ZoneId
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface Screen {
    data object Messages : Screen
    data object Pcs : Screen
    data object NewMessage : Screen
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

private const val NO_PCS = "No PCs yet"
private const val NO_MESSAGES = "No messages. Start /listen in a Claude session on a PC."

/** Screen state and actions of "Messages" and of one thread. */
class MessagesModel(
    private val sync: MessageSync,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val zone: ZoneId,
) {
    /** What the owner chose: the screen, and the messages after "Show all". */
    private class Chosen(val screen: Screen, val expanded: Set<String> = emptySet())

    private val chosen = MutableStateFlow(Chosen(Screen.Messages))
    private val shown = MutableStateFlow(MessagesState(Screen.Messages, emptyList(), emptyList(), null, false, null))

    val state: StateFlow<MessagesState> = shown.asStateFlow()

    init {
        scope.launch {
            combine(sync.state, chosen, ::Pair).collect { (known, choice) ->
                val next = withContext(work) { build(known, choice) }
                // A thread whose last message went is closed.
                if (choice.screen is Screen.OpenThread && next.thread == null && known.read) {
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

    /** "PCs". */
    fun openPcs() {
        chosen.value = Chosen(Screen.Pcs)
    }

    /** "New message". */
    fun openNewMessage() {
        TODO("#138: the New message screen")
    }

    /** Back to "Messages". */
    fun back() {
        chosen.value = Chosen(Screen.Messages)
    }

    /** "Show all" of one message. */
    fun showAll(message: String) = chosen.update { Chosen(it.screen, it.expanded + message) }

    private fun build(known: SyncState, choice: Chosen): MessagesState {
        val noPcs = known.read && known.pcs.isEmpty()
        val rows = rowsOf(known.pcs, zone)
        val emptyText = when {
            noPcs -> NO_PCS
            known.read && rows.isEmpty() && known.pcs.none { it.starting } -> NO_MESSAGES
            else -> null
        }
        val thread = (choice.screen as? Screen.OpenThread)?.let {
            threadViewOf(known.pcs, it.key, choice.expanded, zone)
        }
        return MessagesState(choice.screen, known.pcs.mapNotNull(::noticeOf), rows, emptyText, noPcs, thread)
    }

    /** The line at the top for a PC that is not read. */
    private fun noticeOf(pc: PcMessages): String? {
        val status = pc.status ?: return "${pc.name}$CHECKING"
        if (status == RelayStatus.Connected) return null
        val from = pc.updatedAt?.let { ", shown from ${timeText(it, zone)}" }.orEmpty()
        return "${pc.name}: ${statusText(status)}$from"
    }
}
