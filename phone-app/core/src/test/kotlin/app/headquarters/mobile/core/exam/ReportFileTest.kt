package app.headquarters.mobile.core.exam

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The reports file: format, damaged, foreign, unwritable and large (#176, criteria 5 and 6). */
class ReportFileTest {
    private fun section(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private val one = questionId("skill-1-1", 1)

    @Test
    fun `AC5 the file has the documented format`() = section {
        val id = turnedCard()
        reportNow(id, "n")
        assertEquals("""{"version":1,"reports":[${report(id, NOW, "n", "card")}]}""", reportsFile().readText())
    }

    @Test
    fun `AC5 an unknown key is ignored`() = section {
        folder.mkdirs()
        reportsFile().writeText("""{"version":1,"later":true,"reports":[{"id":"$one","kind":"question","at":1,"note":"","x":2}]}""")
        openTheReports()
        assertNull(state.notice)
        assertEquals(one, reports.rows.single().id)
    }

    @Test
    fun `AC6 an unreadable, foreign or other-version file is set aside with a notice`() {
        val texts = listOf(
            "not json",
            "",
            """{"version":2,"reports":[]}""",
            """{"version":1,"reports":[{"id":1}]}""",
            """{"version":1,"cards":{},"questions":{},"mocksTaken":{}}""",
        )
        for (text in texts) {
            section {
                folder.mkdirs()
                reportsFile().writeText(text)
                act { open() }
                assertEquals(text, REPORTS_DAMAGED, state.notice)
                assertEquals(0, home.reports)
                assertEquals(text, File(reportsFile().path + ".bad").readText())
                reportNow(explainedQuestion())
                assertTrue(text, question.reported)
                leaveNow()
                openTheReports()
                assertEquals(REPORTS_DAMAGED, state.notice)
                assertEquals(1, reports.rows.size)
            }
        }
    }

    @Test
    fun `AC6 a report that cannot be saved says so and keeps the note`() = section {
        val id = explainedQuestion()
        block(reportsFile())
        reportNow(id, "typed")
        assertEquals(ReportDialog(id, "typed", saved = false, error = REPORT_NOT_SAVED), state.reportDialog)
        assertFalse(question.reported)
        assertFalse(reportsFile().exists())
        unblock(reportsFile())
        act { saveReport() }
        assertNull(state.reportDialog)
        assertTrue(question.reported)
    }

    @Test
    fun `AC6 a change or removal that cannot be saved keeps the old report`() = section {
        val id = turnedCard()
        reportNow(id, "old")
        val stored = reportsFile().readText()
        block(reportsFile())
        reportNow(id, "new")
        assertEquals(REPORT_NOT_SAVED, state.reportDialog?.error)
        act { removeReport() }
        assertEquals(REPORT_NOT_SAVED, state.reportDialog?.error)
        act { cancelReport() }
        assertTrue(card.reported)
        leaveNow()
        openTheReports()
        act { removeFromList(Fixture.EXAM, id) }
        assertEquals(REPORT_NOT_SAVED, state.notice)
        assertEquals("old", reports.rows.single().note)
        assertEquals(stored, reportsFile().readText())
    }

    @Test
    fun `AC6 500 reports open within 2 seconds`() = section {
        val note = "n".repeat(500)
        seedReports((1..500).map { report(questionId("skill-1-1", it), NOW + it, note) })
        val start = System.nanoTime()
        act { open() }
        act { openReports() }
        val text = model.reportText(VERSION)!!
        val millis = (System.nanoTime() - start) / 1_000_000
        assertTrue("$millis ms", millis < 2_000)
        assertEquals(500, reports.rows.size)
        assertEquals(questionId("skill-1-1", 500), reports.rows.first().id)
        assertEquals(500, text.lines().count { it.startsWith("  ") })
    }
}
