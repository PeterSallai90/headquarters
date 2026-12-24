package app.headquarters.mobile.core.exam

import java.io.File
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

    private val files = JsonFile()

    fun load(examId: String): StoredResults = synchronized(JsonFile.LOCK) {
        val results = read(examId)
        StoredResults(results.cards, results.questions, results.mocksTaken, examId in damaged)
    }

    /** Throws when the rating cannot be written. */
    fun rate(examId: String, cardId: String, rating: Rating, at: Long): Unit = synchronized(JsonFile.LOCK) {
        val results = read(examId)
        write(examId, results.copy(cards = results.cards + (cardId to CardResult(rating, at))))
    }

    /** Throws when the result cannot be written. */
    fun answer(examId: String, questionId: String, right: Boolean, at: Long) =
        answerAll(examId, mapOf(questionId to right), at)

    /**
     * Several results in one write. [right] is keyed by question id. With [mock] that mock exam counts
     * as taken from the same write. With [keepNewer] only what has no result as new as [at] is written.
     * Throws when nothing can be written.
     */
    fun answerAll(
        examId: String,
        right: Map<String, Boolean>,
        at: Long,
        mock: Int? = null,
        keepNewer: Boolean = false,
    ): Unit = synchronized(JsonFile.LOCK) {
        val results = read(examId)
        fun wanted(stored: Long?) = !keepNewer || stored == null || stored < at
        val added = right.filterKeys { wanted(results.questions[it]?.at) }
            .mapValues { QuestionResult(if (it.value) "right" else "wrong", at) }
        val taken = mock?.toString()?.takeIf { wanted(results.mocksTaken[it]) }?.let { mapOf(it to at) }.orEmpty()
        if (keepNewer && added.isEmpty() && taken.isEmpty()) return
        write(examId, results.copy(questions = results.questions + added, mocksTaken = results.mocksTaken + taken))
    }

    private fun file(examId: String): File {
        require(PLAIN_ID.matches(examId)) { "exam id" }
        return File(folder, "$examId.json")
    }

    private fun read(examId: String): ResultFile {
        val file = file(examId)
        return runCatching {
            val text = files.read(file) ?: return ResultFile(VERSION)
            JSON.decodeFromString<ResultFile>(text).also { require(it.version == VERSION) }
        }.getOrElse {
            damaged += examId
            files.setAside(file)
            ResultFile(VERSION)
        }
    }

    private fun write(examId: String, results: ResultFile) = files.write(file(examId), JSON.encodeToString(results))

    private companion object {
        const val VERSION = 1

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
