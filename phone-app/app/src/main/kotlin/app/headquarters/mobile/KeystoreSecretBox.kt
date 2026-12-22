package app.headquarters.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import app.headquarters.mobile.core.PcId
import app.headquarters.mobile.core.Sealed
import app.headquarters.mobile.core.Secret
import app.headquarters.mobile.core.SecretBox
import java.security.KeyStore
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

/** Read keys: one Android Keystore key without a fingerprint, so that reading works without one. */
class KeystoreSecretBox : SecretBox {
    private val alias = "read-keys"

    override fun seal(pc: PcId, plain: ByteArray): Sealed {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key() ?: createKey())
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

    /** Only one key is ever made, also when two PCs are saved at once. */
    @Synchronized
    private fun createKey(): SecretKey = key() ?: newKey(alias)

    /** The PC and the kind of secret are part of the check, so entries cannot be swapped. */
    private fun boundTo(pc: PcId) = "read-key:${pc.value}".encodeToByteArray()
}
