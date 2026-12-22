package app.headquarters.mobile.core

enum class Field { Name, Address, ReadKey, WriteCode }

/** What was typed or pasted. When editing, an empty key keeps the stored one. */
class PcDraft(val name: String, val address: String, val readKey: String, val writeCode: String)

/** Trimmed and accepted input. A null key was left empty. */
class CheckedPc(val name: String, val address: String, val readKey: String?, val writeCode: String?)

sealed interface InputResult {
    class Valid(val pc: CheckedPc) : InputResult
    class Invalid(val errors: Map<Field, String>) : InputResult
}

object PcInput {
    /**
     * @param otherNames names of all other stored PCs
     * @param editing true when the PC is already stored, so the read key may be left empty
     * @param storedReadKey to compare a new write code with, when the read key is left empty
     */
    fun check(
        draft: PcDraft,
        otherNames: Collection<String>,
        editing: Boolean,
        storedReadKey: Secret? = null,
    ): InputResult = TODO()
}
