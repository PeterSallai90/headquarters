package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val INFO = "70 questions, 120 minutes, no feedback until the end"
private const val TWO_HOURS = 120 * 60_000L

/** The mock exam (#173, criteria 1 to 5). */
class MockExamTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun ExamRig.offers() = mockSetup.offers.map { it.number to it.seenBefore }

    /** How many questions an ordinary quiz over all domains may draw from. */
    private fun ExamRig.quizPool(): Int {
        toHome()
        act { openQuiz(Fixture.EXAM) }
        return quizSetup.available
    }

    @Test
    fun `AC1 Mock exam shows mock 1 next, the facts and nothing to set`() = mocks {
        setUpMock()
        assertEquals(listOf(1 to false), offers())
        assertEquals(INFO, mockSetup.info)
        assertNull(mockSetup.note)
        act { back() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC1 after mock 1 the next is mock 2, also after a restart of the app`() = mocks {
        seed(mocksTaken = listOf(1))
        setUpMock()
        assertEquals(listOf(2 to false), offers())
    }

    @Test
    fun `AC1 without any mock question nothing is offered and nothing starts`() = examTest(quizFixture()) {
        setUpMock()
        assertTrue(mockSetup.offers.isEmpty())
        assertEquals("No mock exam yet.", mockSetup.note)
        act { startMock(1) }
        assertTrue(screen is ExamScreen.MockSetup)
    }

    @Test
    fun `AC1 damaged earlier results are named and mock 1 comes next`() = mocks {
        folder.mkdirs()
        file.writeText("not json")
        setUpMock()
        assertEquals(listOf(1 to false), offers())
        assertEquals("Earlier results could not be read. They start empty.", state.notice)
    }

    @Test
    fun `AC1 a mock that is not offered does not start`() = mocks {
        setUpMock()
        act { startMock(2) }
        assertTrue(screen is ExamScreen.MockSetup)
    }

    @Test
    fun `AC2 Start runs an Exam mode quiz with exactly the 70 questions of the mock and 120 minutes`() = mocks {
        beginMock()
        assertEquals(QuizMode.Exam, question.mode)
        assertEquals(1, question.mock)
        assertEquals(70, question.total)
        assertEquals("2:00:00", question.timeLeft)
        assertNull(question.right)
        assertNull(question.source)
        assertFalse(question.checkEnabled)
        val seen = sitExam()
        assertEquals(70, seen.size)
        assertEquals(mockIds(1), seen.toSet())
    }

    @Test
    fun `AC2 an ordinary Exam mode quiz is no mock`() = mocks {
        beginExam()
        assertNull(question.mock)
    }

    @Test
    fun `AC2 the questions are shuffled`() {
        val orders = (1..2).map { seed ->
            var order = emptyList<String>()
            examTest(mockFixture(), seed) {
                beginMock()
                order = sitExam()
            }
            order
        }
        assertNotEquals(orders[0], orders[1])
        assertNotEquals(orders[0], orders[0].sorted())
    }

    @Test
    fun `AC2 the result is per domain with the weak skills`() = mocks {
        beginMock()
        sitExam { domainOf(it) != 2 }
        assertEquals(70, quizResult.total)
        assertEquals(56, quizResult.correct)
        assertEquals(MOCK_COUNTS[0], quizResult.domains.map { it.total })
        assertEquals(listOf("Name of skill-2-1"), quizResult.weakSkills.map { it.name })
        act { review() }
        assertEquals(70, review.total)
    }

    @Test
    fun `AC3 a mock is not taken while it runs`() = mocks {
        beginMock()
        tickRight()
        next()
        assertTrue(mocksTaken().isEmpty())
    }

    @Test
    fun `AC3 a finished mock counts as taken and its questions join the ordinary pool`() = mocks {
        assertEquals(60, quizPool())
        beginMock()
        now += 1_000
        sitExam()
        assertEquals(mapOf("1" to NOW + 1_000), mocksTaken())
        assertEquals(mockIds(1), storedQuestions().keys)
        assertEquals(130, quizPool())
        setUpMock()
        assertEquals(listOf(2 to false), offers())
    }

    @Test
    fun `AC3 a mock that runs out of time counts as taken and what was not answered is wrong`() = mocks {
        beginMock()
        val answered = question.questionId
        tickRight()
        pass(TWO_HOURS)
        assertTrue(quizResult.timeRanOut)
        assertEquals(setOf("1"), mocksTaken().keys)
        val stored = storedQuestions()
        assertEquals(mockIds(1), stored.keys)
        assertEquals("right", stored.getValue(answered).result)
        assertEquals(69, stored.values.count { it.result == "wrong" })
        assertEquals(130, quizPool())
    }

    @Test
    fun `AC3 time-out while the app was away counts as taken at the next action`() = mocks {
        beginMock()
        away(TWO_HOURS - 1_000)
        act { open() }
        act { tick() }
        assertEquals("0:01", question.timeLeft)
        away(5 * 60_000L)
        act { back() }
        assertTrue(quizResult.timeRanOut)
        assertFalse(state.confirmLeave)
        assertEquals(setOf("1"), mocksTaken().keys)
    }

    @Test
    fun `AC3 Leave after the time ran out counts the mock as taken`() = mocks {
        beginMock()
        act { back() }
        away(TWO_HOURS)
        act { leave() }
        assertTrue(quizResult.timeRanOut)
        assertEquals(setOf("1"), mocksTaken().keys)
    }

    @Test
    fun `AC3 a result that cannot be stored is shown with a notice`() = mocks {
        folder.parentFile.mkdirs()
        folder.writeText("a file where the folder should be")
        beginMock()
        finish()
        assertEquals(70, quizResult.total)
        // The history is in the same folder, so it cannot be written either (#174, criterion 9).
        assertEquals("This result could not be stored. $NOT_IN_HISTORY", state.notice)
    }

    @Test
    fun `AC4 leaving asks first and Keep going goes on`() = mocks {
        beginMock()
        tickRight()
        act { back() }
        assertTrue(state.confirmLeave)
        assertEquals(1, question.mock)
        act { keepGoing() }
        assertFalse(state.confirmLeave)
        assertEquals(1, question.position)
    }

    @Test
    fun `AC4 a left mock stores nothing, stays not taken and stays out of ordinary quizzes`() = mocks {
        beginMock()
        tickRight()
        next()
        tickWrong()
        act { back() }
        act { leave() }
        assertTrue(screen is ExamScreen.Home)
        assertTrue(storedQuestions().isEmpty())
        assertTrue(mocksTaken().isEmpty())
        assertEquals(60, quizPool())
        act { usePreset(40) }
        start()
        assertTrue(playQuiz().none { it in mockIds(1) || it in mockIds(2) })
        setUpMock()
        assertEquals(listOf(1 to false), offers())
    }

    @Test
    fun `AC5 when both are taken either one is offered again, marked seen before`() = mocks {
        seed(mocksTaken = listOf(1, 2))
        setUpMock()
        assertEquals(listOf(1 to true, 2 to true), offers())
        act { startMock(2) }
        assertEquals(2, question.mock)
        assertEquals(mockIds(2), sitExam().toSet())
        assertEquals(setOf("1", "2"), mocksTaken().keys)
        beginMock(1)
        assertEquals(1, question.mock)
    }

    @Test
    fun `AC5 both taken one after the other`() = mocks {
        beginMock(1)
        finish()
        beginMock(2)
        finish()
        setUpMock()
        assertEquals(listOf(1 to true, 2 to true), offers())
    }

    @Test
    fun `AC5 leaving a repeated mock keeps it taken`() = mocks {
        seed(mocksTaken = listOf(1, 2))
        beginMock(1)
        act { back() }
        act { leave() }
        assertEquals(setOf("1", "2"), mocksTaken().keys)
        assertTrue(storedQuestions().isEmpty())
    }
}
