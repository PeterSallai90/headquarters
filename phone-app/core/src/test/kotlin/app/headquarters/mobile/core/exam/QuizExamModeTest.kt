package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A running quiz in Exam mode (#170, criteria 1, 3, 4, 8, 9 and 10). */
class QuizExamModeTest {
    private fun single(body: ExamRig.() -> Unit) = examTest(quizFixture()) {
        beginExam()
        body()
    }

    private fun two(body: ExamRig.() -> Unit) = examTest(quizFixture(select = 2)) {
        beginExam()
        body()
    }

    private fun ExamRig.assertNothingShown() {
        assertFalse(question.explained)
        assertNull(question.right)
        assertNull(question.source)
        assertFalse(question.checkEnabled)
        assertTrue(question.options.all { it.correct == null && it.reason == null })
    }

    private fun ExamRig.ticks() = question.options.map { it.ticked }

    @Test
    fun `AC1 Practice is preselected and Exam can be chosen`() = examTest(quizFixture()) {
        setUpQuiz()
        assertEquals(QuizMode.Practice, quizSetup.mode)
        act { useMode(QuizMode.Exam) }
        assertEquals(QuizMode.Exam, quizSetup.mode)
        start()
        assertEquals(QuizMode.Exam, question.mode)
    }

    @Test
    fun `AC1 each opening of the setup starts with Practice and no time limit`() = examTest(quizFixture()) {
        setUpQuiz()
        act { useMode(QuizMode.Exam) }
        limit(5)
        act { back() }
        setUpQuiz()
        assertEquals(QuizMode.Practice, quizSetup.mode)
        assertEquals(TimeLimit.None, quizSetup.timeLimit)
        assertEquals("", quizSetup.minutes)
        start()
        assertEquals(QuizMode.Practice, question.mode)
        assertNull(question.timeLeft)
    }

    @Test
    fun `AC3 no correctness, explanation or Show answer during the quiz`() = single {
        assertNothingShown()
        tickRight()
        assertNothingShown()
        check()
        assertNothingShown()
        showAnswer()
        assertNothingShown()
        assertEquals(1, question.position)
        assertEquals(1, question.options.count { it.ticked })
        assertTrue(storedQuestions().isEmpty())
    }

    @Test
    fun `AC3 with select 1 a tap on another option moves the tick and answers can be changed`() = single {
        tick(0)
        tick(1)
        assertEquals(listOf(false, true, false, false), ticks())
        tick(1)
        assertEquals(List(4) { false }, ticks())
        tick(2)
        next()
        previous()
        tick(3)
        assertEquals(listOf(false, false, false, true), ticks())
    }

    @Test
    fun `AC3 with select two a third tap is ignored`() = two {
        tick(0)
        tick(1)
        tick(2)
        assertEquals(listOf(true, true, false, false, false), ticks())
        tick(0)
        tick(2)
        assertEquals(listOf(false, true, true, false, false), ticks())
    }

    @Test
    fun `AC3 Next and Back move without an answer and keep the ticks`() = single {
        val first = question.questionId
        previous()
        assertEquals(1, question.position)
        next()
        assertEquals(2, question.position)
        tick(2)
        val second = question
        previous()
        assertEquals(first, question.questionId)
        next()
        assertEquals(second, question)
        assertNothingShown()
    }

    @Test
    fun `AC3 Next on the last question does not end the quiz`() = single {
        repeat(9) { next() }
        assertEquals(10, question.position)
        next()
        assertEquals(10, question.position)
        assertTrue(storedQuestions().isEmpty())
    }

    @Test
    fun `AC3 a double tap moves or flags only the shown question`() = single {
        val first = question.questionId
        next()
        act { next(first) }
        act { previous(first) }
        act { flag(first) }
        act { toggleOption(first, 0) }
        assertEquals(2, question.position)
        previous()
        assertFalse(question.flagged)
        assertEquals(List(4) { false }, ticks())
    }

    @Test
    fun `AC3 a question can be flagged and the flag removed`() = single {
        assertFalse(question.flagged)
        flag()
        assertTrue(question.flagged)
        next()
        assertFalse(question.flagged)
        previous()
        assertTrue(question.flagged)
        flag()
        assertFalse(question.flagged)
    }

    @Test
    fun `AC3 the overview marks answered, unanswered and flagged questions`() = two {
        tickRight()
        next()
        flag()
        next()
        // One tick of two is not an answer.
        tick(0)
        act { overview() }
        assertEquals((1..10).toList(), overview.questions.map { it.position })
        assertEquals(listOf(1), overview.questions.filter { it.answered }.map { it.position })
        assertEquals(listOf(2), overview.questions.filter { it.flagged }.map { it.position })
        assertEquals(3, overview.current)
    }

    @Test
    fun `AC3 jump goes to any question from the overview and Back returns to the shown one`() = single {
        next()
        act { overview() }
        act { back() }
        assertEquals(2, question.position)
        assertFalse(state.confirmLeave)
        jump(10)
        assertEquals(10, question.position)
        jump(1)
        assertEquals(1, question.position)
        act { overview() }
        act { jump(0) }
        act { jump(11) }
        assertEquals(1, overview.current)
    }

    @Test
    fun `AC3 Practice mode has no flag, Back, overview or Finish`() = examTest(quizFixture()) {
        setUpQuiz()
        start()
        answer()
        val shown = state
        flag()
        previous()
        act { overview() }
        act { finish() }
        act { finishNow() }
        assertEquals(shown, state)
    }

    @Test
    fun `AC4 Finish asks and names the unanswered and flagged questions`() = single {
        tickRight()
        flag()
        next()
        tickRight()
        next()
        flag()
        act { finish() }
        assertEquals("Unanswered: 8. Flagged: 2.", state.confirmFinish)
        assertEquals(3, question.position)
    }

    @Test
    fun `AC4 Finish asks also with nothing left open and from the overview`() = examTest(quizFixture()) {
        beginExam()
        repeat(10) {
            tickRight()
            next()
        }
        act { overview() }
        act { finish() }
        assertEquals("Unanswered: 0. Flagged: 0.", state.confirmFinish)
        act { finishNow() }
        assertNull(state.confirmFinish)
        assertEquals(10, quizResult.correct)
    }

    @Test
    fun `AC4 Keep going closes the dialog and changes nothing`() = single {
        tick(0)
        val before = state
        act { finish() }
        tick(1)
        next()
        assertEquals(before.screen, screen)
        act { keepGoing() }
        assertEquals(before, state)
    }

    @Test
    fun `AC4 finishNow without the dialog does not end the quiz`() = single {
        act { finishNow() }
        assertEquals(1, question.position)
        assertTrue(storedQuestions().isEmpty())
    }

    @Test
    fun `AC4 a question with fewer ticks than required counts as wrong`() = two {
        tickRight()
        next()
        tick(question.options.indexOfFirst { it.text == "Choice 1" })
        finish()
        assertEquals(1, quizResult.correct)
        assertEquals(10, quizResult.total)
        assertFalse(quizResult.timeRanOut)
    }

    @Test
    fun `AC8 nothing is stored before the quiz ends, then every question once with the time of the end`() = single {
        val ids = mutableListOf<String>()
        repeat(10) { n ->
            ids += question.questionId
            if (n == 0) tickRight()
            if (n == 1) tickWrong()
            assertTrue(storedQuestions().isEmpty())
            next()
        }
        act { finish() }
        assertTrue(storedQuestions().isEmpty())
        now = NOW + 7_000
        act { finishNow() }
        val expected = ids.withIndex().associate { (n, id) ->
            id to QuestionResult(if (n == 0) "right" else "wrong", NOW + 7_000)
        }
        assertEquals(expected, storedQuestions())
        now = NOW + 9_000
        act { tick() }
        act { finishNow() }
        act { review() }
        assertEquals(expected, storedQuestions())
    }

    @Test
    fun `AC8 leaving asks first and stores nothing`() = single {
        tickRight()
        next()
        act { back() }
        assertTrue(state.confirmLeave)
        next()
        assertEquals(2, question.position)
        act { keepGoing() }
        assertFalse(state.confirmLeave)
        act { back() }
        act { leave() }
        assertTrue(screen is ExamScreen.Home)
        assertTrue(storedQuestions().isEmpty())
        assertFalse(file.exists())
    }

    @Test
    fun `AC8 when the results cannot be stored the result still shows and says so`() = single {
        folder.parentFile.mkdirs()
        folder.writeText("in the way")
        tickRight()
        finish()
        assertEquals(1, quizResult.correct)
        assertEquals("This result could not be stored.", state.notice)
    }

    @Test
    fun `AC9 opening the section again keeps answers, flags and position`() = single {
        tick(1)
        flag()
        next()
        val shown = state
        act { open() }
        act { openQuiz(Fixture.EXAM) }
        assertEquals(shown, state)
        previous()
        assertTrue(question.flagged)
        assertTrue(question.options[1].ticked)
    }

    @Test
    fun `AC10 the overview and the review of 140 questions are built quickly`() {
        examTest(quizFixture(List(6) { 30 })) {
            setUpQuiz()
            act { useMode(QuizMode.Exam) }
            number("140")
            start()
            val begin = System.nanoTime()
            repeat(140) {
                tick(0)
                next()
            }
            act { overview() }
            assertEquals(140, overview.questions.size)
            assertEquals(140, overview.questions.count { it.answered })
            act { jump(140) }
            finish()
            act { review() }
            assertEquals(140, review.questions.size)
            val millis = (System.nanoTime() - begin) / 1_000_000
            assertTrue("$millis ms", millis < 2_000)
        }
    }
}
