package app.headquarters.mobile.core.exam

import java.io.InputStream
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The content files. Paths are below the content folder, such as "exams/exams.json". */
fun interface ContentFiles {
    /** Null when there is no such file. */
    fun open(path: String): InputStream?
}

/** The content that ships with the code, as resources. */
private val packagedFiles = ContentFiles { ExamContent::class.java.getResourceAsStream("/$it") }

/** An id becomes part of a file name. */
internal val PLAIN_ID = Regex("[a-z0-9-]{1,64}")

/**
 * Reads the exams. A key that is unknown or missing fails. There is no index of the item files: their
 * names follow from the skills and pools of exam.json, and a missing file means "no items yet".
 */
class ExamContent(private val files: ContentFiles = packagedFiles) {
    /** Throws when anything is unreadable or [problemsOf] finds something. */
    fun load(): List<Exam> {
        val ids = read<ExamList>("exams/exams.json").exams
        require(ids.distinct() == ids) { "an exam is listed twice" }
        return ids.map(::exam)
    }

    private fun exam(id: String): Exam {
        require(PLAIN_ID.matches(id)) { "exam id $id" }
        val folder = "exams/$id"
        val file = read<ExamFile>("$folder/exam.json")
        require(file.id == id) { "$folder: the id is ${file.id}" }
        val domains = file.domains.map { d -> Domain(d.id, d.name, d.weight, d.skills.map { it.id to it.name }) }
        val skills = domains.flatMap { it.skills }
        skills.forEach { require(PLAIN_ID.matches(it.id)) { "skill id ${it.id}" } }
        val pools = listOf("ordinary" to Pool.Ordinary) + (1..file.mocks).map { "mock-$it" to Pool.Mock(it) }
        val exam = Exam(
            id,
            file.name,
            file.questions,
            file.minutes,
            file.mocks,
            domains,
            cards = skills.flatMap { cards(folder, it) },
            questionBank = pools.flatMap { (name, pool) -> skills.flatMap { questions(folder, it, name, pool) } },
        )
        val problems = problemsOf(exam)
        require(problems.isEmpty()) { "$folder: ${problems.take(20).joinToString("; ")}" }
        return exam
    }

    private fun cards(folder: String, skill: Skill): List<Card> {
        val path = "$folder/cards/${skill.id}.json"
        val file = readIfThere<CardFile>(path) ?: return emptyList()
        require(file.skill == skill.id) { "$path: skill ${file.skill}" }
        return file.cards.map { Card(it.id, skill, it.front, it.back, link(it.source, it.id)) }
    }

    private fun questions(folder: String, skill: Skill, poolName: String, pool: Pool): List<Question> {
        val path = "$folder/questions/$poolName/${skill.id}.json"
        val file = readIfThere<QuestionFile>(path) ?: return emptyList()
        require(file.skill == skill.id && file.pool == poolName) { "$path: skill ${file.skill}, pool ${file.pool}" }
        return file.questions.map { q ->
            val options = q.options.map { Option(it.text, it.correct, it.reason) }
            Question(q.id, skill, pool, q.scenario, q.select, options, link(q.source, q.id))
        }
    }

    private fun link(text: String, item: String) =
        requireNotNull(SourceLink.of(text)) { "$item: the source is no official https link" }

    private inline fun <reified T> read(path: String): T = requireNotNull(readIfThere<T>(path)) { "missing $path" }

    private inline fun <reified T> readIfThere(path: String): T? =
        files.open(path)?.use { Json.decodeFromString<T>(it.readBytes().decodeToString()) }
}

@Serializable
private class ExamList(val exams: List<String>)

@Serializable
private class ExamFile(
    val id: String,
    val name: String,
    val questions: Int,
    val minutes: Int,
    val mocks: Int,
    val domains: List<DomainEntry>,
)

@Serializable
private class DomainEntry(val id: String, val name: String, val weight: Int, val skills: List<SkillEntry>)

@Serializable
private class SkillEntry(val id: String, val name: String)

@Serializable
private class CardFile(val skill: String, val cards: List<CardEntry>)

@Serializable
private class CardEntry(val id: String, val front: String, val back: String, val source: String)

@Serializable
private class QuestionFile(val skill: String, val pool: String, val questions: List<QuestionEntry>)

@Serializable
private class QuestionEntry(
    val id: String,
    val scenario: String,
    val select: Int,
    val options: List<OptionEntry>,
    val source: String,
)

@Serializable
private class OptionEntry(val text: String, val correct: Boolean, val reason: String)
