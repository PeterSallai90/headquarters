package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/**
 * How many times the per-skill table of #171 the ordinary pool holds: 1 for #171, 2 after #177, 3 after #190,
 * 4 after #191: the full set of 280 ordinary questions of #177.
 */
internal const val ORDINARY_SETS = 4

/**
 * The ordinary questions of #171, #177, #190 and #191 as they ship in the app: what a machine can check. Facts, wording and
 * originality are checked by a second agent. The format, a reason per option and the source links are
 * checked by the tests of #167. The mock pools of #172 are not looked at here.
 *
 * The count tests are of the Associate exam; those of the Architect exam are in `ArchitectContentTest`. The
 * rules for the text of a question hold for both exams and for any later one that has ordinary questions
 * (#178, #195).
 *
 * The app shuffles the options, so their place in the file tells nothing. Their length does.
 */
class OrdinaryQuestionCountsTest {
    /** One set: the "Ordinary" column of #171. */
    private val perSet = mapOf(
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

    /** As in `MockQuestionCountsTest`. */
    private val giveaways = listOf(
        "never", "always", "blindly", "simply", "automatically", "regardless", "entirely", "completely",
    )

    /** Written for #171, before the word rule; #177 does not rewrite existing questions. */
    private val beforeTheWordRule = setOf("connector-and-knowledge-management-q004" to "always")

    @Before
    fun shippedContentOnly() {
        assumeTrue("the content of -PexamContent is invented", System.getProperty("examContent") == null)
    }

    private fun exam() = ExamContent().load().single { it.id == "claude-associate-foundations" }

    private fun ordinary() = exam().questionBank.filter { it.pool == Pool.Ordinary }

    /** The ordinary questions of each exam that has some; both shipped exams must be among them. */
    private fun pools(): Map<String, List<Question>> {
        val pools = ExamContent().load()
            .associate { exam -> exam.id to exam.questionBank.filter { it.pool == Pool.Ordinary } }
            .filterValues { it.isNotEmpty() }
        for (exam in listOf("claude-associate-foundations", "claude-architect-foundations")) {
            assertTrue("$exam: no ordinary question", exam in pools)
        }
        return pools
    }

    private fun everyOrdinary() = pools().values.flatten()

    private fun Question.right() = options.filter { it.correct }.map { it.text.length }

    private fun Question.wrong() = options.filterNot { it.correct }.map { it.text.length }

    /** For each exam on its own. A rule about no question would prove nothing. */
    private fun assertAtMost40Percent(what: String, select: Int, telling: (Question) -> Boolean) {
        for ((exam, pool) in pools()) {
            val questions = pool.filter { it.select == select }
            assertTrue("$exam: no ordinary question with select $select", questions.isNotEmpty())
            val found = questions.filter(telling).map { it.id }
            assertTrue(
                "$exam: $what in ${found.size} of ${questions.size} questions, at most 40 % may: $found",
                found.size * 100 <= questions.size * 40,
            )
        }
    }

    @Test
    fun `AC1 the ordinary pool holds 70 questions for every set`() {
        assertEquals(70 * ORDINARY_SETS, ordinary().size)
    }

    @Test
    fun `AC1 every one of the 21 skills has its number of ordinary questions for every set`() {
        val count = ordinary().groupingBy { it.skill.id }.eachCount()
        val skills = exam().domains.flatMap { it.skills }.map { it.id }
        assertEquals(perSet.mapValues { it.value * ORDINARY_SETS }, skills.associateWith { count[it] ?: 0 })
    }

    @Test
    fun `AC1 the six domains have 10, 14, 11, 13, 10 and 12 ordinary questions for every set`() {
        val questions = ordinary()
        assertEquals(
            listOf(10, 14, 11, 13, 10, 12).map { it * ORDINARY_SETS },
            exam().domains.map { domain -> questions.count { it.skill.domain.id == domain.id } },
        )
    }

    @Test
    fun `AC1 ordinary questions have the numbers q001 to q099`() {
        // q101 and up are the numbers of the mock questions.
        val numbered = Regex(".*-q0[0-9]{2}")
        val questions = everyOrdinary()
        assertEquals(emptyList<String>(), questions.map { it.id }.filterNot { numbered.matches(it) })
    }

    @Test
    fun `AC4 at least 10 ordinary questions for every set are select two`() {
        // The first three sets hold 32, two more than asked; the next 70 bring at least 10 of their own.
        val two = ordinary().count { it.select == 2 }
        assertTrue("only $two are select two", two >= 10 * ORDINARY_SETS + 2)
    }

    @Test
    fun `AC4 every ordinary scenario has 35 to 110 words`() {
        val questions = everyOrdinary()
        val outside = questions
            .map { it.id to it.scenario.trim().split(Regex("\\s+")).size }
            .filterNot { (_, words) -> words in 35..110 }
        assertEquals(emptyList<Pair<String, Int>>(), outside)
    }

    @Test
    fun `AC4 no giveaway word stands only in the wrong options of an ordinary question`() {
        val questions = everyOrdinary()
        val found = questions.flatMap { question ->
            giveaways.filter { word ->
                val whole = Regex("\\b$word\\b", RegexOption.IGNORE_CASE)
                val (right, wrong) = question.options.partition { it.correct }
                wrong.any { whole.containsMatchIn(it.text) } && right.none { whole.containsMatchIn(it.text) }
            }.map { question.id to it }
        }
        assertEquals(emptyList<Pair<String, String>>(), found - beforeTheWordRule)
    }

    @Test
    fun `AC3 no two ordinary questions have the same scenario`() {
        // Case, spaces and punctuation do not make a scenario a different one. Within one exam.
        val same = pools().values.flatMap { questions ->
            questions
                .groupBy { question -> question.scenario.lowercase().filter { it.isLetterOrDigit() } }
                .values
                .filter { it.size > 1 }
        }
        assertEquals(emptyList<List<String>>(), same.map { group -> group.map { it.id } })
    }

    @Test
    fun `AC5 with one answer, the right option is the longest in at most 40 percent`() {
        assertAtMost40Percent("the right option is the longest", 1) {
            it.right().single() > it.wrong().max()
        }
    }

    @Test
    fun `AC5 with one answer, the right option is the shortest in at most 40 percent`() {
        assertAtMost40Percent("the right option is the shortest", 1) {
            it.right().single() < it.wrong().min()
        }
    }

    @Test
    fun `AC5 with two answers, the right options are the two longest in at most 40 percent`() {
        assertAtMost40Percent("the right options are the two longest", 2) {
            it.right().min() > it.wrong().max()
        }
    }

    @Test
    fun `AC5 no right option is much longer than the longest wrong one`() {
        // "Much": more than 15 characters and more than a fifth of the longest wrong option.
        val tooLong = everyOrdinary()
            .map { Triple(it.id, it.right().max(), it.wrong().max()) }
            .filter { (_, right, wrong) -> right - wrong > maxOf(15, wrong / 5) }
        assertEquals(emptyList<Triple<String, Int, Int>>(), tooLong)
    }
}
