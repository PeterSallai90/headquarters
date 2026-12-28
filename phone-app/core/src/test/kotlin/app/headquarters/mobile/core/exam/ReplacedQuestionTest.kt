package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * An update of the app replaces a question by one with a new id (#204, criterion 11). The saved round is
 * in `SavedRoundContentTest`, results of unknown ids also in `RepeatMistakesTest`.
 */
class ReplacedQuestionTest {
    private val old = questionId("skill-1-1", 102)
    private val new = questionId("skill-1-1", 199)

    /** Mock 1 sat with every question wrong, then the update. */
    private fun replaced(before: ExamRig.() -> Unit = {}, body: ExamRig.() -> Unit) = examTest(mockFixture()) {
        beginMock(1)
        finish()
        before()
        content.editQuestion(old) { it.with("id", str(new)) }
        relaunch()
        assertNull(state.notice)
        body()
    }

    @Test
    fun `AC11 the stored result of a gone id is kept but Repeat my mistakes does not offer it`() = replaced {
        assertEquals(69 to 0, missCounts())
        act { repeatQuiz() }
        start()
        val repeated = playQuiz()
        assertEquals(mockIds(1) - old, repeated.toSet())
        assertTrue(old in storedQuestions().keys)
    }

    @Test
    fun `AC11 a taken mock stays taken`() = replaced {
        assertEquals(setOf("1"), mocksTaken().keys)
        setUpMock()
        assertEquals(listOf(2 to false), mockSetup.offers.map { it.number to it.seenBefore })
    }

    @Test
    fun `AC11 History is unchanged`() {
        var file = ""
        var shown: ExamScreen? = null
        replaced(before = {
            file = historyFile.readText()
            openTheHistory()
            shown = history
        }) {
            assertEquals(file, historyFile.readText())
            openTheHistory()
            assertEquals(shown, history)
        }
    }

    @Test
    fun `AC11 an earlier report of the gone id stays listed and can be removed`() =
        replaced(before = { seedReports(listOf(report(old, note = "before the update"))) }) {
            openTheReports()
            assertEquals(old, reports.rows.single().id)
            act { removeFromList(Fixture.EXAM, old) }
            assertTrue(reports.rows.isEmpty())
            relaunch()
            assertEquals(0, home.reports)
        }
}
