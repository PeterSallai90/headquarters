package app.headquarters.mobile.core

/** The words of the screens for what a write did and why one is not possible. */
internal const val TOO_LONG = "Too long"
internal const val NO_WRITE_CODE = "No write code"
internal const val ENTER_WRITE_CODE = "Enter the write code again"
internal const val CANCELLED = "Cancelled. Nothing was sent."
internal const val UNSURE = "Not sure it arrived. Check the thread before you send again."
internal const val NOTHING_SENT = "That did not work. Nothing was sent."
internal const val GONE = "This message no longer exists on the PC"
internal const val DELETED = "This message was deleted"
internal const val NO_ANSWER_TAKEN = "This message takes no answer."
internal const val SENT = "Sent."
internal const val STORED = "Stored. Nobody is listening now."
internal const val ASKING = "Waiting for your fingerprint..."
internal const val SENDING = "Sending..."

internal val ACCOUNT_LABELS = mapOf("C" to "C (company)", "P" to "P (personal)", "L" to "L (local model)")

/** Why nothing can be written to this PC. Before its first answer it can be tried. */
internal fun deviceProblem(pc: PcMessages?): String? {
    if (pc == null) return null
    val status = pc.status
    return if (status != null && status != RelayStatus.Connected) statusText(status) else codeProblem(pc)
}

/** Why the write code of this PC cannot be used. */
internal fun codeProblem(pc: PcMessages): String? = when (pc.writeCode) {
    CodeState.None -> NO_WRITE_CODE
    CodeState.Lost -> ENTER_WRITE_CODE
    CodeState.Has -> null
}

private const val TEXT_LIMIT_BYTES = 102_400
private const val BODY_LIMIT_BYTES = 131_072
private const val SESSION_LIMIT = 200

/** A result in the words of "Check write code"; the other writes add to some of them. */
internal fun textOf(result: WriteResult): String = when (result) {
    WriteResult.Accepted -> "Write code accepted"
    WriteResult.CodeRejected -> "Write code rejected"
    is WriteResult.Failed -> statusText(result.status)
    WriteResult.Cancelled, WriteResult.Withdrawn -> CANCELLED
    WriteResult.TooManyAttempts -> "Too many tries. Nothing was sent. Wait a moment and try again."
    WriteResult.NoneEnrolled -> "Nothing was sent. Set up a fingerprint in the phone's settings first."
    WriteResult.Unavailable -> "Nothing was sent. The fingerprint sensor cannot be used now. Try again. " +
        "If this keeps happening, enter the write code again and save."
    WriteResult.MustReenter -> ENTER_WRITE_CODE
    WriteResult.NoWriteCode -> NO_WRITE_CODE
    WriteResult.SameAsReadKey -> "Nothing was sent. The write code is the same as the read key. Enter it again."
    is WriteResult.Created -> SENT
    is WriteResult.NotOpen -> NO_ANSWER_TAKEN
    WriteResult.Gone -> GONE
    WriteResult.Busy -> "PC is busy. Nothing was sent. Try again."
    WriteResult.Refused -> "The PC did not accept this text."
    WriteResult.Unsure -> UNSURE
    is WriteResult.StartRefused -> refusalText(result.why)
    WriteResult.StopFailed -> STOP_FAILED
}

/** Why [text] cannot be sent as [request], or null. */
internal fun textProblem(request: WriteRequest, text: String): String? = when {
    text.isBlank() -> "Type a text first."
    hasHalfPair(text) -> "This text has a character that cannot be sent."
    // A text of more characters than that has more bytes, too.
    text.length > TEXT_LIMIT_BYTES || text.encodeToByteArray().size > TEXT_LIMIT_BYTES ||
        bodyOf(request).encodeToByteArray().size > BODY_LIMIT_BYTES -> TOO_LONG
    else -> null
}

/** What the relay accepts as a session name. */
internal fun usableSession(name: String): Boolean =
    name.length <= SESSION_LIMIT && name.none { it < ' ' || it == '\u007f' } && !hasHalfPair(name)

/** Half a surrogate pair cannot be written as UTF-8: it would arrive as "?". */
private fun hasHalfPair(text: String): Boolean {
    var at = 0
    while (at < text.length) {
        val c = text[at]
        if (c.isLowSurrogate()) return true
        if (c.isHighSurrogate()) {
            if (text.getOrNull(at + 1)?.isLowSurrogate() != true) return true
            at++
        }
        at++
    }
    return false
}
