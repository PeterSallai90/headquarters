package app.headquarters.mobile.core.exam

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val NOT_STORED = "This result could not be stored."
private const val ENDED_AT = NOW + 1_000

/** What stays in memory while the app runs on (#175, code review). */
class SavedRoundSameRunTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    // ---- The offer when the section is opened again ----

    @Test
    fun `AC3 the section opened again shows the time left now`() = mocks {
        beginMock()
        relaunch()
        assertEquals("2:00:00", offer!!.timeLeft)
        // Back to "Messages" and later to "Exam practice" again; the app is not closed.
        away(40 * MINUTE)
        act { open() }
        assertEquals("1:20:00", offer!!.timeLeft)
        away(30 * MINUTE)
        act { open() }
        assertEquals("50:00", offer!!.timeLeft)
        resume()
        assertEquals("50:00", question.timeLeft)
    }

    @Test
    fun `AC5 the section opened again after the time is over ends the round`() = mocks {
        beginMock()
        relaunch()
        assertNotNull(offer)
        away(120 * MINUTE)
        act { open() }
        assertTrue(quizResult.timeRanOut)
        assertEquals(setOf("1"), mocksTaken().keys)
    }

    // ---- Results of an ended round that could not be stored ----

    /** A finished mock exam 1 whose results could not be written; one older mistake to repeat. */
    private fun ExamRig.endUnstored(): String {
        seed(questions = mapOf(questionId("skill-1-1", 1) to false))
        beginMock()
        val answered = question.questionId
        tickRight()
        block(file)
        now += 1_000
        finish()
        assertEquals(NOT_STORED, state.notice)
        assertTrue(mocksTaken().isEmpty())
        return answered
    }

    private fun ExamRig.anotherQuiz() {
        toHome()
        setUpQuiz()
        start()
    }

    private fun ExamRig.anotherMock() {
        setUpMock()
        val number = mockSetup.offers.first().number
        act { startMock(number) }
    }

    private fun ExamRig.anotherRepeat() {
        repeatQuizSetup()
        start()
    }

    private fun ExamRig.assertOldStored(answered: String) {
        assertEquals("the mock is taken", mapOf("1" to ENDED_AT), mocksTaken())
        val stored = storedQuestions()
        val old = mockIds(1).associateWith { stored[it] }
        assertTrue("every result of the ended round is stored", old.values.all { it != null })
        assertTrue("with the time of the end", old.values.all { it!!.at == ENDED_AT })
        assertEquals("right", old.getValue(answered)!!.result)
        assertEquals(69, old.values.count { it!!.result == "wrong" })
        assertEquals("nothing else is added", 71, stored.size)
    }

    private fun storedBeforeTheNext(startNext: ExamRig.() -> Unit) = mocks {
        val answered = endUnstored()
        unblock(file)
        now += MINUTE
        startNext()
        assertNull(state.confirmDiscard)
        assertEquals("the new round starts", 1, question.position)
        assertNull(state.notice)
        assertOldStored(answered)
        assertFalse("the saved round is the new one", savedJson()["ended"] is JsonObject)
        val results = file.readText()
        val shown = question.questionId
        now += MINUTE
        comeBack()
        assertEquals(shown, question.questionId)
        assertEquals("stored once", results, file.readText())
    }

    @Test
    fun `AC8 unstored results are stored before a new quiz is saved`() = storedBeforeTheNext { anotherQuiz() }

    @Test
    fun `AC8 unstored results are stored before a new mock exam is saved`() = storedBeforeTheNext { anotherMock() }

    @Test
    fun `AC8 unstored results are stored before a new repeat quiz is saved`() = storedBeforeTheNext { anotherRepeat() }

    @Test
    fun `AC8 results still unstored at the opening are stored before a new quiz is saved`() = mocks {
        val answered = endUnstored()
        // The next app run cannot write them either, so the ended round stays.
        now += MINUTE
        relaunch()
        assertNull(offer)
        assertTrue(roundFile.isFile)
        unblock(file)
        now += MINUTE
        anotherQuiz()
        assertEquals(1, question.position)
        assertOldStored(answered)
    }

    @Test
    fun `AC8 while storing still fails the new round starts and nothing is stored twice`() = mocks {
        endUnstored()
        val before = file.readText()
        now += MINUTE
        anotherQuiz()
        // The new round starts and is saved, the notice is as before this fix, nothing is written.
        assertEquals(1, question.position)
        assertNull(state.notice)
        assertEquals(before, file.readText())
        val first = question.questionId
        comeBack()
        assertEquals(first, question.questionId)

        unblock(file)
        now += MINUTE
        val newAt = now
        answer()
        assertEquals(newAt, storedQuestions().getValue(first).at)
        leaveNow()
        now += MINUTE
        anotherQuiz()
        // A late write of the old results may happen or not, but never over newer ones or with a new time.
        assertEquals(newAt, storedQuestions().getValue(first).at)
        assertTrue(mocksTaken().values.all { it == ENDED_AT })
        assertTrue(storedQuestions().filterKeys { it in mockIds(1) }.values.all { it.at == ENDED_AT })
    }
}
