package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val SMILE = "\uD83D\uDE00"

/** Regressions found in the review of #176: a full note, and a removal that ends after the list was left. */
class ReportFixTest {
    private fun section(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun ExamRig.noteAfter(old: String, new: String): String? {
        val id = explainedQuestion()
        act { report(id) }
        act { setReportNote(old) }
        act { setReportNote(new) }
        return state.reportDialog?.note
    }

    @Test
    fun `typing in the middle of a full note is refused`() = section {
        val full = "a".repeat(250) + "b".repeat(250)
        assertEquals(full, noteAfter(full, "a".repeat(250) + "x" + "b".repeat(250)))
    }

    @Test
    fun `a paste in the middle fills only the room left there`() = section {
        val start = "a".repeat(250)
        val end = "b".repeat(247)
        assertEquals(start + "xyz" + end, noteAfter(start + end, start + "xyz123" + end))
    }

    @Test
    fun `a paste in the middle never cuts an emoji`() = section {
        val start = "a".repeat(250)
        val end = "b".repeat(247)
        assertEquals(start + SMILE + end, noteAfter(start + end, start + SMILE + SMILE + end))
    }

    @Test
    fun `an emoji next to one of the same kind does not get in half`() = section {
        val old = "a".repeat(497) + SMILE
        assertEquals(old, noteAfter(old, "a".repeat(497) + "\uD83D\uDE01" + SMILE))
    }

    @Test
    fun `a removal that ends after Back changes the number on the first screen`() = section {
        val id = questionId("skill-1-1", 1)
        seedReports(listOf(report(id)))
        openTheReports()
        act {
            removeFromList(Fixture.EXAM, id)
            back()
        }
        assertEquals(0, home.reports)
        assertNull(state.notice)
    }

    @Test
    fun `a removal that fails after Back is told on the first screen until something is opened`() = section {
        val id = questionId("skill-1-1", 1)
        seedReports(listOf(report(id)))
        openTheReports()
        block(reportsFile())
        act {
            removeFromList(Fixture.EXAM, id)
            back()
        }
        assertEquals(1, home.reports)
        assertEquals("A report could not be removed.", state.notice)
        unblock(reportsFile())
        act { openReports() }
        act { back() }
        assertNull(state.notice)
    }
}
