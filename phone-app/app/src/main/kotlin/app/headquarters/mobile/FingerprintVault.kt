package app.headquarters.mobile

import android.app.Activity
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import app.headquarters.mobile.core.FingerprintAvailability
import app.headquarters.mobile.core.OpenResult
import app.headquarters.mobile.core.PcId
import app.headquarters.mobile.core.PromptText
import app.headquarters.mobile.core.SealResult
import app.headquarters.mobile.core.Sealed
import app.headquarters.mobile.core.Secret
import app.headquarters.mobile.core.WriteCodeVault
import java.security.InvalidAlgorithmParameterException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * Write codes: one Android Keystore key per PC that the secure hardware opens for a single use after
 * a strong biometric, never after a PIN or pattern. Android makes the key unusable for good when
 * the enrolled fingerprints change.
 *
 * @param screen the activity that shows the prompt
 */
class FingerprintVault(private val context: Context, private val screen: () -> Activity?) : WriteCodeVault {
    /** How the prompt ended. */
    private sealed interface Unlock {
        class Done(val cipher: Cipher) : Unlock
        data object Cancelled : Unlock
        data object TooManyAttempts : Unlock
        data object NoneEnrolled : Unlock
        data object Unavailable : Unlock
    }

    override fun availability(): FingerprintAvailability {
        val manager = context.getSystemService(BiometricManager::class.java)
        return when (manager?.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)) {
            BiometricManager.BIOMETRIC_SUCCESS -> FingerprintAvailability.Ready
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> FingerprintAvailability.NoneEnrolled
            else -> FingerprintAvailability.Unavailable
        }
    }

    override suspend fun seal(pc: PcId, plain: ByteArray, prompt: PromptText): SealResult {
        val locked = try {
            withContext(Dispatchers.IO) { encryptCipher(pc) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return SealResult.Unavailable
        }
        return when (val unlock = unlock(locked, prompt)) {
            is Unlock.Done -> try {
                unlock.cipher.updateAAD(boundTo(pc))
                val encrypted = unlock.cipher.doFinal(plain)
                SealResult.Ok(Sealed(unlock.cipher.iv, encrypted))
            } catch (e: Exception) {
                SealResult.Unavailable
            }
            Unlock.Cancelled -> SealResult.Cancelled
            Unlock.TooManyAttempts -> SealResult.TooManyAttempts
            Unlock.NoneEnrolled -> SealResult.NoneEnrolled
            Unlock.Unavailable -> SealResult.Unavailable
        }
    }

    override suspend fun open(pc: PcId, s: Sealed, prompt: PromptText): OpenResult {
        val locked = try {
            withContext(Dispatchers.IO) { decryptCipher(pc, s) } ?: return OpenResult.MustReenter
        } catch (e: CancellationException) {
            throw e
        } catch (e: KeyPermanentlyInvalidatedException) {
            return OpenResult.MustReenter
        } catch (e: InvalidAlgorithmParameterException) {
            return OpenResult.MustReenter
        } catch (e: Exception) {
            // Unknown Keystore errors may pass: the stored code is kept.
            return OpenResult.Unavailable
        }
        return when (val unlock = unlock(locked, prompt)) {
            is Unlock.Done -> try {
                unlock.cipher.updateAAD(boundTo(pc))
                OpenResult.Ok(Secret(unlock.cipher.doFinal(s.ct)))
            } catch (e: Exception) {
                OpenResult.MustReenter
            }
            Unlock.Cancelled -> OpenResult.Cancelled
            Unlock.TooManyAttempts -> OpenResult.TooManyAttempts
            Unlock.NoneEnrolled -> OpenResult.NoneEnrolled
            Unlock.Unavailable -> OpenResult.Unavailable
        }
    }

    override fun delete(pc: PcId) {
        try {
            keyStore().deleteEntry(alias(pc))
        } catch (e: Exception) {
            // The Keystore refuses: the stored ciphertext is gone anyway, so nothing can use the key.
        }
    }

    /** A key that Android has made unusable is replaced by a new one. */
    private fun encryptCipher(pc: PcId): Cipher {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        val existing = keyStore().getKey(alias(pc), null) as SecretKey?
        if (existing != null) {
            try {
                cipher.init(Cipher.ENCRYPT_MODE, existing)
                return cipher
            } catch (e: KeyPermanentlyInvalidatedException) {
                keyStore().deleteEntry(alias(pc))
            }
        }
        cipher.init(Cipher.ENCRYPT_MODE, createKey(pc))
        return cipher
    }

    /** Null when the key is gone. */
    private fun decryptCipher(pc: PcId, s: Sealed): Cipher? {
        val key = keyStore().getKey(alias(pc), null) as SecretKey? ?: return null
        return Cipher.getInstance(TRANSFORMATION).apply {
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, s.iv))
        }
    }

    private fun createKey(pc: PcId): SecretKey = newKey(alias(pc)) {
        setUserAuthenticationRequired(true)
        // 0 seconds: one authentication for each single use.
        setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        setInvalidatedByBiometricEnrollment(true)
    }

    /**
     * Shows the prompt with the locked cipher. Giving up the calling work closes the prompt. A
     * single failed touch is not an end: the prompt stays open and reports nothing here.
     */
    private suspend fun unlock(locked: Cipher, prompt: PromptText): Unlock = withContext<Unlock>(Dispatchers.Main.immediate) {
        val activity = screen() ?: return@withContext Unlock.Cancelled
        suspendCancellableCoroutine<Unlock> { continuation ->
            fun finish(unlock: Unlock) {
                if (continuation.isActive) continuation.resume(unlock)
            }
            val signal = CancellationSignal()
            continuation.invokeOnCancellation { signal.cancel() }
            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    val cipher = result.cryptoObject?.cipher
                    finish(if (cipher != null) Unlock.Done(cipher) else Unlock.Unavailable)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    finish(ofError(errorCode))
                }
            }
            try {
                val executor = activity.mainExecutor
                BiometricPrompt.Builder(activity)
                    .setTitle(prompt.title)
                    .setSubtitle(prompt.subtitle)
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .setNegativeButton("Cancel", executor) { _, _ -> finish(Unlock.Cancelled) }
                    .build()
                    .authenticate(BiometricPrompt.CryptoObject(locked), signal, executor, callback)
            } catch (e: Exception) {
                finish(Unlock.Unavailable)
            }
        }
    }

    private fun ofError(code: Int): Unlock = when (code) {
        BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED,
        BiometricPrompt.BIOMETRIC_ERROR_CANCELED,
        BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT,
        -> Unlock.Cancelled
        BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT,
        BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT,
        -> Unlock.TooManyAttempts
        BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS -> Unlock.NoneEnrolled
        else -> Unlock.Unavailable
    }

    private fun alias(pc: PcId) = "write-code-${pc.value}"

    /** The PC and the kind of secret are part of the check, so entries cannot be swapped. */
    private fun boundTo(pc: PcId) = "write-code:${pc.value}".encodeToByteArray()
}
