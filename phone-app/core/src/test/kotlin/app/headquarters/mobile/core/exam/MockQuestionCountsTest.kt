package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The 140 mock questions and the ordinary pool, whose size is set in `OrdinaryQuestionCountsTest`. */
private const val TOTAL = 140 + 70 * ORDINARY_SETS

/**
 * The questions of the two mock exams (#172, #196) as they ship in the app: what a machine can check. Facts,
 * originality and reworded repeats are checked by a second agent. The format, a reason per option and
 * the source links are checked by the tests of #167, the ordinary pool by `OrdinaryQuestionCountsTest`.
 *
 * Every rule holds for each mock on its own unless its name says otherwise. The count tests are of the
 * Associate exam; those of the Architect exam are in `ArchitectContentTest`. The rules for the text and the
 * number of a question hold for both exams and for any later one that has the mock (#178, #196).
 */
class MockQuestionCountsTest {
    private val mocks = listOf(1, 2)

    /** Both mocks together: the "Mock 1 + 2" column of #171. */
    private val bothPerSkill = mapOf(
        "prompt-construction" to 7,
        "task-decomposition-and-sequencing" to 7,
        "prompt-diagnosis-and-iteration" to 7,
        "output-evaluation-and-fitness" to 7,
        "hallucination-detection-and-verification" to 7,
        "review-depth-and-escalation" to 7,
        "output-adaptation-and-format" to 7,
        "capability-selection" to 7,
        "model-and-effort-selection" to 7,
        "context-and-memory-management" to 7,
        "end-to-end-deliverable-workflows" to 7,
        "delegation-and-workflow-redesign" to 6,
        "repeatable-workflow-design" to 6,
        "capability-communication" to 6,
        "project-configuration" to 6,
        "connector-and-knowledge-management" to 5,
        "persistent-instruction-design" to 5,
        "configuration-lifecycle-and-degradation" to 5,
        "use-case-appropriateness" to 8,
        "data-protection-in-practice" to 8,
        "policy-ethics-and-diligence" to 8,
    )

    /**
     * Words that mark an option as wrong without reading the scenario. A wrong option may use one only
     * if a right option of the same question uses it too. Words with much honest use (only, all, every,
     * any, no, without, just) are left to the second agent.
     */
    private val giveaways = listOf(
        "never", "always", "blindly", "simply", "automatically", "regardless", "entirely", "completely",
    )

    @Before
    fun shippedContentOnly() {
        assumeTrue("the content of -PexamContent is invented", System.getProperty("examContent") == null)
    }

    private fun exam() = ExamContent().load().single { it.id == "claude-associate-foundations" }

    /** The questions of one mock. A rule about none of them would prove nothing. */
    private fun mock(number: Int): List<Question> {
        val questions = exam().questionBank.filter { it.pool == Pool.Mock(number) }
        assertTrue("no question in mock $number", questions.isNotEmpty())
        return questions
    }

    /** Mock [number] of each exam that has it; both shipped exams must be among them. */
    private fun mockPools(number: Int): Map<String, List<Question>> {
        val pools = ExamContent().load()
            .associate { exam -> exam.id to exam.questionBank.filter { it.pool == Pool.Mock(number) } }
            .filterValues { it.isNotEmpty() }
        for (exam in listOf("claude-associate-foundations", "claude-architect-foundations")) {
            assertTrue("$exam: no question in mock $number", exam in pools)
        }
        return pools
    }

    private fun everyMockQuestion() = mocks.flatMap { mockPools(it).values.flatten() }

    private fun Question.right() = options.filter { it.correct }.map { it.text.length }

    private fun Question.wrong() = options.filterNot { it.correct }.map { it.text.length }

    private fun assertAtMost40Percent(what: String, select: Int, telling: (Question) -> Boolean) {
        for (number in mocks) {
            for ((exam, pool) in mockPools(number)) {
                val questions = pool.filter { it.select == select }
                assertTrue("$exam: no question with select $select in mock $number", questions.isNotEmpty())
                val found = questions.filter(telling).map { it.id }
                assertTrue(
                    "$exam mock $number: $what in ${found.size} of ${questions.size}, at most 40 % may: $found",
                    found.size * 100 <= questions.size * 40,
                )
            }
        }
    }

    private fun domainCounts(number: Int): List<Int> {
        val questions = exam().questionBank.filter { it.pool == Pool.Mock(number) }
        return exam().domains.map { domain -> questions.count { it.skill.domain.id == domain.id } }
    }

    @Test
    fun `AC1 each mock has exactly 70 questions`() {
        assertEquals(listOf(70, 70), mocks.map { number -> exam().questionBank.count { it.pool == Pool.Mock(number) } })
    }

    @Test
    fun `AC1 the six domains of mock 1 have 11, 14, 10, 13, 10 and 12 questions`() {
        assertEquals(listOf(11, 14, 10, 13, 10, 12), domainCounts(1))
    }

    @Test
    fun `AC1 the six domains of mock 2 have 10, 14, 11, 12, 11 and 12 questions`() {
        assertEquals(listOf(10, 14, 11, 12, 11, 12), domainCounts(2))
    }

    @Test
    fun `AC1 mock 1 questions have the numbers q101 to q199 and mock 2 q201 to q299`() {
        for (number in mocks) {
            val numbered = Regex(".*-q$number(0[1-9]|[1-9][0-9])")
            val ids = mockPools(number).values.flatten().map { it.id }
            assertEquals(emptyList<String>(), ids.filterNot { numbered.matches(it) })
        }
    }

    @Test
    fun `AC2 both mocks together have the Mock 1 + 2 number of every skill`() {
        val count = exam().questionBank.filter { it.pool != Pool.Ordinary }.groupingBy { it.skill.id }.eachCount()
        val skills = exam().domains.flatMap { it.skills }.map { it.id }
        assertEquals(bothPerSkill, skills.associateWith { count[it] ?: 0 })
    }

    @Test
    fun `AC2 every skill is split between the mocks as evenly as possible, at least 2 in each`() {
        // The domain counts allow a difference of at most one for every skill.
        val (first, second) = mocks.map { number -> mock(number).groupingBy { it.skill.id }.eachCount() }
        val uneven = exam().domains.flatMap { it.skills }.map { it.id }
            .map { Triple(it, first[it] ?: 0, second[it] ?: 0) }
            .filter { (_, one, two) -> one < 2 || two < 2 || one - two !in -1..1 }
        assertEquals(emptyList<Triple<String, Int, Int>>(), uneven)
    }

    @Test
    fun `AC3 each mock has at least 10 select two questions`() {
        val two = mocks.map { number -> exam().questionBank.count { it.pool == Pool.Mock(number) && it.select == 2 } }
        assertTrue("select two in mock 1 and 2: $two", two.all { it >= 10 })
    }

    @Test
    fun `AC4 with one answer, the right option is the longest in at most 40 percent of each mock`() {
        assertAtMost40Percent("the right option is the longest", 1) { it.right().single() > it.wrong().max() }
    }

    @Test
    fun `AC4 with one answer, the right option is the shortest in at most 40 percent of each mock`() {
        assertAtMost40Percent("the right option is the shortest", 1) { it.right().single() < it.wrong().min() }
    }

    @Test
    fun `AC4 with two answers, the right options are the two longest in at most 40 percent of each mock`() {
        assertAtMost40Percent("the right options are the two longest", 2) { it.right().min() > it.wrong().max() }
    }

    @Test
    fun `AC4 no right option of a mock question is much longer than the longest wrong one`() {
        // "Much": more than 15 characters and more than a fifth of the longest wrong option.
        val tooLong = everyMockQuestion()
            .map { Triple(it.id, it.right().max(), it.wrong().max()) }
            .filter { (_, right, wrong) -> right - wrong > maxOf(15, wrong / 5) }
        assertEquals(emptyList<Triple<String, Int, Int>>(), tooLong)
    }

    @Test
    fun `AC4 every mock scenario has 35 to 110 words`() {
        // "About 40 to 100", with a small margin.
        val outside = everyMockQuestion()
            .map { it.id to it.scenario.trim().split(Regex("\\s+")).size }
            .filterNot { (_, words) -> words in 35..110 }
        assertEquals(emptyList<Pair<String, Int>>(), outside)
    }

    @Test
    fun `AC4 no giveaway word stands only in the wrong options of a mock question`() {
        val found = everyMockQuestion().flatMap { question ->
            giveaways.filter { word ->
                val whole = Regex("\\b$word\\b", RegexOption.IGNORE_CASE)
                val (right, wrong) = question.options.partition { it.correct }
                wrong.any { whole.containsMatchIn(it.text) } && right.none { whole.containsMatchIn(it.text) }
            }.map { question.id to it }
        }
        assertEquals(emptyList<Pair<String, String>>(), found)
    }

    @Test
    fun `AC4 no scenario stands twice among all questions`() {
        // Case, spaces and punctuation do not make a scenario a different one.
        // Within one exam.
        val same = ExamContent().load().flatMap { exam ->
            exam.questionBank
                .groupBy { question -> question.scenario.lowercase().filter { it.isLetterOrDigit() } }
                .values
                .filter { it.size > 1 }
        }
        assertEquals(emptyList<List<String>>(), same.map { group -> group.map { it.id } })
        assertEquals(TOTAL, exam().questionBank.size)
    }

    @Test
    fun `AC5 the total is the 140 mock questions and 70 ordinary questions for every set`() {
        assertEquals(TOTAL, exam().questionBank.size)
    }
}
