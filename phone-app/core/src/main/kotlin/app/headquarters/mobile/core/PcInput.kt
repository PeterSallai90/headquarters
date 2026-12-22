package app.headquarters.mobile.core

import java.net.URI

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
    private const val NAME_LIMIT = 40
    private const val ADDRESS_LIMIT = 255

    /** 16 to 256 printable characters without a space: what the relay accepts. */
    private val KEY = Regex("[\\x21-\\x7e]{16,256}")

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
    ): InputResult {
        val errors = mutableMapOf<Field, String>()
        val name = draft.name.trim()
        val address = address(draft.address.trim())
        val readKey = draft.readKey.trim()
        val writeCode = draft.writeCode.trim()

        when {
            name.isEmpty() -> errors[Field.Name] = "Enter a name."
            name.length > NAME_LIMIT -> errors[Field.Name] = "Use at most $NAME_LIMIT characters for the name."
            otherNames.any { it.equals(name, ignoreCase = true) } ->
                errors[Field.Name] = "Another PC already has this name. Choose a different name."
        }
        if (address == null) {
            errors[Field.Address] = "Enter the address of the PC. It starts with https:// and ends after the PC's name."
        }
        when {
            readKey.isEmpty() -> if (!editing) errors[Field.ReadKey] = "Enter the read key."
            !KEY.matches(readKey) -> errors[Field.ReadKey] = "The read key has 16 to 256 characters and no spaces."
        }
        if (writeCode.isNotEmpty()) {
            val sameAsStored = readKey.isEmpty() &&
                storedReadKey?.bytes?.contentEquals(writeCode.encodeToByteArray()) == true
            when {
                !KEY.matches(writeCode) -> errors[Field.WriteCode] = "The write code has 16 to 256 characters and no spaces."
                writeCode == readKey || sameAsStored ->
                    errors[Field.WriteCode] = "The write code must be different from the read key."
            }
        }

        if (errors.isNotEmpty() || address == null) return InputResult.Invalid(errors)
        return InputResult.Valid(
            CheckedPc(name, address, readKey.ifEmpty { null }, writeCode.ifEmpty { null }),
        )
    }

    /** "https://host" or "https://host:port", or null. A single slash at the end is dropped. */
    private fun address(text: String): String? {
        if (text.length > ADDRESS_LIMIT) return null
        val uri = runCatching { URI(text) }.getOrNull() ?: return null
        val plain = "https".equals(uri.scheme, ignoreCase = true) &&
            uri.host != null &&
            uri.rawUserInfo == null &&
            (uri.port == -1 || uri.port in 1..65535) &&
            (uri.rawPath == "" || uri.rawPath == "/") &&
            uri.rawQuery == null &&
            uri.rawFragment == null
        if (!plain) return null
        return "https://" + uri.host + if (uri.port == -1) "" else ":${uri.port}"
    }
}
