package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/**
 * The ordinary questions of #171 as they ship in the app: what a machine can check. Facts, wording and
 * originality are checked by a second agent. The format, a reason per option and the source links are
 * checked by the tests of #167. The mock pools of #172 are not looked at here.
 *
 * The app shuffles the options, so their place in the file tells nothing. Their length does.
 */
class OrdinaryQuestionCountsTest {
    private val perSkill = mapOf(
        "prompt-construction" to 4,
        "task-decomposition-and-sequencing" to 3,
        "prompt-diagnosis-and-iteration" to 3,
        "output-evaluation-and-fitness" to 4,
        "hallucination-detection-and-verification" to 4,
        "review-depth-and-escalation" to 3,
        "output-adaptation-and-format" to 3,
        "capability-selection" to 4,
        "model-and-effort-selection" to 4,
        "context-and-memory-management" to 3,
        "end-to-end-deliverable-workflows" to 3,
        "delegation-and-workflow-redesign" to 4,
        "repeatable-workflow-design" to 3,
        "capability-communication" to 3,
        "project-configuration" to 2,
        "connector-and-knowledge-management" to 3,
        "persistent-instruction-design" to 3,
        "configuration-lifecycle-and-degradation" to 2,
        "use-case-appropriateness" to 4,
        "data-protection-in-practice" to 4,
        "policy-ethics-and-diligence" to 4,
    )

    @Before
    fun shippedContentOnly() {
        assumeTrue("the content of -PexamContent is invented", System.getProperty("examContent") == null)
    }

    private fun exam() = ExamContent().load().single { it.id == "claude-associate-foundations" }

    private fun ordinary() = exam().questionBank.filter { it.pool == Pool.Ordinary }

    /** The ordinary questions with [select] right options. A rule about none of them would prove nothing. */
    private fun selecting(select: Int): List<Question> {
        val questions = ordinary().filter { it.select == select }
        assertTrue("no ordinary question with select $select", questions.isNotEmpty())
        return questions
    }

    private fun Question.right() = options.filter { it.correct }.map { it.text.length }

    private fun Question.wrong() = options.filterNot { it.correct }.map { it.text.length }

    private fun assertAtMost40Percent(what: String, questions: List<Question>, telling: (Question) -> Boolean) {
        val found = questions.filter(telling).map { it.id }
        assertTrue(
            "$what in ${found.size} of ${questions.size} questions, at most 40 % may: $found",
            found.size * 100 <= questions.size * 40,
        )
    }

    @Test
    fun `AC1 there are exactly 70 ordinary questions`() {
        assertEquals(70, ordinary().size)
    }

    @Test
    fun `AC1 every one of the 21 skills has its number of ordinary questions`() {
        val count = ordinary().groupingBy { it.skill.id }.eachCount()
        val skills = exam().domains.flatMap { it.skills }.map { it.id }
        assertEquals(perSkill, skills.associateWith { count[it] ?: 0 })
    }

    @Test
    fun `AC1 the six domains have 10, 14, 11, 13, 10 and 12 ordinary questions`() {
        val questions = ordinary()
        assertEquals(
            listOf(10, 14, 11, 13, 10, 12),
            exam().domains.map { domain -> questions.count { it.skill.domain.id == domain.id } },
        )
    }

    @Test
    fun `AC1 ordinary questions have the numbers q001 to q099`() {
        // q101 and up are the numbers of the mock questions.
        val numbered = Regex(".*-q0[0-9]{2}")
        val questions = ordinary()
        assertTrue("no ordinary question", questions.isNotEmpty())
        assertEquals(emptyList<String>(), questions.map { it.id }.filterNot { numbered.matches(it) })
    }

    @Test
    fun `AC2 at least 10 ordinary questions are select two`() {
        val two = ordinary().count { it.select == 2 }
        assertTrue("only $two are select two", two >= 10)
    }

    @Test
    fun `AC3 no two ordinary questions have the same scenario`() {
        // Case, spaces and punctuation do not make a scenario a different one.
        val questions = ordinary()
        assertTrue("no ordinary question", questions.isNotEmpty())
        val same = questions
            .groupBy { question -> question.scenario.lowercase().filter { it.isLetterOrDigit() } }
            .values
            .filter { it.size > 1 }
        assertEquals(emptyList<List<String>>(), same.map { group -> group.map { it.id } })
    }

    @Test
    fun `AC5 with one answer, the right option is the longest in at most 40 percent`() {
        assertAtMost40Percent("the right option is the longest", selecting(1)) {
            it.right().single() > it.wrong().max()
        }
    }

    @Test
    fun `AC5 with one answer, the right option is the shortest in at most 40 percent`() {
        assertAtMost40Percent("the right option is the shortest", selecting(1)) {
            it.right().single() < it.wrong().min()
        }
    }

    @Test
    fun `AC5 with two answers, the right options are the two longest in at most 40 percent`() {
        assertAtMost40Percent("the right options are the two longest", selecting(2)) {
            it.right().min() > it.wrong().max()
        }
    }

    @Test
    fun `AC5 no right option is much longer than the longest wrong one`() {
        // "Much": more than 15 characters and more than a fifth of the longest wrong option.
        val questions = ordinary()
        assertTrue("no ordinary question", questions.isNotEmpty())
        val tooLong = questions
            .map { Triple(it.id, it.right().max(), it.wrong().max()) }
            .filter { (_, right, wrong) -> right - wrong > maxOf(15, wrong / 5) }
        assertEquals(emptyList<Triple<String, Int, Int>>(), tooLong)
    }
}
