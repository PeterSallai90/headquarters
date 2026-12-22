package app.headquarters.mobile.core

import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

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
    /** "Check write code" is running. */
    val checking: Boolean = false,
) {
    /** A typed key is not stored yet, so a check would test the old one. */
    val unsavedKeys: Boolean get() = readKey.isNotEmpty() || writeCode.isNotEmpty()

    /** Typed keys never appear in a text made from this object. */
    override fun toString(): String = "Editor(id=$id, name=$name, address=$address, " +
        "readKey=${masked(readKey)}, writeCode=${masked(writeCode)}, errors=$errors, " +
        "confirmRemove=$confirmRemove, result=$result, checking=$checking)"

    private fun masked(key: String) = if (key.isEmpty()) "" else "***"
}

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

private const val INPUT_LIMIT = 4096
private const val TOO_LONG = "Too long"
private const val NO_WRITE_CODE = "No write code"
private const val ENTER_WRITE_CODE = "Enter the write code again"
private const val ENTER_READ_KEY = "Enter the read key again"
private const val DAMAGED =
    "The stored list of PCs could not be read. It was set aside, so the list starts empty. Add your PCs again."
private const val SAVE_FAILED = "Saving did not work. Try again."
private const val REMOVE_FAILED = "Removing did not work. Try again."

/** Screen state and actions. Work that waits runs in [scope]. */
class AppModel(
    private val store: PcStore,
    private val box: SecretBox,
    private val vault: WriteCodeVault,
    private val checker: StatusChecker,
    private val writer: RelayWriter,
    private val scope: CoroutineScope,
    private val sync: MessageSync,
) {
    private val shown = MutableStateFlow(AppState())
    private val rows = Any()

    /** Saving or checking the write code: one at a time, given up when the screen is left. */
    private var work: Job? = null

    val state: StateFlow<AppState> = shown.asStateFlow()

    init {
        scope.launch { checker.statuses.collect { refresh() } }
        scope.launch { sync.samePc.collect { refresh() } }
    }

    /** The list was opened: shows the stored PCs and checks them. */
    fun open() = check(manual = false)

    /** "Check connection". */
    fun checkConnection() = check(manual = true)

    fun addPc() {
        giveUp()
        shown.update { it.copy(editor = Editor(id = null)) }
    }

    fun editPc(id: PcId) {
        giveUp()
        val pc = store.load().pcs.find { it.id == id } ?: return refresh()
        val editor = Editor(id, pc.name, pc.address, result = if (pc.writeCodeLost) ENTER_WRITE_CODE else null)
        shown.update { it.copy(editor = editor) }
    }

    /** A field of the editor was typed or pasted into. */
    fun input(field: Field, value: String) = change { editor ->
        if (value.length > INPUT_LIMIT) {
            editor.copy(errors = editor.errors + (field to TOO_LONG))
        } else {
            val typed = when (field) {
                Field.Name -> editor.copy(name = value)
                Field.Address -> editor.copy(address = value)
                Field.ReadKey -> editor.copy(readKey = value)
                Field.WriteCode -> editor.copy(writeCode = value)
            }
            typed.copy(errors = editor.errors - field, result = null)
        }
    }

    fun save() {
        val editor = shown.value.editor ?: return
        // A dropped paste must not end in a save without it.
        if (work?.isActive == true || TOO_LONG in editor.errors.values) return
        change { it.copy(errors = emptyMap(), result = null) }
        work = scope.launch {
            try {
                keep(editor)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                change { it.copy(result = SAVE_FAILED) }
            }
        }
    }

    /** "Cancel" or back: returns to the list without saving. */
    fun close() {
        giveUp()
        leave()
    }

    /** "Remove PC": asks first. */
    fun remove() = change { if (it.id != null) it.copy(confirmRemove = true) else it }

    fun confirmRemove() {
        val editor = shown.value.editor ?: return
        val id = editor.id ?: return
        if (!editor.confirmRemove) return
        giveUp()
        try {
            store.remove(id)
        } catch (e: Exception) {
            return change { it.copy(confirmRemove = false, result = REMOVE_FAILED, checking = false) }
        }
        runCatching { vault.delete(id) }
        checker.forget(id)
        sync.forget(id)
        leave()
        sync.wake()
    }

    fun cancelRemove() = change { it.copy(confirmRemove = false) }

    fun checkWriteCode() {
        val editor = shown.value.editor ?: return
        val id = editor.id ?: return
        if (work?.isActive == true || editor.unsavedKeys) return
        change { it.copy(result = null, checking = true) }
        work = scope.launch {
            val text = try {
                val result = writer.send(id, WriteRequest.CheckWriteCode)
                when (result) {
                    WriteResult.Accepted, WriteResult.CodeRejected -> checker.report(id, RelayStatus.Connected)
                    is WriteResult.Failed -> checker.report(id, result.status)
                    else -> {}
                }
                textOf(result)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                "That did not work. Try again."
            }
            refresh()
            change { if (it.id == id) it.copy(result = text, checking = false) else it }
        }
    }

    private fun check(manual: Boolean) {
        refresh()
        scope.launch {
            try {
                checker.checkAll(manual)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The rows keep what was known before.
            }
            refresh()
            sync.wake()
        }
    }

    private suspend fun keep(editor: Editor) {
        val stored = store.load().pcs
        val old = stored.find { it.id == editor.id }
        if (editor.id != null && old == null) return leave()

        val storedKey = if (old != null && editor.readKey.isBlank()) box.open(old.id, old.readKey) else null
        val checked = PcInput.check(
            PcDraft(editor.name, editor.address, editor.readKey, editor.writeCode),
            stored.filter { it.id != editor.id }.map { it.name },
            editing = old != null,
            storedReadKey = storedKey,
        )
        storedKey?.bytes?.fill(0)
        val pc = when (checked) {
            is InputResult.Invalid -> return change { it.copy(errors = checked.errors) }
            is InputResult.Valid -> checked.pc
        }

        val id = old?.id ?: PcId(UUID.randomUUID().toString())
        val newReadKey = pc.readKey?.let { sealReadKey(id, it) }
        val newCode = pc.writeCode?.let { code ->
            sealWriteCode(id, code, promptSubtitle(pc.name, pc.address), hasCode = old?.writeCode != null) ?: return
        }
        currentCoroutineContext().ensureActive()

        // Read again: a check may have recorded something while the prompt was open.
        val latest = store.load().pcs.find { it.id == id }
        val accessChanged = latest != null && (latest.address != pc.address || newReadKey != null)
        val kept = latest?.takeUnless { accessChanged }
        store.save(
            Pc(
                id = id,
                name = pc.name,
                address = pc.address,
                readKey = newReadKey ?: checkNotNull(latest).readKey,
                writeCode = newCode ?: latest?.writeCode,
                writeCodeLost = newCode == null && latest?.writeCodeLost == true,
                readKeyRejected = kept?.readKeyRejected == true,
                lockedUntil = kept?.lockedUntil ?: 0,
            ),
        )
        // What was read from the old address does not belong to the new one.
        if (latest != null && latest.address != pc.address) sync.forget(id)
        if (accessChanged) checker.forget(id)
        leave()
        // A new address or key is tried once, before the messages are read with it.
        if (latest == null || accessChanged) sync.checkFirst(id)
        sync.wake()
    }

    private fun sealReadKey(id: PcId, key: String): Sealed {
        val plain = key.encodeToByteArray()
        return try {
            box.seal(id, plain)
        } finally {
            plain.fill(0)
        }
    }

    /** Null when the code was not sealed: the screen then says why, and nothing is saved. */
    private suspend fun sealWriteCode(id: PcId, code: String, subtitle: String, hasCode: Boolean): Sealed? {
        val plain = code.encodeToByteArray()
        val result = try {
            when (vault.availability()) {
                FingerprintAvailability.NoneEnrolled -> SealResult.NoneEnrolled
                FingerprintAvailability.Unavailable -> SealResult.Unavailable
                FingerprintAvailability.Ready -> vault.seal(id, plain, PromptText("Save write code", subtitle))
            }
        } finally {
            plain.fill(0)
        }
        val why = when (result) {
            is SealResult.Ok -> return result.sealed
            SealResult.Cancelled -> "Cancelled. Nothing was saved."
            SealResult.TooManyAttempts -> "Too many tries. Nothing was saved. Wait a moment and try again."
            SealResult.NoneEnrolled ->
                "Nothing was saved. Set up a fingerprint in the phone's settings first, or leave the write code empty."
            SealResult.Unavailable ->
                "Nothing was saved. The fingerprint sensor cannot be used now. Try again, or leave the write code empty."
        }
        // No key is left behind for a PC that has no stored code.
        if (!hasCode) runCatching { vault.delete(id) }
        change { it.copy(result = why) }
        return null
    }

    private fun textOf(result: WriteResult): String = when (result) {
        WriteResult.Accepted -> "Write code accepted"
        WriteResult.CodeRejected -> "Write code rejected"
        is WriteResult.Failed -> statusText(result.status)
        WriteResult.Cancelled -> "Cancelled. Nothing was sent."
        WriteResult.TooManyAttempts -> "Too many tries. Nothing was sent. Wait a moment and try again."
        WriteResult.NoneEnrolled -> "Nothing was sent. Set up a fingerprint in the phone's settings first."
        WriteResult.Unavailable -> "Nothing was sent. The fingerprint sensor cannot be used now. Try again. " +
            "If this keeps happening, enter the write code again and save."
        WriteResult.MustReenter -> ENTER_WRITE_CODE
        WriteResult.NoWriteCode -> NO_WRITE_CODE
        WriteResult.SameAsReadKey -> "Nothing was sent. The write code is the same as the read key. Enter it again."
        // "Check write code" never gives the results of the other writes.
        else -> statusText(RelayStatus.NotARelay)
    }

    private fun noteOf(pc: Pc): String? = when {
        pc.writeCodeLost -> ENTER_WRITE_CODE
        checker.readKeyUnreadable(pc.id) -> ENTER_READ_KEY
        pc.writeCode == null -> NO_WRITE_CODE
        else -> null
    }

    private fun refresh(): Unit = synchronized(rows) {
        val stored = store.load()
        val statuses = checker.statuses.value
        val samePc = sync.samePc.value
        val list = stored.pcs.map { pc ->
            val first = samePc[pc.id]?.let { id -> stored.pcs.find { it.id == id } }
            val notes = listOfNotNull(noteOf(pc), first?.let { "Same PC as ${it.name}" })
            val status = statuses[pc.id]?.let(::statusText) ?: "checking..."
            PcRow(pc.id, pc.name, status, notes.joinToString(" · ").ifEmpty { null })
        }
        shown.update {
            it.copy(
                pcs = list,
                emptyText = if (list.isEmpty()) "No PCs yet" else null,
                message = if (stored.damaged) DAMAGED else it.message,
            )
        }
    }

    private fun change(edit: (Editor) -> Editor) {
        shown.update { state -> state.editor?.let { state.copy(editor = edit(it)) } ?: state }
    }

    private fun giveUp() {
        work?.cancel()
        work = null
    }

    private fun leave() {
        refresh()
        shown.update { it.copy(editor = null) }
    }
}
