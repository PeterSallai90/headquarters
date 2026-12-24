package app.headquarters.mobile.core.exam

/** The hosts a source link may point to: official Anthropic and Claude sites. The one place of this list. */
val OFFICIAL_HOSTS: List<String> = listOf(
    "www.anthropic.com",
    "claude.com",
    "platform.claude.com",
    "support.claude.com",
    "code.claude.com",
    "academy.claude.com",
    "privacy.claude.com",
    "trust.anthropic.com",
)

/** A link to an official page over https. Only [of] makes one, so it can be handed to the browser. */
class SourceLink private constructor(val value: String) {
    /** By address: the same question read again is equal to the one shown before. */
    override fun equals(other: Any?) = other is SourceLink && other.value == value

    override fun hashCode() = value.hashCode()

    companion object {
        /** No user name, port, space or backslash ever matches. */
        private val SHAPE = Regex("""https://([a-z0-9.-]+)(/[A-Za-z0-9._~/%#?=&+-]*)?""")

        fun of(text: String): SourceLink? {
            val host = SHAPE.matchEntire(text)?.groupValues?.get(1)
            return if (host in OFFICIAL_HOSTS) SourceLink(text) else null
        }
    }
}

/**
 * @param questionCount and [minutes] of the real exam, [mocks] the number of mock exams
 * @param questionBank the practice questions
 */
class Exam(
    val id: String,
    val name: String,
    val questionCount: Int,
    val minutes: Int,
    val mocks: Int,
    val domains: List<Domain>,
    val cards: List<Card>,
    val questionBank: List<Question>,
)

/** @param skillNames the skills as pairs of id and name */
class Domain(val id: String, val name: String, val weight: Int, skillNames: List<Pair<String, String>>) {
    val skills: List<Skill> = skillNames.map { (id, name) -> Skill(id, name, this) }
}

class Skill(val id: String, val name: String, val domain: Domain)

interface ExamItem {
    val id: String
    val skill: Skill
}

class Card(
    override val id: String,
    override val skill: Skill,
    val front: String,
    val back: String,
    val source: SourceLink,
) : ExamItem

class Question(
    override val id: String,
    override val skill: Skill,
    val pool: Pool,
    val scenario: String,
    val select: Int,
    val options: List<Option>,
    val source: SourceLink,
) : ExamItem

class Option(val text: String, val correct: Boolean, val reason: String)

sealed interface Pool {
    data object Ordinary : Pool
    data class Mock(val number: Int) : Pool
}
