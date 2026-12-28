package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** How many times the card set of #168 (5 per skill) the app ships: 1 for #168, 2 after #192. */
private const val CARD_SETS = 2

/**
 * The cards of #168 and #192 as they ship in the app: what a machine can check. Wording, facts and topics are
 * checked by a second agent. The content format, unique ids and fronts, and the sources are checked by the
 * tests of #167.
 */
class CardCountsTest {
    @Before
    fun shippedContentOnly() {
        assumeTrue("the content of -PexamContent is invented", System.getProperty("examContent") == null)
    }

    private fun exam() = ExamContent().load().single { it.id == "claude-associate-foundations" }

    /** The rules for the text of a card hold for every exam (#178); the counts are of the Associate exam. */
    private fun exams() = ExamContent().load()

    private val quoted = Regex("\"[^\"]*\"|“[^”]*”")

    /** The numbers of the cards of #168 that still ship: 104, after #205 replaced one. The gaps are replaced cards, whose ids are not reused. */
    private val firstSet: Map<String, List<Int>> = run {
        val plain = listOf(1, 2, 3, 4, 5)
        mapOf(
            "prompt-construction" to plain,
            "task-decomposition-and-sequencing" to listOf(1, 2, 3, 4, 6),
            "prompt-diagnosis-and-iteration" to listOf(1, 2, 5, 6, 7),
            "output-evaluation-and-fitness" to listOf(1, 2, 4, 5, 6),
            "hallucination-detection-and-verification" to plain,
            "review-depth-and-escalation" to listOf(1, 2, 3, 5, 6),
            "output-adaptation-and-format" to plain,
            "capability-selection" to plain,
            "model-and-effort-selection" to plain,
            "context-and-memory-management" to plain,
            "end-to-end-deliverable-workflows" to plain,
            "delegation-and-workflow-redesign" to listOf(2, 3, 4, 5, 6),
            "repeatable-workflow-design" to plain,
            "capability-communication" to plain,
            "project-configuration" to plain,
            "connector-and-knowledge-management" to plain,
            "persistent-instruction-design" to plain,
            "configuration-lifecycle-and-degradation" to listOf(2, 3, 4, 6),
            "use-case-appropriateness" to listOf(1, 2, 3, 5, 6),
            "data-protection-in-practice" to plain,
            "policy-ethics-and-diligence" to listOf(1, 3, 4, 5, 6),
        )
    }

    private val firstSetIds =
        firstSet.flatMap { (skill, numbers) -> numbers.map { "$skill-c%03d".format(it) } }.toSet()

    @Test
    fun `AC1 there are 105 cards for every set`() {
        assertEquals(105 * CARD_SETS, exam().cards.size)
    }

    @Test
    fun `AC1 every one of the 21 skills has 5 cards for every set`() {
        val exam = exam()
        val skills = exam.domains.flatMap { it.skills }
        assertEquals(21, skills.size)
        val count = exam.cards.groupingBy { it.skill.id }.eachCount()
        assertEquals(skills.associate { it.id to 5 * CARD_SETS }, skills.associate { it.id to (count[it.id] ?: 0) })
    }

    @Test
    fun `AC1 the six domains have 15, 20, 15, 20, 20 and 15 cards for every set`() {
        val exam = exam()
        assertEquals(
            listOf(15, 20, 15, 20, 20, 15).map { it * CARD_SETS },
            exam.domains.map { domain -> exam.cards.count { it.skill.domain.id == domain.id } },
        )
    }

    @Test
    fun `AC5 the 104 cards of the first set that were not replaced are still there`() {
        assertEquals(104, firstSetIds.size)
        assertEquals(emptySet<String>(), firstSetIds - exam().cards.map { it.id }.toSet())
    }

    @Test
    fun `AC8 the card replaced by the recheck is gone and its replacement has a never used id`() {
        // c014 was the highest number the skill had in any commit before #205.
        val ids = exam().cards.map { it.id }.toSet()
        assertEquals(
            listOf(false, true),
            listOf(5, 15).map { "configuration-lifecycle-and-degradation-c%03d".format(it) in ids },
        )
    }

    @Test
    fun `AC6 a new card is numbered after every number its skill has used`() {
        // Uses the highest number of the first set, which is also the highest the skill ever had.
        val early = exam().cards
            .filterNot { it.id in firstSetIds }
            .filter { it.id.substringAfterLast("-c").toInt() <= firstSet.getValue(it.skill.id).max() }
        assertEquals(emptyList<String>(), early.map { it.id })
    }

    @Test
    fun `AC6 no example card of #167 is left`() {
        val examples = Regex(".*-c9[0-9]{2}")
        assertEquals(emptyList<String>(), exams().flatMap { it.cards }.map { it.id }.filter { examples.matches(it) })
    }

    @Test
    fun `AC3 a back has at most about 80 words`() {
        // "About 80": up to 90 passes.
        val tooLong = exams().flatMap { it.cards }
            .map { card -> card.id to card.back.split(Regex("\\s+")).count { it.isNotEmpty() } }
            .filter { (_, words) -> words > 90 }
        assertEquals(emptyList<Pair<String, Int>>(), tooLong)
    }

    @Test
    fun `AC3 a front is one question`() {
        // A question mark inside quoted text belongs to the quote, not to the card.
        val wrong = exams().flatMap { it.cards }.filterNot { card ->
            val own = card.front.replace(quoted, "\"\"")
            own.endsWith("?") && own.count { it == '?' } == 1
        }
        assertEquals(emptyList<String>(), wrong.map { "${it.id}: ${it.front}" })
    }

    @Test
    fun `AC3 no two cards have the same front`() {
        // Case, spaces and punctuation do not make a front a different one.
        // Within one exam.
        val same = exams().flatMap { exam ->
            exam.cards
                .groupBy { card -> card.front.lowercase().filter { it.isLetterOrDigit() } }
                .values
                .filter { it.size > 1 }
        }
        assertEquals(emptyList<List<String>>(), same.map { group -> group.map { it.id } })
    }
}
