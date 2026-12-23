package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One running quiz in Practice mode (#169, criteria 6 to 8, 10 and 11). */
class QuizRoundTest {
    private fun ExamRig.begin() {
        setUpQuiz()
        start()
    }

    private fun single(body: ExamRig.() -> Unit) = examTest(quizFixture()) {
        begin()
        body()
    }

    private fun two(body: ExamRig.() -> Unit) = examTest(quizFixture(select = 2)) {
        begin()
        body()
    }

    private fun ExamRig.assertNotExplained() {
        assertFalse(question.explained)
        assertNull(question.right)
        assertNull(question.source)
        assertTrue(question.options.all { it.correct == null && it.reason == null })
    }

    private fun ExamRig.assertExplained() {
        assertTrue(question.explained)
        assertEquals(SOURCE, question.source?.value)
        for (option in question.options) {
            assertEquals(option.text, option.text in rightTexts(), option.correct)
            assertEquals("Because of ${option.text}.", option.reason)
        }
    }

    @Test
    fun `AC6 before the answer nothing tells which option is right`() = single {
        assertNotExplained()
        tick(0)
        assertNotExplained()
    }

    @Test
    fun `AC6 Check is enabled when the stated number is ticked`() = two {
        assertFalse(question.checkEnabled)
        tick(0)
        assertFalse(question.checkEnabled)
        check()
        assertNotExplained()
        assertTrue(storedQuestions().isEmpty())
        tick(1)
        assertTrue(question.checkEnabled)
        tick(1)
        assertFalse(question.checkEnabled)
    }

    @Test
    fun `AC6 Check shows the right options, a reason per option and the source link`() = single {
        tickRight()
        check()
        assertExplained()
        assertEquals(true, question.right)
    }

    @Test
    fun `AC6 a wrong answer is shown as wrong with the same explanation`() = single {
        tickWrong()
        check()
        assertExplained()
        assertEquals(false, question.right)
        assertEquals(1, question.options.count { it.ticked })
    }

    @Test
    fun `AC6 after Check the answer can no longer be changed`() = single {
        tickWrong()
        check()
        val checked = question
        question.options.indices.forEach { tick(it) }
        check()
        showAnswer()
        assertEquals(checked, question)
        assertEquals("wrong", storedQuestions().getValue(checked.questionId).result)
    }

    @Test
    fun `AC6 Show answer after Check does not turn a right answer into a wrong one`() = single {
        tickRight()
        check()
        showAnswer()
        assertEquals(true, question.right)
        assertEquals("right", storedQuestions().getValue(question.questionId).result)
    }

    @Test
    fun `AC6 Next continues only after the explanation`() = single {
        val first = question.questionId
        next()
        assertEquals(first, question.questionId)
        tickRight()
        next()
        assertEquals(1, question.position)
        check()
        next()
        assertEquals(2, question.position)
        assertFalse(question.options.any { it.ticked })
        assertNotExplained()
    }

    @Test
    fun `AC6 a double tap on Next skips no question`() = single {
        val first = question.questionId
        tickRight()
        check()
        next()
        tickRight()
        check()
        act { next(first) }
        assertEquals(2, question.position)
        act { check(first) }
        act { showAnswer(first) }
        act { toggleOption(first, 0) }
        assertEquals(2, question.position)
    }

    @Test
    fun `AC7 a select two question is right only with exactly the two right options`() = two {
        tickRight()
        check()
        assertEquals(true, question.right)
        assertExplained()
        next()

        tick(question.options.indexOfFirst { it.text == "Choice 1" })
        tick(question.options.indexOfFirst { it.text == "Choice 3" })
        check()
        assertEquals(false, question.right)
        assertEquals("wrong", storedQuestions().getValue(question.questionId).result)
    }

    @Test
    fun `AC8 Show answer shows the explanation and the question counts as wrong`() = single {
        showAnswer()
        assertExplained()
        assertEquals(false, question.right)
        assertEquals("wrong", storedQuestions().getValue(question.questionId).result)
        tickRight()
        assertFalse(question.options.any { it.ticked })
    }

    @Test
    fun `AC8 Show answer counts as wrong also with the right options ticked`() = two {
        tickRight()
        showAnswer()
        assertEquals(false, question.right)
        assertEquals("wrong", storedQuestions().getValue(question.questionId).result)
    }

    @Test
    fun `AC10 each answered or shown question is stored by id with its time`() = single {
        val right = question.questionId
        answer(right = true)
        now = NOW + 1_000
        val wrong = question.questionId
        answer(right = false)
        now = NOW + 2_000
        val shown = question.questionId
        showAnswer()

        assertEquals(
            mapOf(
                right to QuestionResult("right", NOW),
                wrong to QuestionResult("wrong", NOW + 1_000),
                shown to QuestionResult("wrong", NOW + 2_000),
            ),
            storedQuestions(),
        )
    }

    @Test
    fun `AC10 a later result of a question replaces the earlier one`() =
        examTest(quizFixture(listOf(1, 0, 0, 0, 0, 0))) {
            begin()
            val id = question.questionId
            answer(right = false)
            act { done() }
            begin()
            now = NOW + 5_000
            answer(right = true)
            assertEquals(mapOf(id to QuestionResult("right", NOW + 5_000)), storedQuestions())
        }

    @Test
    fun `AC10 card ratings and question results are kept side by side`() {
        val content = quizFixture()
        content.cards("skill-1-1", 2)
        examTest(content) {
            setUp()
            start()
            val cards = play()
            act { done() }
            begin()
            answer()
            assertEquals(cards.toSet(), stored().keys)
            assertEquals(1, storedQuestions().size)
        }
    }

    @Test
    fun `AC10 when a result cannot be stored the quiz goes on and the screen says so`() = single {
        folder.parentFile.mkdirs()
        folder.writeText("in the way")
        tickRight()
        check()
        assertEquals("This result could not be stored.", state.notice)
        next()
        assertEquals(2, question.position)
    }

    @Test
    fun `AC10 an unreadable results file is reported and the quiz works`() = examTest(quizFixture()) {
        folder.mkdirs()
        file.writeText("not json")
        setUpQuiz()
        assertEquals("Earlier results could not be read. They start empty.", state.notice)
        start()
        answer()
        assertEquals(1, storedQuestions().size)
    }

    @Test
    fun `AC11 opening the section again keeps the quiz, the ticks and the explanation`() = two {
        tick(2)
        val ticked = state
        act { open() }
        act { openQuiz(Fixture.EXAM) }
        assertEquals(ticked, state)
        tick(0)
        check()
        val explained = state
        act { open() }
        assertEquals(explained, state)
    }

    @Test
    fun `AC11 leaving asks first and Keep going stays`() = single {
        tick(0)
        val before = question
        act { back() }
        assertTrue(state.confirmLeave)
        check()
        assertEquals(before, question)
        act { keepGoing() }
        assertFalse(state.confirmLeave)
        assertEquals(before, question)
    }

    @Test
    fun `AC11 Leave ends the quiz and checked questions stay stored`() = single {
        val id = question.questionId
        answer()
        tick(0)
        act { back() }
        act { leave() }
        assertTrue(screen is ExamScreen.Home)
        assertEquals(setOf(id), storedQuestions().keys)
    }
}
