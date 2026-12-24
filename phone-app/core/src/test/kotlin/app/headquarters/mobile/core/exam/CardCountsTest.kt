package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/**
 * The card set of #168 as it ships in the app: what a machine can check. Wording and facts are
 * checked by a second agent. The content format and the sources are checked by the tests of #167.
 */
class CardCountsTest {
    @Before
    fun shippedContentOnly() {
        assumeTrue("the content of -PexamContent is invented", System.getProperty("examContent") == null)
    }

    private fun exam() = ExamContent().load().single { it.id == "claude-associate-foundations" }

    private val quoted = Regex("\"[^\"]*\"|“[^”]*”")

    @Test
    fun `AC1 there are exactly 105 cards`() {
        assertEquals(105, exam().cards.size)
    }

    @Test
    fun `AC1 every one of the 21 skills has exactly 5 cards`() {
        val exam = exam()
        val skills = exam.domains.flatMap { it.skills }
        assertEquals(21, skills.size)
        val count = exam.cards.groupingBy { it.skill.id }.eachCount()
        assertEquals(skills.associate { it.id to 5 }, skills.associate { it.id to (count[it.id] ?: 0) })
    }

    @Test
    fun `AC1 the six domains have 15, 20, 15, 20, 20 and 15 cards`() {
        val exam = exam()
        assertEquals(
            listOf(15, 20, 15, 20, 20, 15),
            exam.domains.map { domain -> exam.cards.count { it.skill.domain.id == domain.id } },
        )
    }

    @Test
    fun `AC6 no example card of #167 is left`() {
        val examples = Regex(".*-c9[0-9]{2}")
        assertEquals(emptyList<String>(), exam().cards.map { it.id }.filter { examples.matches(it) })
    }

    @Test
    fun `AC3 a back has at most about 80 words`() {
        // "About 80": up to 90 passes.
        val tooLong = exam().cards
            .map { card -> card.id to card.back.split(Regex("\\s+")).count { it.isNotEmpty() } }
            .filter { (_, words) -> words > 90 }
        assertEquals(emptyList<Pair<String, Int>>(), tooLong)
    }

    @Test
    fun `AC3 a front is one question`() {
        // A question mark inside quoted text belongs to the quote, not to the card.
        val wrong = exam().cards.filterNot { card ->
            val own = card.front.replace(quoted, "\"\"")
            own.endsWith("?") && own.count { it == '?' } == 1
        }
        assertEquals(emptyList<String>(), wrong.map { "${it.id}: ${it.front}" })
    }

    @Test
    fun `AC3 no two cards have the same front`() {
        // Case, spaces and punctuation do not make a front a different one.
        val same = exam().cards
            .groupBy { card -> card.front.lowercase().filter { it.isLetterOrDigit() } }
            .values
            .filter { it.size > 1 }
        assertEquals(emptyList<List<String>>(), same.map { group -> group.map { it.id } })
    }
}
