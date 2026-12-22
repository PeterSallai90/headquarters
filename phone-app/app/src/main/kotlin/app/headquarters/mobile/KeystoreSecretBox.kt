package app.headquarters.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import app.headquarters.mobile.core.PcId
import app.headquarters.mobile.core.Sealed
import app.headquarters.mobile.core.Secret
import app.headquarters.mobile.core.SecretBox
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal const val KEYSTORE = "AndroidKeyStore"
internal const val TRANSFORMATION = "AES/GCM/NoPadding"
internal const val TAG_BITS = 128

internal fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

/** AES-256-GCM, usable for both directions; [more] adds the rules of the key. */
internal fun newKey(alias: String, more: KeyGenParameterSpec.Builder.() -> Unit = {}): SecretKey {
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .apply(more)
        .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
        init(spec)
        generateKey()
    }
}

/**
 * A cipher ready to encrypt with the key under [alias]. A key that does not exist yet is made by
 * [create], and so is a new one in place of a key that Android can no longer load or use, so that
 * saving never fails for good. A key is only given up when it was invalidated or failed twice.
 */
internal fun encryptCipherFor(alias: String, create: () -> SecretKey): Cipher {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    for (attempt in 1..2) {
        try {
            val existing = keyStore().getKey(alias, null) as SecretKey? ?: break
            cipher.init(Cipher.ENCRYPT_MODE, existing)
            return cipher
        } catch (e: KeyPermanentlyInvalidatedException) {
            break
        } catch (e: UserNotAuthenticatedException) {
            // Says nothing about the key itself: it is kept.
            throw e
        } catch (e: UnrecoverableKeyException) {
            // Tried once more, then replaced.
        } catch (e: InvalidKeyException) {
            // Tried once more, then replaced.
        }
    }
    cipher.init(Cipher.ENCRYPT_MODE, create())
    return cipher
}

/**
 * One Android Keystore key without a fingerprint, so that reading works without one. The defaults
 * are those of the read keys; the message cache has a key of its own.
 *
 * @param kind what is stored, part of the check of each entry
 */
class KeystoreSecretBox(
    private val alias: String = "read-keys",
    private val kind: String = "read-key",
) : SecretBox {
    /**
     * One save at a time, so that only one key is ever made. When the key has to be replaced, the read
     * keys stored for other PCs can no longer be read: they show "Enter the read key again".
     */
    @Synchronized
    override fun seal(pc: PcId, plain: ByteArray): Sealed {
        val cipher = encryptCipherFor(alias) { newKey(alias) }
        cipher.updateAAD(boundTo(pc))
        val encrypted = cipher.doFinal(plain)
        return Sealed(cipher.iv, encrypted)
    }

    override fun open(pc: PcId, s: Sealed): Secret? = try {
        key()?.let { key ->
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, s.iv))
            cipher.updateAAD(boundTo(pc))
            Secret(cipher.doFinal(s.ct))
        }
    } catch (e: Exception) {
        // The Keystore throws many kinds of exceptions; all of them mean "cannot be read".
        null
    }

    private fun key(): SecretKey? = keyStore().getKey(alias, null) as SecretKey?

    /** The PC and the kind of secret are part of the check, so entries cannot be swapped. */
    private fun boundTo(pc: PcId) = "$kind:${pc.value}".encodeToByteArray()
}
