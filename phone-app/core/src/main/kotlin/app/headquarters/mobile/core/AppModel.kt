package app.headquarters.mobile.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow

/** One line of the settings list. [note] is for example "No write code". */
data class PcRow(val id: PcId, val name: String, val status: String, val note: String?)

/**
 * The "Add PC" screen ([id] is null) or one PC's screen. The two key fields hold only what was
 * typed here, never a stored secret.
 */
data class Editor(
    val id: PcId?,
    val name: String = "",
    val address: String = "",
    val readKey: String = "",
    val writeCode: String = "",
    val errors: Map<Field, String> = emptyMap(),
    val confirmRemove: Boolean = false,
    /** The answer to "Check write code", or why saving did not work. */
    val result: String? = null,
)

/**
 * @param emptyText set when there is no PC
 * @param message about the whole app, for example a damaged list
 * @param editor null while the list is shown
 */
data class AppState(
    val pcs: List<PcRow> = emptyList(),
    val emptyText: String? = null,
    val message: String? = null,
    val editor: Editor? = null,
)

/** Screen state and actions. Work that waits runs in [scope]. */
class AppModel(
    private val store: PcStore,
    private val box: SecretBox,
    private val vault: WriteCodeVault,
    private val checker: StatusChecker,
    private val writer: RelayWriter,
    private val scope: CoroutineScope,
) {
    val state: StateFlow<AppState>
        get() = TODO()

    /** The list was opened: shows the stored PCs and checks them. */
    fun open(): Unit = TODO()

    /** "Check connection". */
    fun checkConnection(): Unit = TODO()

    fun addPc(): Unit = TODO()

    fun editPc(id: PcId): Unit = TODO()

    /** A field of the editor was typed or pasted into. */
    fun input(field: Field, value: String): Unit = TODO()

    fun save(): Unit = TODO()

    /** "Cancel" or back: returns to the list without saving. */
    fun close(): Unit = TODO()

    /** "Remove PC": asks first. */
    fun remove(): Unit = TODO()

    fun confirmRemove(): Unit = TODO()

    fun cancelRemove(): Unit = TODO()

    fun checkWriteCode(): Unit = TODO()
}
