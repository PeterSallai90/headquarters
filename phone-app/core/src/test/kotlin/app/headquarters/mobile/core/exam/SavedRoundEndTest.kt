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
private const val CHECKED_STAY = "The questions you checked stay stored."
private const val NOTHING = "Nothing from this quiz is stored."
private const val MOCK_NEW = "The questions you have seen are then no longer new. The mock exam stays not taken."
private const val MOCK_TAKEN = "Nothing from this attempt is stored. The mock exam stays taken."

/** Ending, leaving and discarding a saved round (#175, criteria 8 to 12). */
class SavedRoundEndTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun ExamRig.practice() {
        setUpQuiz()
        start()
    }

    private fun ExamRig.noRound(message: String = "") {
        assertFalse("the saved round is removed $message", roundFile.exists())
        val results = if (file.exists()) file.readText() else null
        now += MINUTE
        relaunch()
        assertNull(message, offer)
        assertNull(message, state.notice)
        assertEquals("results are stored once $message", results, if (file.exists()) file.readText() else null)
    }

    // ---- The end ----

    @Test
    fun `AC8 Finish removes the saved round and stores the results once`() = mocks {
        beginMock()
        tickRight()
        finish()
        assertEquals(setOf("1"), mocksTaken().keys)
        noRound()
    }

    @Test
    fun `AC8 the last Next in Practice mode removes the saved round`() = mocks {
        practice()
        playQuiz()
        assertEquals(10, storedQuestions().size)
        noRound()
    }

    @Test
    fun `AC8 a time-out removes the saved round`() = mocks {
        beginExam(minutes = 1)
        pass(MINUTE)
        assertEquals(10, storedQuestions().size)
        noRound()
    }

    @Test
    fun `AC8 closed after the round was marked as ended, the results are stored at the next opening`() = mocks {
        beginMock()
        val answered = question.questionId
        tickRight()
        // The results cannot be written, as if the app were gone before the second step.
        block(file)
        now += 1_000
        finish()
        assertEquals(NOT_STORED, state.notice)
        assertTrue("the round stays until its results are stored", roundFile.isFile)
        assertTrue("marked as ended", savedJson()["ended"] is JsonObject)
        now += MINUTE
        relaunch()
        assertNull("an ended round is never offered", offer)
        assertTrue(roundFile.isFile)

        unblock(file)
        now += MINUTE
        relaunch()
        assertNull(offer)
        assertFalse(roundFile.exists())
        assertEquals(mapOf("1" to NOW + 1_000), mocksTaken())
        val stored = storedQuestions()
        assertEquals(mockIds(1), stored.keys)
        assertEquals("right", stored.getValue(answered).result)
        assertEquals(69, stored.values.count { it.result == "wrong" })
        assertTrue(stored.values.all { it.at == NOW + 1_000 })
        noRound()
    }

    @Test
    fun `AC8 closed after the results were stored, storing them again changes nothing`() = mocks {
        beginMock()
        tickRight()
        block(file)
        now += 1_000
        finish()
        val ended = roundFile.readText()
        unblock(file)
        relaunch()
        val results = file.readText()
        assertFalse(roundFile.exists())
        // As if the app were gone before the third step.
        roundFile.writeText(ended)
        now += MINUTE
        relaunch()
        assertNull(offer)
        assertFalse(roundFile.exists())
        assertEquals(results, file.readText())
        assertEquals(mapOf("1" to NOW + 1_000), mocksTaken())
    }

    @Test
    fun `AC8 an ended round needs no content, so a changed question loses nothing`() = mocks {
        beginExam()
        val id = question.questionId
        tickRight()
        block(file)
        finish()
        unblock(file)
        content.editQuestion(id) { null }
        relaunch()
        assertNull(state.notice)
        assertEquals("right", storedQuestions().getValue(id).result)
        assertEquals(10, storedQuestions().size)
        assertFalse(roundFile.exists())
    }

    @Test
    fun `AC8 the documented format of an ended round is read`() = mocks {
        folder.mkdirs()
        val id = questionId("skill-1-1", 101)
        roundFile.writeText(
            """{"version":1,"mode":"exam","mock":1,"seenBefore":false,"repeat":false,"domains":["domain-1"],
               "index":0,"optionsHash":"00","questions":[{"id":"$id","order":[0,1,2,3],"ticked":[],
               "explained":true,"gaveUp":false,"flagged":false}],"clock":null,
               "ended":{"at":5,"timeRanOut":true,"right":{"$id":true}}}""",
        )
        act { open() }
        assertNull(offer)
        assertEquals("right", storedQuestions().getValue(id).result)
        assertEquals(5L, storedQuestions().getValue(id).at)
        assertEquals(mapOf("1" to 5L), mocksTaken())
        assertFalse(roundFile.exists())
    }

    // ---- Leave ----

    @Test
    fun `AC9 Leave discards the saved round of every kind`() = mocks {
        val kinds = listOf<ExamRig.() -> Unit>({ practice() }, { beginExam() }, { beginMock() })
        for (begin in kinds) {
            toHome()
            begin()
            tickRight()
            leaveNow()
            assertNull(offer)
            noRound()
        }
        assertTrue(mocksTaken().isEmpty())
        assertTrue(storedQuestions().isEmpty())
    }

    @Test
    fun `AC9 Leave of a continued quiz discards it and keeps what was checked`() = mocks {
        practice()
        answer()
        comeBack()
        leaveNow()
        assertEquals(1, storedQuestions().size)
        noRound()
    }

    @Test
    fun `AC9 Keep going and closing the app are not leaving`() = mocks {
        practice()
        act { back() }
        act { keepGoing() }
        relaunch()
        assertNotNull(offer)
        resume()
        act { back() }
        // Closed with the dialog open.
        relaunch()
        assertNotNull(offer)
    }

    // ---- Discard ----

    @Test
    fun `AC10 Discard asks first, with the warning of the kind of round`() {
        val cases = listOf<Triple<ExamRig.() -> Unit, String, String>>(
            Triple({ practice() }, "Discard the saved quiz?", CHECKED_STAY),
            Triple({ beginExam() }, "Discard the saved quiz?", NOTHING),
            Triple({ beginMock() }, "Discard the saved mock exam?", MOCK_NEW),
            Triple(
                {
                    seed(mocksTaken = listOf(1, 2))
                    beginMock()
                },
                "Discard the saved mock exam?",
                MOCK_TAKEN,
            ),
        )
        for ((begin, title, text) in cases) {
            mocks {
                begin()
                relaunch()
                askDiscard()
                assertEquals(DiscardDialog(title, text, "Discard"), state.confirmDiscard)
                assertTrue(roundFile.isFile)
                act { keepGoing() }
                assertNull(state.confirmDiscard)
                assertNotNull(offer)
                askDiscard()
                discardNow()
                assertNull(state.confirmDiscard)
                assertTrue(screen is ExamScreen.Home)
                assertNull(offer)
                noRound(text)
            }
        }
    }

    @Test
    fun `AC10 Discard keeps results checked earlier and stores nothing more`() = mocks {
        practice()
        answer()
        tickRight()
        relaunch()
        val before = file.readText()
        askDiscard()
        discardNow()
        assertEquals(before, file.readText())
        assertEquals(1, storedQuestions().size)
    }

    @Test
    fun `AC10 a discarded mock stays not taken`() = mocks {
        beginMock()
        tickRight()
        relaunch()
        askDiscard()
        discardNow()
        assertTrue(mocksTaken().isEmpty())
        assertTrue(storedQuestions().isEmpty())
        setUpMock()
        assertEquals(listOf(MockOffer(1, false)), mockSetup.offers)
    }

    // ---- Start with a saved round ----

    @Test
    fun `AC11 Start of a quiz asks first, and Cancel keeps the round and its clock`() = mocks {
        beginMock()
        relaunch()
        act { openQuiz(Fixture.EXAM) }
        val setup = quizSetup
        val saved = roundFile.readText()
        start()
        assertEquals(
            DiscardDialog("Discard the saved mock exam?", MOCK_NEW, "Discard and start"),
            state.confirmDiscard,
        )
        assertEquals(setup, screen)
        away(5 * MINUTE)
        act { keepGoing() }
        assertNull(state.confirmDiscard)
        assertEquals(setup, screen)
        assertEquals(saved, roundFile.readText())
        act { back() }
        assertEquals("1:55:00", offer!!.timeLeft)
    }

    @Test
    fun `AC11 Discard and start replaces the saved round with the new one`() = mocks {
        practice()
        answer()
        relaunch()
        act { openQuiz(Fixture.EXAM) }
        act { useMode(QuizMode.Exam) }
        start()
        assertEquals(
            DiscardDialog("Discard the saved quiz?", CHECKED_STAY, "Discard and start"),
            state.confirmDiscard,
        )
        discardNow()
        assertNull(state.confirmDiscard)
        assertEquals(1, question.position)
        assertEquals(QuizMode.Exam, question.mode)
        assertEquals(1, storedQuestions().size)
        val shown = question
        comeBack()
        assertEquals(shown, question)
    }

    @Test
    fun `AC11 a mock and a repeat quiz ask as well`() = mocks {
        seed(questions = mapOf(questionId("skill-1-1", 1) to false))
        beginExam()
        relaunch()
        setUpMock()
        act { startMock(1) }
        assertEquals("Discard and start", state.confirmDiscard!!.confirm)
        assertTrue(screen is ExamScreen.MockSetup)
        discardNow()
        assertEquals(1, question.mock)

        relaunch()
        repeatQuizSetup()
        start()
        assertEquals("Discard the saved mock exam?", state.confirmDiscard!!.title)
        assertTrue(screen is ExamScreen.QuizSetup)
        discardNow()
        assertEquals(1, question.total)
        assertNull(question.mock)
        assertTrue(mocksTaken().isEmpty())
    }

    @Test
    fun `AC11 without a saved round Start does not ask`() = mocks {
        practice()
        assertNull(state.confirmDiscard)
        leaveNow()
        beginMock()
        assertNull(state.confirmDiscard)
        assertEquals(1, question.mock)
    }

    @Test
    fun `AC11 card rounds start without asking and leave the saved round untouched`() = mocks {
        seed(cards = mapOf(cardId("skill-1-1", 1) to "unsure"))
        beginExam()
        tickRight()
        relaunch()
        val saved = roundFile.readText()
        setUp()
        start()
        assertNull(state.confirmDiscard)
        play { Rating.Unsure }
        act { done() }
        assertNotNull(offer)
        repeatCardsSetup()
        start()
        assertNull(state.confirmDiscard)
        rate(Rating.Unsure)
        leaveNow()
        setUp()
        start()
        leaveNow()
        assertEquals(saved, roundFile.readText())
        assertNotNull(offer)
    }

    // ---- A saved mock is not taken ----

    @Test
    fun `AC12 the questions of a saved mock appear in no ordinary quiz and in no repeat`() = mocks {
        seed(questions = mockIds(1).associateWith { false } + (questionId("skill-1-1", 1) to false))
        beginMock()
        tickWrong()
        relaunch()
        assertTrue(mocksTaken().isEmpty())
        act { openQuiz(Fixture.EXAM) }
        assertEquals(60, quizSetup.available)
        act { back() }
        act { openRepeat(Fixture.EXAM) }
        assertEquals(1, repeatChoice.quiz.count)
        act { back() }
        act { openQuiz(Fixture.EXAM) }
        act { usePreset(40) }
        start()
        assertNotNull(state.confirmDiscard)
        discardNow()
        assertTrue(playQuiz().none { it in mockIds(1) || it in mockIds(2) })
    }
}
