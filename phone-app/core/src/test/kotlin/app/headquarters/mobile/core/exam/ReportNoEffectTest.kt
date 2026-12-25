package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Reporting changes neither round, clock, results, saved round nor history (#176, criterion 2). */
class ReportNoEffectTest {
    private fun section(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun ExamRig.files() = listOf(file, roundFile, historyFile).map { if (it.exists()) it.readText() else null }

    private fun ExamRig.reportEditAndRemove(id: String) {
        reportNow(id, "one")
        reportNow(id, "two")
        act { report(id) }
        act { removeReport() }
        reportNow(id, "three")
    }

    @Test
    fun `AC2 saving, changing and removing leave a Practice quiz and its files as they were`() = section {
        seed(questions = mapOf(questionId("skill-1-1", 1) to false))
        seedHistory(listOf(entry(1, mapOf("domain-1" to (1 to 1)))))
        val id = explainedQuestion()
        val files = files()
        val screen = question
        reportEditAndRemove(id)
        assertEquals(files, files())
        assertEquals(screen.copy(reported = true), question)
    }

    @Test
    fun `AC2 reporting a card changes no rating and not the result`() = section {
        val id = turnedCard()
        val files = files()
        val screen = card
        reportEditAndRemove(id)
        assertEquals(files, files())
        assertEquals(screen.copy(reported = true), card)
        val rated = play()
        assertEquals(rated.size, result.total)
        assertEquals(rated.size, stored().size)
    }

    @Test
    fun `AC2 reporting in Review changes no result, history or mock`() = section {
        beginMock()
        tickRight()
        finish()
        val result = quizResult
        act { review() }
        val files = files()
        reportEditAndRemove(review.questions.first().questionId)
        assertEquals(files, files())
        act { back() }
        assertEquals(result, quizResult)
    }

    @Test
    fun `AC2 the clock keeps running while the note is open and the typed note stays`() = section {
        val id = explainedQuestion(minutes = 10)
        act { report(id) }
        act { setReportNote("typing") }
        pass(90_000)
        assertEquals("8:30", question.timeLeft)
        assertEquals("typing", state.reportDialog?.note)
        act { saveReport() }
        assertEquals("8:30", question.timeLeft)
    }

    @Test
    fun `AC2 closed while the note is open, the saved round is as it was and nothing is reported`() = section {
        val id = explainedQuestion(minutes = 10)
        val files = files()
        act { report(id) }
        act { setReportNote("lost") }
        relaunch()
        assertEquals(files, files())
        assertNull(state.reportDialog)
        assertEquals(0, home.reports)
        assertFalse(reportsFile().exists())
        resume()
        assertEquals(id, question.questionId)
        assertFalse(question.reported)
    }

    /** A Practice quiz whose time runs out after the first question, with or without a note open. */
    private fun timeRunsOut(withReport: Boolean): List<Any?> {
        var seen = emptyList<Any?>()
        section {
            val id = explainedQuestion(minutes = 1)
            if (withReport) {
                act { report(id) }
                act { setReportNote("late") }
            }
            pass(61_000)
            val result = quizResult
            if (withReport) {
                assertEquals("late", state.reportDialog?.note)
                act { saveReport() }
                assertNull(state.reportDialog)
                assertEquals(result, quizResult)
                act { review() }
                assertTrue(review.questions.single { it.questionId == id }.reported)
                act { back() }
            }
            seen = listOf(result, quizResult) + files()
        }
        return seen
    }

    @Test
    fun `AC2 when the time runs out with the note open, the result is the same and the note can be saved`() {
        assertEquals(timeRunsOut(withReport = false), timeRunsOut(withReport = true))
    }

    @Test
    fun `AC2 Save after the deadline saves the report and ends the quiz`() = section {
        val id = explainedQuestion(minutes = 1)
        act { report(id) }
        act { setReportNote("late") }
        away(61_000)
        act { saveReport() }
        assertTrue(quizResult.timeRanOut)
        assertTrue(reportsFile().readText().contains("late"))
        assertEquals(1, stored174().size)
    }

    @Test
    fun `AC2 Report after the deadline shows the result and opens no note`() = section {
        val id = explainedQuestion(minutes = 1)
        away(61_000)
        act { report(id) }
        assertTrue(quizResult.timeRanOut)
        assertNull(state.reportDialog)
    }
}
