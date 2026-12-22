package app.headquarters.mobile.core

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What the file of one PC holds. [messages] are oldest first. */
internal class CachedMessages(
    val machineId: String?,
    val cursor: String?,
    val updatedAt: Long,
    val messages: List<Message>,
)

@Serializable
private class CacheHeader(val machineId: String?, val cursor: String?, val updatedAt: Long, val count: Int)

private val MAGIC = "HQM1".encodeToByteArray()
private const val KEY_BYTES = 32
private const val NONCE_BYTES = 12
private const val TAG_BITS = 128

/** An id of another shape gets no file, so no stored value can leave the folder. */
private val FILE_ID = Regex("[A-Za-z0-9-]{1,64}")

/**
 * The encrypted files `messages/<PC id>.bin` under [folder] (ADR 0017). Each file has a data key of
 * its own, which [box] seals; every record is bound to its number and to the PC.
 */
class MessageCache(private val folder: File, private val box: SecretBox) {
    private val directory = File(folder, "messages")

    /** Null when there is no readable file; an unreadable one is deleted. */
    internal fun load(pc: PcId): CachedMessages? {
        val file = fileOf(pc)?.takeIf { it.isFile } ?: return null
        return try {
            read(file, pc)
        } catch (e: Exception) {
            // Whatever is wrong with it: the messages are loaded again.
            file.delete()
            null
        }
    }

    internal fun save(pc: PcId, data: CachedMessages) {
        val file = fileOf(pc) ?: return
        directory.mkdirs()
        val temporary = File(file.path + ".tmp")
        val dataKey = ByteArray(KEY_BYTES).also(SecureRandom()::nextBytes)
        val sealed: Sealed
        val key: SecretKeySpec
        try {
            sealed = box.seal(pc, dataKey)
            key = SecretKeySpec(dataKey, "AES")
        } finally {
            dataKey.fill(0)
        }
        FileOutputStream(temporary).use { stream ->
            val out = DataOutputStream(BufferedOutputStream(stream))
            out.write(MAGIC)
            out.writeByte(sealed.iv.size)
            out.write(sealed.iv)
            out.writeShort(sealed.ct.size)
            out.write(sealed.ct)
            val header = CacheHeader(data.machineId, data.cursor, data.updatedAt, data.messages.size)
            out.writeRecord(key, pc, 0, Json.encodeToString(header))
            data.messages.forEachIndexed { at, message ->
                out.writeRecord(key, pc, at + 1, Json.encodeToString(message))
            }
            out.flush()
            stream.fd.sync()
        }
        Files.move(temporary.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
    }

    fun delete(pc: PcId) {
        val file = fileOf(pc) ?: return
        file.delete()
        File(file.path + ".tmp").delete()
    }

    /** Deletes files of PCs that are not in [stored], and temporary files. */
    fun cleanUp(stored: Set<PcId>) {
        val wanted = stored.mapNotNull { fileOf(it)?.name }.toSet()
        directory.listFiles()?.filterNot { it.name in wanted }?.forEach { it.delete() }
    }

    private fun fileOf(pc: PcId): File? =
        if (FILE_ID.matches(pc.value)) File(directory, "${pc.value}.bin") else null

    /** Throws for anything that is not a whole, unchanged file of this PC. */
    private fun read(file: File, pc: PcId): CachedMessages = FileInputStream(file).use { stream ->
        val input = DataInputStream(BufferedInputStream(stream))
        // What is left of the file: no length in it takes more memory than that.
        var left = file.length()

        fun bytes(length: Int): ByteArray {
            require(length >= 0 && length <= left)
            left -= length
            return ByteArray(length).also(input::readFully)
        }

        fun number(length: Int): Int = bytes(length).fold(0) { all, byte -> (all shl 8) or (byte.toInt() and 0xFF) }

        require(bytes(MAGIC.size).contentEquals(MAGIC))
        val iv = bytes(number(1))
        val sealedKey = bytes(number(2))
        val dataKey = checkNotNull(box.open(pc, Sealed(iv, sealedKey)))
        val key = try {
            require(dataKey.bytes.size == KEY_BYTES)
            SecretKeySpec(dataKey.bytes, "AES")
        } finally {
            dataKey.bytes.fill(0)
        }

        fun record(at: Int): String =
            cipher(Cipher.DECRYPT_MODE, key, pc, at).doFinal(bytes(number(4))).decodeToString()

        val header = Json.decodeFromString<CacheHeader>(record(0))
        require(header.count >= 0)
        val messages = ArrayList<Message>()
        for (at in 1..header.count) messages.add(Json.decodeFromString<Message>(record(at)))
        require(left == 0L)
        CachedMessages(header.machineId, header.cursor, header.updatedAt, messages)
    }

    private fun DataOutputStream.writeRecord(key: SecretKeySpec, pc: PcId, at: Int, text: String) {
        val sealed = cipher(Cipher.ENCRYPT_MODE, key, pc, at).doFinal(text.encodeToByteArray())
        writeInt(sealed.size)
        write(sealed)
    }

    /** The nonce is the number of the record; a data key is never used for a second file. */
    private fun cipher(mode: Int, key: SecretKeySpec, pc: PcId, record: Int): Cipher {
        val nonce = ByteArray(NONCE_BYTES)
        for (i in 0 until 4) nonce[NONCE_BYTES - 1 - i] = (record shr (8 * i)).toByte()
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, key, GCMParameterSpec(TAG_BITS, nonce))
            updateAAD("message-cache:${pc.value}".encodeToByteArray())
        }
    }
}
