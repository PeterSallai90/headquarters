package app.headquarters.mobile.core.exam

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The last rating of a card; [at] is in milliseconds since 1970. */
@Serializable
data class CardResult(val rating: Rating, val at: Long)

/** The last result of a question: "right" or "wrong". */
@Serializable
data class QuestionResult(val result: String, val at: Long)

/** [damaged] is true when the file could not be read and was renamed to "<name>.bad". */
class StoredResults(
    val cards: Map<String, CardResult>,
    val questions: Map<String, QuestionResult>,
    val mocksTaken: Map<String, Long>,
    val damaged: Boolean,
)

/**
 * The last results, one JSON file per exam in [folder], replaced atomically on every change. Results
 * of ids that the content no longer has are kept.
 */
class ResultStore(private val folder: File) {
    /** Exams whose file was unreadable; stays for this instance. */
    private val damaged = mutableSetOf<String>()

    /** Exams whose damaged file could not be renamed: it must not be overwritten. */
    private val blocked = mutableSetOf<String>()

    fun load(examId: String): StoredResults = synchronized(LOCK) {
        val results = read(examId)
        StoredResults(results.cards, results.questions, results.mocksTaken, examId in damaged)
    }

    /** Throws when the rating cannot be written. */
    fun rate(examId: String, cardId: String, rating: Rating, at: Long): Unit = synchronized(LOCK) {
        val results = read(examId)
        write(examId, results.copy(cards = results.cards + (cardId to CardResult(rating, at))))
    }

    /** Throws when the result cannot be written. */
    fun answer(examId: String, questionId: String, right: Boolean, at: Long) =
        answerAll(examId, mapOf(questionId to right), at)

    /**
     * Several results in one write. [right] is keyed by question id. With [mock] that mock exam counts
     * as taken from the same write. Throws when nothing can be written.
     */
    fun answerAll(examId: String, right: Map<String, Boolean>, at: Long, mock: Int? = null): Unit = synchronized(LOCK) {
        val results = read(examId)
        val added = right.mapValues { QuestionResult(if (it.value) "right" else "wrong", at) }
        val taken = mock?.let { mapOf(it.toString() to at) }.orEmpty()
        write(examId, results.copy(questions = results.questions + added, mocksTaken = results.mocksTaken + taken))
    }

    private fun file(examId: String): File {
        require(PLAIN_ID.matches(examId)) { "exam id" }
        return File(folder, "$examId.json")
    }

    private fun read(examId: String): ResultFile {
        val file = file(examId)
        if (!file.exists()) return ResultFile(VERSION)
        return runCatching {
            JSON.decodeFromString<ResultFile>(file.readText()).also { require(it.version == VERSION) }
        }.getOrElse {
            damaged += examId
            val kept = runCatching {
                Files.move(file.toPath(), File(file.path + ".bad").toPath(), REPLACE_EXISTING)
            }.isSuccess
            if (!kept) blocked += examId
            ResultFile(VERSION)
        }
    }

    private fun write(examId: String, results: ResultFile) {
        val file = file(examId)
        if (examId in blocked && file.exists()) throw IOException("the damaged results are still in place")
        folder.mkdirs()
        val temporary = File(file.path + ".tmp")
        FileOutputStream(temporary).use { out ->
            out.write(JSON.encodeToString(results).encodeToByteArray())
            out.fd.sync()
        }
        Files.move(temporary.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        blocked -= examId
    }

    private companion object {
        const val VERSION = 1

        /** Shared by all instances: a read never meets a half-done change. */
        val LOCK = Any()
        val JSON = Json {
            encodeDefaults = true
            ignoreUnknownKeys = true
        }
    }
}

@Serializable
private data class ResultFile(
    val version: Int,
    val cards: Map<String, CardResult> = emptyMap(),
    val questions: Map<String, QuestionResult> = emptyMap(),
    val mocksTaken: Map<String, Long> = emptyMap(),
)
