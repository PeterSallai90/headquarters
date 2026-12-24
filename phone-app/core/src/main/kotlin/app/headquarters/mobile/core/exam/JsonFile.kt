package app.headquarters.mobile.core.exam

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING

/**
 * The safe file handling of the stores: a write goes to "<file>.tmp" and then replaces the file in one
 * step, an unreadable file is set aside as "<file>.bad". One instance per store; the lock is shared by
 * all, so a read never meets a half-done change.
 */
internal class JsonFile {
    /** Files that could not be set aside: they must not be overwritten. */
    private val blocked = mutableSetOf<String>()

    /** Null when there is no file. Throws when it cannot be read. */
    fun read(file: File): String? = if (file.exists()) file.readText() else null

    fun setAside(file: File) {
        val kept = runCatching {
            Files.move(file.toPath(), File(file.path + ".bad").toPath(), REPLACE_EXISTING)
        }.isSuccess
        if (!kept) blocked += file.path
    }

    /** Throws when the file cannot be written. */
    fun write(file: File, text: String) {
        if (file.path in blocked && file.exists()) throw IOException("the damaged file is still in place")
        file.parentFile?.mkdirs()
        val temporary = File(file.path + ".tmp")
        FileOutputStream(temporary).use { out ->
            out.write(text.encodeToByteArray())
            out.fd.sync()
        }
        Files.move(temporary.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        blocked -= file.path
    }

    /** Throws when the file is there and cannot be deleted. */
    fun delete(file: File) {
        Files.deleteIfExists(file.toPath())
    }

    companion object {
        val LOCK = Any()
    }
}
