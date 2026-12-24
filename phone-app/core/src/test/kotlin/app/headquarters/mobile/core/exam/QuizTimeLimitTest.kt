package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** The time limit of a quiz, in both modes (#170, criteria 1, 2, 5, 6 and 9). */
class QuizTimeLimitTest {
    private val wrongMinutes = "Enter from 1 to 240 minutes."

    private fun setup(content: Fixture = quizFixture(), body: ExamRig.() -> Unit) = examTest(content) {
        setUpQuiz()
        body()
    }

    private fun exam(minutes: Int = 10, body: ExamRig.() -> Unit) = examTest(quizFixture()) {
        beginExam(minutes)
        body()
    }

    private fun practice(minutes: Int = 10, body: ExamRig.() -> Unit) = examTest(quizFixture()) {
        setUpQuiz()
        limit(minutes)
        start()
        body()
    }

    // ---- Setup ----

    @Test
    fun `AC1 no time limit is preselected`() = setup {
        assertEquals(TimeLimit.None, quizSetup.timeLimit)
        assertNull(quizSetup.limitMinutes)
        assertNull(quizSetup.timeNote)
        start()
        assertNull(question.timeLeft)
        pass(1_000 * MINUTE)
        assertEquals(1, question.position)
    }

    @Test
    fun `AC1 both modes offer all three time limits`() {
        for (mode in QuizMode.entries) {
            setup {
                act { useMode(mode) }
                act { useTimeLimit(TimeLimit.ExamPace) }
                assertEquals(18, quizSetup.limitMinutes)
                limit(5)
                assertEquals(5, quizSetup.limitMinutes)
                act { useTimeLimit(TimeLimit.None) }
                assertNull(quizSetup.limitMinutes)
                assertEquals(mode, quizSetup.mode)
            }
        }
    }

    @Test
    fun `AC1 own minutes from 1 to 240 can be used and only digits count`() = setup {
        act { useTimeLimit(TimeLimit.Own) }
        for ((typed, kept, minutes) in listOf(Triple("1", "1", 1), Triple("2x4 0", "240", 240))) {
            act { setMinutes(typed) }
            assertEquals(kept, quizSetup.minutes)
            assertEquals(minutes, quizSetup.limitMinutes)
            assertNull(quizSetup.timeNote)
            assertTrue(quizSetup.startEnabled)
        }
        start()
        assertEquals("4:00:00", question.timeLeft)
    }

    @Test
    fun `AC1 no minutes, 0 or more than 240 disable Start with a text`() = setup {
        act { useTimeLimit(TimeLimit.Own) }
        for (text in listOf("", "0", "241", "9999", "99999999999")) {
            act { setMinutes(text) }
            assertEquals(text, wrongMinutes, quizSetup.timeNote)
            assertNull(text, quizSetup.limitMinutes)
            assertFalse(text, quizSetup.startEnabled)
            start()
            assertTrue(screen is ExamScreen.QuizSetup)
        }
        act { useTimeLimit(TimeLimit.None) }
        assertNull(quizSetup.timeNote)
        assertTrue(quizSetup.startEnabled)
    }

    @Test
    fun `AC2 exam pace is 120 minutes per 70 questions, rounded up, and follows the number`() =
        setup(quizFixture(List(6) { 30 })) {
            act { useTimeLimit(TimeLimit.ExamPace) }
            for ((number, minutes) in listOf(70 to 120, 10 to 18, 1 to 2, 7 to 12, 140 to 240, 180 to 309)) {
                number("$number")
                assertEquals("$number", minutes, quizSetup.limitMinutes)
            }
            assertTrue(quizSetup.startEnabled)
            number("70")
            start()
            assertEquals("2:00:00", question.timeLeft)
        }

    @Test
    fun `AC2 exam pace is for the questions the quiz really has`() = setup(quizFixture(listOf(5, 0, 0, 0, 0, 0))) {
        act { useTimeLimit(TimeLimit.ExamPace) }
        assertEquals(5, quizSetup.roundSize)
        assertEquals(9, quizSetup.limitMinutes)
    }

    @Test
    fun `AC2 exam pace comes from the numbers of the exam`() {
        val content = quizFixture()
        val path = "exams/${Fixture.EXAM}/exam.json"
        content.files[path] = content.files.getValue(path)
            .replace("\"questions\":70", "\"questions\":50")
            .replace("\"minutes\":120", "\"minutes\":60")
        setup(content) {
            act { useTimeLimit(TimeLimit.ExamPace) }
            assertEquals(12, quizSetup.limitMinutes)
        }
    }

    // ---- The clock ----

    @Test
    fun `AC5 the remaining time is on every question and in the overview`() = exam {
        assertEquals("10:00", question.timeLeft)
        pass(400)
        assertEquals("10:00", question.timeLeft)
        pass(600)
        assertEquals("9:59", question.timeLeft)
        next()
        assertEquals("9:59", question.timeLeft)
        act { overview() }
        assertEquals("9:59", overview.timeLeft)
        pass(9 * MINUTE)
        assertEquals("0:59", overview.timeLeft)
    }

    @Test
    fun `AC5 Practice mode shows the remaining time before and after Check`() = practice(90) {
        assertEquals("1:30:00", question.timeLeft)
        tickRight()
        check()
        pass(MINUTE)
        assertEquals("1:29:00", question.timeLeft)
        assertTrue(question.explained)
    }

    @Test
    fun `AC5 the time runs while the screen does not and counts from Start`() = setup {
        limit(10)
        away(30 * MINUTE)
        start()
        assertEquals("10:00", question.timeLeft)
        away(4 * MINUTE)
        act { open() }
        act { tick() }
        assertEquals("6:00", question.timeLeft)
    }

    @Test
    fun `AC5 a change of the phone's clock adds or removes no time`() = exam {
        for (wall in listOf(NOW + 24 * 60 * MINUTE, NOW - 24 * 60 * MINUTE, 0L)) {
            now = wall
            act { tick() }
            assertEquals("10:00", question.timeLeft)
        }
    }

    @Test
    fun `AC5 at zero the quiz ends by itself and the result says time ran out`() = exam {
        tickRight()
        next()
        pass(10 * MINUTE - 1)
        assertEquals("0:01", question.timeLeft)
        assertTrue(storedQuestions().isEmpty())
        pass(1)
        assertTrue(quizResult.timeRanOut)
        assertEquals(1, quizResult.correct)
        assertEquals(10, quizResult.total)
        assertEquals(10, storedQuestions().size)
        assertEquals(1, storedQuestions().values.count { it.result == "right" })
    }

    @Test
    fun `AC5 an answer with fewer ticks than required is wrong at time-out`() =
        examTest(quizFixture(select = 2)) {
            beginExam(1)
            tick(question.options.indexOfFirst { it.text == "Choice 1" })
            pass(MINUTE)
            assertEquals(0, quizResult.correct)
        }

    @Test
    fun `AC5 in Practice mode checked questions keep their result and the rest count as wrong`() = practice {
        val right = question.questionId
        answer(right = true)
        val wrong = question.questionId
        answer(right = false)
        // Ticked rightly but not checked.
        val open = question.questionId
        tickRight()
        pass(10 * MINUTE)
        assertTrue(quizResult.timeRanOut)
        assertEquals(1, quizResult.correct)
        assertEquals(10, quizResult.total)
        val stored = storedQuestions()
        assertEquals("right", stored.getValue(right).result)
        assertEquals("wrong", stored.getValue(wrong).result)
        assertEquals("wrong", stored.getValue(open).result)
        assertEquals(10, stored.size)
        act { review() }
        assertEquals(listOf(true) + List(9) { false }, review.questions.map { it.right })
        assertTrue(review.questions.all { q -> q.options.all { it.correct != null && it.reason != null } })
        assertEquals(List(2) { true } + List(8) { false }, review.questions.map { it.checkedInTime })
    }

    @Test
    fun `AC5 in Practice mode a question closed with Show answer was checked in time`() = practice {
        showAnswer()
        pass(10 * MINUTE)
        act { review() }
        assertEquals(listOf(true) + List(9) { false }, review.questions.map { it.checkedInTime })
    }

    @Test
    fun `AC5 a quiz finished in time does not say time ran out`() = practice {
        playQuiz()
        assertFalse(quizResult.timeRanOut)
        val result = quizResult
        pass(60 * MINUTE)
        assertEquals(result, quizResult)
    }

    @Test
    fun `AC5 time-out closes the Leave dialog`() = exam {
        act { back() }
        pass(10 * MINUTE)
        assertFalse(state.confirmLeave)
        assertTrue(quizResult.timeRanOut)
    }

    @Test
    fun `AC5 time-out closes the Finish dialog`() = exam {
        act { finish() }
        pass(10 * MINUTE)
        assertNull(state.confirmFinish)
        assertTrue(quizResult.timeRanOut)
    }

    @Test
    fun `AC5 time-out in the overview shows the result`() = exam {
        act { overview() }
        pass(10 * MINUTE)
        assertTrue(quizResult.timeRanOut)
    }

    @Test
    fun `AC6 returning after the time ran out shows the result, not the question`() = exam {
        away(60 * MINUTE)
        act { open() }
        act { tick() }
        assertTrue(quizResult.timeRanOut)
    }

    @Test
    fun `AC6 a tap after the time ran out changes no answer and shows the result`() {
        val taps = listOf<ExamRig.(String) -> Unit>(
            { id -> act { toggleOption(id, 0) } },
            { id -> act { next(id) } },
            { id -> act { previous(id) } },
            { id -> act { flag(id) } },
            { _ -> act { overview() } },
            { _ -> act { finish() } },
            { _ -> act { back() } },
        )
        for (tap in taps) {
            exam {
                val id = question.questionId
                away(10 * MINUTE)
                tap(id)
                assertTrue(quizResult.timeRanOut)
                assertEquals(0, quizResult.correct)
                assertFalse(state.confirmLeave)
                assertNull(state.confirmFinish)
            }
        }
    }

    @Test
    fun `AC6 Finish and Keep going after the time ran out show the result with time ran out`() {
        val taps = listOf<ExamRig.() -> Unit>({ act { finishNow() } }, { act { keepGoing() } })
        for (tap in taps) {
            exam {
                act { finish() }
                away(10 * MINUTE)
                tap()
                assertTrue(quizResult.timeRanOut)
                assertNull(state.confirmFinish)
            }
        }
    }

    @Test
    fun `AC6 a late Check or Show answer in Practice mode does not count`() {
        val taps = listOf<ExamRig.() -> Unit>({ check() }, { showAnswer() })
        for (tap in taps) {
            practice {
                tickRight()
                away(10 * MINUTE)
                tap()
                assertTrue(quizResult.timeRanOut)
                assertEquals(0, quizResult.correct)
            }
        }
    }

    @Test
    fun `AC9 the clock of a left quiz does not end a new one`() = exam {
        act { back() }
        act { leave() }
        away(60 * MINUTE)
        act { tick() }
        assertTrue(screen is ExamScreen.Home)
        assertTrue(storedQuestions().isEmpty())
        beginExam()
        pass(60 * MINUTE)
        assertEquals(1, question.position)
        assertNull(question.timeLeft)
    }
}
