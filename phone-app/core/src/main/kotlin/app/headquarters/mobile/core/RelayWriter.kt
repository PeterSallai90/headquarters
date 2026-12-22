package app.headquarters.mobile.core

/** Everything that changes something on a PC. */
sealed interface WriteRequest {
    /** A delete of an id that no message can have: it only tells whether the write code is right. */
    data object CheckWriteCode : WriteRequest
}

sealed interface WriteResult {
    data object Accepted : WriteResult
    data object CodeRejected : WriteResult

    /** The relay could not be asked, or answered something else. */
    data class Failed(val status: RelayStatus) : WriteResult

    // Nothing was sent in the cases below.
    data object Cancelled : WriteResult
    data object TooManyAttempts : WriteResult
    data object NoneEnrolled : WriteResult
    data object Unavailable : WriteResult
    data object MustReenter : WriteResult
    data object NoWriteCode : WriteResult
    data object SameAsReadKey : WriteResult
}

/**
 * The only write path. It asks for the fingerprint on every call and keeps nothing.
 *
 * What it records for the PC: a 401 sets [Pc.readKeyRejected]; a 429 sets [Pc.lockedUntil];
 * [WriteResult.MustReenter] deletes the vault key and the stored code and sets [Pc.writeCodeLost].
 */
class RelayWriter internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val vault: WriteCodeVault,
    private val http: RelayHttp,
    private val now: () -> Long = System::currentTimeMillis,
) {
    constructor(store: PcStore, box: SecretBox, vault: WriteCodeVault) : this(store, box, vault, RelayHttp())

    suspend fun send(pc: PcId, request: WriteRequest): WriteResult = TODO()
}
