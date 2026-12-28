package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * An update of the app replaces a card by one with a new id (#205, criterion 9). Replaced questions are in
 * `ReplacedQuestionTest`.
 */
class ReplacedCardTest {
    private val skill = "skill-1-1"
    private val old = cardId(skill, 1)
    private val kept = cardId(skill, 2)
    private val new = cardId(skill, 99)

    /** Two missed cards, then the update that replaces one of them. */
    private fun replaced(before: ExamRig.() -> Unit = {}, body: ExamRig.() -> Unit) = examTest {
        seed(cards = mapOf(old to "didnt-know", kept to "unsure"))
        before()
        content.cardFile(skill, listOf(99, 2, 3).map { card(skill, it) })
        relaunch()
        assertNull(state.notice)
        body()
    }

    @Test
    fun `AC9 the stored rating of a gone card id is ignored`() = replaced {
        assertEquals(0 to 1, missCounts())
        assertTrue(old in stored().keys)
    }

    @Test
    fun `AC9 Repeat my mistakes offers neither the gone card nor its replacement`() = replaced {
        repeatCardsSetup()
        start()
        assertEquals(listOf(kept), play())
    }

    @Test
    fun `AC9 an ordinary round shows the replacement and not the gone card`() = replaced {
        setUp()
        start()
        val seen = play()
        assertTrue(new in seen)
        assertTrue(old !in seen)
    }

    @Test
    fun `AC9 an earlier report of the gone card stays listed and can be removed`() =
        replaced(before = { seedReports(listOf(report(old, note = "before the update", kind = "card"))) }) {
            openTheReports()
            assertEquals(listOf("Card" to old), reports.rows.map { it.kind to it.id })
            act { removeFromList(Fixture.EXAM, old) }
            assertTrue(reports.rows.isEmpty())
            relaunch()
            assertEquals(0, home.reports)
        }
}
