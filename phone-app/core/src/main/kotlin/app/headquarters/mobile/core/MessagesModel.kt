package app.headquarters.mobile.core

import java.time.ZoneId
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow

sealed interface Screen {
    data object Messages : Screen
    data object Pcs : Screen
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

/** Screen state and actions of "Messages" and of one thread. */
class MessagesModel(
    private val store: PcStore,
    private val sync: MessageSync,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val zone: ZoneId,
) {
    val state: StateFlow<MessagesState> get() = TODO()

    /** The app became visible. */
    fun show(): Unit = TODO()

    /** The app is no longer visible. */
    fun hide(): Unit = TODO()

    /** "Refresh". */
    fun refresh(): Unit = TODO()

    fun openThread(key: ThreadKey): Unit = TODO()

    /** "PCs". */
    fun openPcs(): Unit = TODO()

    /** Back to "Messages". */
    fun back(): Unit = TODO()

    /** "Show all" of one message. */
    fun showAll(message: String): Unit = TODO()
}
