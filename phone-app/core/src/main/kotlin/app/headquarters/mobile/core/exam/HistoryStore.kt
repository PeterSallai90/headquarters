package app.headquarters.mobile.core.exam

import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** How many questions of one domain were right in a round. */
@Serializable
internal data class RoundScore(val correct: Int, val total: Int)

/**
 * One ended quiz or mock exam (ADR 0019, section 7). [at] is its end and identifies it. [domains] has only
 * the domains with questions in the round, by id. There is no question or answer text in it.
 */
@Serializable
internal data class HistoryRound(
    val at: Long,
    val mode: QuizMode,
    val mock: Int?,
    val seenBefore: Boolean,
    val repeat: Boolean,
    val timeRanOut: Boolean,
    val domains: Map<String, RoundScore>,
)

/** [damaged] is true when the file could not be read and was renamed to "<name>.bad". */
internal class StoredHistory(val rounds: List<HistoryRound>, val damaged: Boolean)

/** All ended rounds, one file "<exam id>.history.json" per exam in [folder], written like the results. */
class HistoryStore(private val folder: File) {
    /** Exams whose file was unreadable; stays for this instance. */
    private val damaged = mutableSetOf<String>()

    private val files = JsonFile()

    internal fun load(examId: String): StoredHistory = synchronized(JsonFile.LOCK) {
        val rounds = read(examId).rounds
        StoredHistory(rounds, examId in damaged)
    }

    /** Adds the round unless one with its end time is there. Throws when it cannot be written. */
    internal fun add(examId: String, round: HistoryRound): Unit = synchronized(JsonFile.LOCK) {
        val history = read(examId)
        if (history.rounds.any { it.at == round.at }) return
        files.write(file(examId), JSON.encodeToString(history.copy(rounds = history.rounds + round)))
    }

    private fun file(examId: String): File {
        require(PLAIN_ID.matches(examId)) { "exam id" }
        return File(folder, "$examId.history.json")
    }

    private fun read(examId: String): HistoryFile {
        val file = file(examId)
        return runCatching {
            val text = files.read(file) ?: return HistoryFile(VERSION)
            JSON.decodeFromString<HistoryFile>(text).also { require(it.version == VERSION) }
        }.getOrElse {
            damaged += examId
            files.setAside(file)
            HistoryFile(VERSION)
        }
    }

    private companion object {
        const val VERSION = 1

        val JSON = Json {
            encodeDefaults = true
            ignoreUnknownKeys = true
        }
    }
}

@Serializable
private data class HistoryFile(val version: Int, val rounds: List<HistoryRound> = emptyList())
