package app.headquarters.mobile.core

@JvmInline
value class PcId(val value: String)

/** An encrypted secret as it is stored. */
class Sealed(val iv: ByteArray, val ct: ByteArray)

/** Encryption without a fingerprint, for read keys. Implemented by :app. */
interface SecretBox {
    fun seal(pc: PcId, plain: ByteArray): Sealed

    /** Null when it cannot be decrypted. */
    fun open(pc: PcId, s: Sealed): Secret?
}

enum class FingerprintAvailability { Ready, NoneEnrolled, Unavailable }

/** What the fingerprint prompt shows. */
class PromptText(val title: String, val subtitle: String)

sealed interface SealResult {
    class Ok(val sealed: Sealed) : SealResult
    data object Cancelled : SealResult
    data object TooManyAttempts : SealResult
    data object NoneEnrolled : SealResult
    data object Unavailable : SealResult
}

sealed interface OpenResult {
    class Ok(val secret: Secret) : OpenResult
    data object Cancelled : OpenResult
    data object TooManyAttempts : OpenResult
    data object NoneEnrolled : OpenResult
    data object Unavailable : OpenResult
    data object MustReenter : OpenResult
}

/** Write codes. Every call that seals or opens shows the fingerprint prompt. Implemented by :app. */
interface WriteCodeVault {
    fun availability(): FingerprintAvailability
    suspend fun seal(pc: PcId, plain: ByteArray, prompt: PromptText): SealResult
    suspend fun open(pc: PcId, s: Sealed, prompt: PromptText): OpenResult
    fun delete(pc: PcId)
}
