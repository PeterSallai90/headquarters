package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where "Report" works and what the note does (#176, criteria 1 to 3). */
class ReportTest {
    private fun section(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun ExamRig.assertRefused(id: String) {
        val before = state
        act { report(id) }
        assertNull(state.reportDialog)
        assertEquals(before, state)
    }

    @Test
    fun `AC1 the back of a card can be reported, the front cannot`() = section {
        setUp()
        start()
        assertRefused(card.cardId)
        turn()
        act { report(card.cardId) }
        assertEquals(ReportDialog(card.cardId, "", saved = false), state.reportDialog)
    }

    @Test
    fun `AC1 an explained Practice question can be reported, an open one cannot`() = section {
        setUpQuiz()
        start()
        assertRefused(question.questionId)
        tickRight()
        check()
        act { report(question.questionId) }
        assertEquals(question.questionId, state.reportDialog?.itemId)
    }

    @Test
    fun `AC1 a question closed with Show answer can be reported`() = section {
        setUpQuiz()
        start()
        showAnswer()
        reportNow(question.questionId)
        assertTrue(question.reported)
    }

    @Test
    fun `AC1 not offered during an Exam mode quiz or its overview, then in Review`() = section {
        beginExam()
        val id = question.questionId
        tickRight()
        assertRefused(id)
        flag()
        assertRefused(id)
        act { overview() }
        assertRefused(id)
        act { jump(1) }
        finish()
        assertRefused(id)
        act { review() }
        reportNow(id, "doubt")
        assertTrue(review.questions.first { it.questionId == id }.reported)
        assertEquals(1, review.questions.count { it.reported })
    }

    @Test
    fun `AC1 not offered during a mock exam, also not for an item reported before, then in Review`() = section {
        val id = questionId("skill-1-1", 101)
        seedReports(listOf(report(id)))
        beginMock()
        while (question.questionId != id) next()
        assertFalse(question.reported)
        assertRefused(id)
        finish()
        act { review() }
        assertTrue(review.questions.single { it.questionId == id }.reported)
        val other = review.questions.first { it.questionId != id }.questionId
        reportNow(other)
        assertTrue(review.questions.single { it.questionId == other }.reported)
    }

    @Test
    fun `AC1 an item that is not shown is ignored`() = section {
        explainedQuestion()
        assertRefused(questionId("skill-1-1", 999))
        leaveNow()
        assertRefused(questionId("skill-1-1", 1))
    }

    @Test
    fun `AC2 saving a note marks the item and stores it once`() = section {
        val id = explainedQuestion()
        assertFalse(question.reported)
        reportNow(id, "Two answers fit.")
        assertNull(state.reportDialog)
        assertNull(state.notice)
        assertTrue(question.reported)
        val text = reportsFile().readText()
        assertEquals(1, Regex(""""id"""").findAll(text).count())
        assertTrue(text, text.contains(id) && text.contains("Two answers fit."))
    }

    @Test
    fun `AC2 the note is optional`() = section {
        val id = turnedCard()
        act { report(id) }
        act { saveReport() }
        assertTrue(card.reported)
        openTheReports()
        assertEquals("", reports.rows.single().note)
        assertEquals("Card", reports.rows.single().kind)
    }

    @Test
    fun `AC2 Cancel and back save nothing and leave the round as it was`() = section {
        val id = explainedQuestion()
        val before = state
        act { report(id) }
        act { setReportNote("no") }
        act { cancelReport() }
        assertEquals(before, state)
        act { report(id) }
        assertEquals("the cancelled note is gone", "", state.reportDialog?.note)
        act { back() }
        assertNull(state.reportDialog)
        assertFalse(state.confirmLeave)
        assertEquals(before, state)
        assertFalse(reportsFile().exists())
    }

    @Test
    fun `AC2 while the note is open the card and the question do not move`() = section {
        val id = explainedQuestion()
        act { report(id) }
        next()
        act { back() }
        assertEquals(id, question.questionId)
    }

    @Test
    fun `AC2 while the note is open a card is not rated`() = section {
        val id = turnedCard()
        act { report(id) }
        act { rate(id, Rating.Knew) }
        assertEquals(id, card.cardId)
        assertTrue(stored().isEmpty())
    }

    @Test
    fun `AC2 the note keeps at most 500 characters, line breaks included`() = section {
        val id = explainedQuestion()
        act { report(id) }
        act { setReportNote("a".repeat(500)) }
        assertEquals(500, state.reportDialog?.note?.length)
        act { setReportNote("a\n".repeat(400)) }
        assertEquals("a\n".repeat(250), state.reportDialog?.note)
        act { setReportNote("b".repeat(100_000)) }
        act { saveReport() }
        openTheReports()
        assertEquals("b".repeat(500), reports.rows.single().note)
    }

    @Test
    fun `AC2 the limit never cuts a character in half`() = section {
        val id = explainedQuestion()
        act { report(id) }
        act { setReportNote("a".repeat(499) + "\uD83D\uDE00") }
        assertEquals("a".repeat(499), state.reportDialog?.note)
    }

    @Test
    fun `AC3 reporting again opens the saved note to change it`() = section {
        val id = explainedQuestion()
        reportNow(id, "first")
        now += 3_600_000
        act { report(id) }
        assertEquals(ReportDialog(id, "first", saved = true), state.reportDialog)
        act { setReportNote("second") }
        act { saveReport() }
        openTheReports()
        val row = reports.rows.single()
        assertEquals("second", row.note)
        assertEquals("2027-01-15 14:30", row.date)
    }

    @Test
    fun `AC3 reporting again can remove the report`() = section {
        val id = turnedCard()
        reportNow(id, "first")
        assertTrue(card.reported)
        act { report(id) }
        act { removeReport() }
        assertNull(state.reportDialog)
        assertFalse(card.reported)
        leaveNow()
        assertEquals(0, home.reports)
    }

    @Test
    fun `AC3 the mark and the note are still there after the app was closed`() = section {
        val id = explainedQuestion()
        reportNow(id, "kept")
        comeBack()
        assertTrue(question.reported)
        act { report(id) }
        assertEquals("kept", state.reportDialog?.note)
    }
}
