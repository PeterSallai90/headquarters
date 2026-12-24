package app.headquarters.mobile.core.exam

import java.io.File
import kotlinx.serialization.json.Json

/** At most one saved round per exam, "<exam id>.round.json" in [folder]. An exam id has no dot. */
class RoundStore(private val folder: File) {
    private val files = JsonFile()

    /** Null when nothing is saved. Throws when the file cannot be read or has another version. */
    internal fun load(examId: String): SavedRound? = synchronized(JsonFile.LOCK) {
        files.read(file(examId))?.let { text ->
            JSON.decodeFromString<SavedRound>(text).also { require(it.version == ROUND_VERSION) }
        }
    }

    /** Throws when the round cannot be written. */
    internal fun save(examId: String, saved: SavedRound): Unit = synchronized(JsonFile.LOCK) {
        files.write(file(examId), JSON.encodeToString(saved))
    }

    internal fun setAside(examId: String): Unit = synchronized(JsonFile.LOCK) { files.setAside(file(examId)) }

    /** Throws when the file cannot be deleted. */
    internal fun delete(examId: String): Unit = synchronized(JsonFile.LOCK) { files.delete(file(examId)) }

    private fun file(examId: String): File {
        require(PLAIN_ID.matches(examId)) { "exam id" }
        return File(folder, "$examId.round.json")
    }

    private companion object {
        val JSON = Json {
            encodeDefaults = true
            ignoreUnknownKeys = true
        }
    }
}
