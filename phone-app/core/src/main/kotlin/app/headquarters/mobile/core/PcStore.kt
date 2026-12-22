package app.headquarters.mobile.core

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * @param readKeyRejected the relay answered 401: not sent again automatically
 * @param lockedUntil the relay answered 429: no automatic request before this time (milliseconds since
 *   1970, 0 when not locked). Stored, so that a restart of the app keeps it.
 */
data class Pc(
    val id: PcId,
    val name: String,
    val address: String,
    val readKey: Sealed,
    val writeCode: Sealed?,
    val writeCodeLost: Boolean = false,
    val readKeyRejected: Boolean = false,
    val lockedUntil: Long = 0,
)

/** [damaged] is true when the file could not be read and was renamed to "<name>.bad". */
class StoredPcs(val pcs: List<Pc>, val damaged: Boolean)

/** The stored list in one JSON file, replaced atomically on every change. */
class PcStore(private val file: File) {
    /** Stays true for this instance, so that whoever asks later still learns about it. */
    private var damaged = false

    /** The damaged file could not be renamed: it must not be overwritten. */
    private var blocked = false

    fun load(): StoredPcs = synchronized(LOCK) {
        val pcs = read()
        StoredPcs(pcs, damaged)
    }

    /** Adds the PC, or replaces the stored one with the same id. */
    fun save(pc: Pc): Unit = synchronized(LOCK) {
        val pcs = read()
        write(if (pcs.any { it.id == pc.id }) pcs.map { if (it.id == pc.id) pc else it } else pcs + pc)
    }

    fun remove(id: PcId): Unit = synchronized(LOCK) {
        write(read().filterNot { it.id == id })
    }

    /** Changes one stored PC in one step. Nothing happens when it is gone. */
    internal fun update(id: PcId, change: (Pc) -> Pc): Unit = synchronized(LOCK) {
        val pcs = read()
        val old = pcs.find { it.id == id }
        if (old != null) {
            val new = change(old)
            if (new != old) write(pcs.map { if (it.id == id) new else it })
        }
    }

    private fun read(): List<Pc> {
        if (!file.exists()) return emptyList()
        return runCatching { decode(file.readText()) }.getOrElse {
            damaged = true
            blocked = runCatching {
                Files.move(file.toPath(), File(file.path + ".bad").toPath(), REPLACE_EXISTING)
            }.isFailure
            emptyList()
        }
    }

    private fun write(pcs: List<Pc>) {
        if (blocked && file.exists()) throw IOException("the damaged list is still in place")
        file.parentFile?.mkdirs()
        val temporary = File(file.path + ".tmp")
        FileOutputStream(temporary).use { out ->
            out.write(encode(pcs).encodeToByteArray())
            out.fd.sync()
        }
        Files.move(temporary.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        blocked = false
    }

    private fun encode(pcs: List<Pc>): String = JSON.encodeToString(
        StoredFile(
            VERSION,
            pcs.map {
                StoredPc(
                    it.id.value,
                    it.name,
                    it.address,
                    stored(it.readKey),
                    it.writeCode?.let(::stored),
                    it.writeCodeLost,
                    it.readKeyRejected,
                    it.lockedUntil,
                )
            },
        ),
    )

    private fun decode(text: String): List<Pc> {
        val stored = JSON.decodeFromString<StoredFile>(text)
        require(stored.version == VERSION)
        return stored.pcs.map {
            Pc(
                PcId(it.id),
                it.name,
                it.address,
                sealed(it.readKey),
                it.writeCode?.let(::sealed),
                it.writeCodeLost,
                it.readKeyRejected,
                it.lockedUntil,
            )
        }
    }

    private fun stored(s: Sealed) =
        StoredSecret(Base64.getEncoder().encodeToString(s.iv), Base64.getEncoder().encodeToString(s.ct))

    private fun sealed(s: StoredSecret) = Sealed(Base64.getDecoder().decode(s.iv), Base64.getDecoder().decode(s.ct))

    private companion object {
        const val VERSION = 1

        /** Shared by all instances: a read never meets a half-done change. */
        val LOCK = Any()
        val JSON = Json { encodeDefaults = true }
    }
}

@Serializable
private class StoredFile(val version: Int, val pcs: List<StoredPc>)

@Serializable
private class StoredPc(
    val id: String,
    val name: String,
    val address: String,
    val readKey: StoredSecret,
    val writeCode: StoredSecret?,
    val writeCodeLost: Boolean = false,
    val readKeyRejected: Boolean = false,
    val lockedUntil: Long = 0,
)

@Serializable
private class StoredSecret(val iv: String, val ct: String)
