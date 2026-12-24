package app.headquarters.mobile.core.exam

import java.io.File
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Saving a running quiz and continuing it (#175, criteria 1 to 3, 7 and 17). */
class SavedRoundTest {
    private fun quiz(select: Int = 1, body: ExamRig.() -> Unit) = examTest(quizFixture(select = select)) { body() }

    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun ExamRig.practice() {
        setUpQuiz()
        start()
    }

    /** The question shown is the same after the app was closed. */
    private fun ExamRig.same(step: String) {
        val before = question
        comeBack()
        assertEquals(step, before, question)
    }

    @Test
    fun `AC1 nothing is offered and no file exists before a quiz starts`() = quiz {
        act { open() }
        assertNull(offer)
        act { openQuiz(Fixture.EXAM) }
        assertFalse(roundFile.exists())
        relaunch()
        assertNull(offer)
        assertNull(state.notice)
    }

    @Test
    fun `AC1 a quiz is offered right after Start`() = quiz {
        practice()
        relaunch()
        assertEquals(SavedOffer("quiz", 1, 10, null), offer)
        assertNull(state.notice)
    }

    @Test
    fun `AC1 a mock is offered by its number with the progress and the time left`() = mocks {
        beginMock()
        repeat(11) { next() }
        away(27 * 60_000L + 50_000L)
        flag()
        relaunch()
        assertEquals(SavedOffer("mock exam 1", 12, 70, "1:32:10"), offer)
    }

    @Test
    fun `AC1 AC2 every change of a Practice quiz is still there`() = quiz(select = 2) {
        practice()
        same("start")
        tick(2)
        same("first tick")
        tick(0)
        same("second tick")
        tick(2)
        same("tick removed")
        tick(1)
        check()
        assertTrue(question.explained)
        same("Check")
        next()
        same("Next")
        showAnswer()
        same("Show answer")
        assertEquals(false, question.right)
    }

    @Test
    fun `AC1 AC2 every change of an Exam mode quiz is still there`() = quiz {
        beginExam()
        tick(1)
        same("tick")
        flag()
        same("Flag")
        next()
        same("Next")
        tick(3)
        next()
        previous()
        same("Back")
        assertEquals(2, question.position)
        flag()
        flag()
        same("Remove flag")
        jump(7)
        same("jump")
        assertEquals(7, question.position)
        jump(1)
        assertTrue(question.flagged)
        assertTrue(question.options[1].ticked)
    }

    @Test
    fun `AC2 a continued quiz has the same questions in the same order, with ticks and flags`() {
        for (mock in listOf(false, true)) {
            mocks {
                if (mock) beginMock() else beginExam()
                val total = question.total
                fun walk(): List<ExamScreen.Question> {
                    jump(1)
                    return (1..total).map { question.also { next() } }
                }
                tick(0)
                flag()
                next()
                next()
                tickWrong()
                val before = walk()
                comeBack()
                assertEquals(total, question.position)
                assertEquals(before, walk())
                assertEquals(if (mock) 1 else null, question.mock)
                assertEquals(QuizMode.Exam, question.mode)
            }
        }
    }

    @Test
    fun `AC2 a round left in the overview comes back on the question shown before it`() = quiz {
        beginExam()
        next()
        next()
        val before = question
        act { overview() }
        comeBack()
        assertEquals(before, question)
    }

    @Test
    fun `AC2 a Practice quiz continues to the same result and stores each result once`() = quiz {
        setUpQuiz()
        only(1, 2)
        number("10")
        start()
        val first = question.questionId
        answer(right = true)
        now += 1_000
        comeBack()
        assertEquals(2, question.position)
        now += 1_000
        playQuiz { false }
        assertEquals(1, quizResult.correct)
        assertEquals(10, quizResult.total)
        assertEquals(2, quizResult.domains.size)
        assertEquals(10, storedQuestions().size)
        assertEquals(NOW, storedQuestions().getValue(first).at)
        act { review() }
        assertEquals(10, review.total)
    }

    @Test
    fun `AC2 a continued repeat quiz and a mock taken before keep their kind`() = mocks {
        seed(questions = (1..3).associate { questionId("skill-1-1", it) to false }, mocksTaken = listOf(1, 2))
        repeatQuizSetup()
        start()
        same("repeat quiz")
        assertEquals("true", savedJson().getValue("repeat").jsonPrimitive.content)
        leaveNow()
        beginMock(2)
        same("mock taken before")
        assertTrue(question.mockTaken)
        assertEquals("true", savedJson().getValue("seenBefore").jsonPrimitive.content)
    }

    @Test
    fun `AC2 Continue can be tapped again after every restart of the app`() = quiz {
        beginExam()
        repeat(3) { i ->
            tick(i)
            comeBack()
            assertTrue(question.options[i].ticked)
        }
    }

    @Test
    fun `AC3 one round per exam, the new one replaces the old`() = quiz {
        practice()
        setUpNewQuiz()
        assertEquals(listOf("${Fixture.EXAM}.round.json"), folder.list()!!.filter { "round" in it })
        relaunch()
        assertEquals(1, offer!!.position)
    }

    /** From a running, partly answered quiz to a new one over the saved one. */
    private fun ExamRig.setUpNewQuiz() {
        answer()
        relaunch()
        act { openQuiz(Fixture.EXAM) }
        start()
        discardNow()
        assertEquals(1, question.position)
    }

    @Test
    fun `AC3 each exam has its own saved round`() {
        val content = quizFixture()
        content.exams(Fixture.EXAM, "other-exam")
        content.exam("other-exam", sixDomains())
        val path = "exams/${Fixture.EXAM}/questions/ordinary/skill-1-1.json"
        content.files[path.replace(Fixture.EXAM, "other-exam")] = content.files.getValue(path)
        examTest(content) {
            practice()
            act { back() }
            act { leave() }
            act { openQuiz("other-exam") }
            start()
            assertNull(state.confirmDiscard)
            assertTrue(File(folder, "other-exam.round.json").isFile)
            relaunch()
            assertNull(offer)
            assertNotNull(home.exams.single { it.id == "other-exam" }.saved)
            act { openQuiz(Fixture.EXAM) }
            start()
            assertNull(state.confirmDiscard)
            assertEquals(2, folder.list()!!.count { it.endsWith(".round.json") })
        }
    }

    @Test
    fun `AC3 card rounds are not saved`() = mocks {
        setUp()
        start()
        rate(Rating.Knew)
        turn()
        assertFalse(roundFile.exists())
        relaunch()
        assertNull(offer)
        assertEquals(1, stored().size)
    }

    @Test
    fun `AC7 a round without a time limit stays saved for weeks and through restarts`() = quiz {
        beginExam()
        tick(0)
        val before = question
        restart(off = 30L * 24 * 3_600_000)
        act { open() }
        assertNull(offer!!.timeLeft)
        restart(off = 30L * 24 * 3_600_000)
        act { open() }
        resume()
        assertEquals(before, question)
    }

    @Test
    fun `AC17 the saved file holds ids and places, but no question or answer text`() = mocks {
        beginMock()
        tickRight()
        flag()
        next()
        val text = roundFile.readText()
        for (part in listOf("Scenario", "Choice", "Because of", "What do you do", "platform.claude.com")) {
            assertFalse(part, part in text)
        }
        val json = savedJson()
        assertEquals("1", json.getValue("version").jsonPrimitive.content)
        assertEquals("exam", json.getValue("mode").jsonPrimitive.content)
        assertEquals("1", json.getValue("mock").jsonPrimitive.content)
        assertEquals("false", json.getValue("seenBefore").jsonPrimitive.content)
        assertEquals("false", json.getValue("repeat").jsonPrimitive.content)
        assertEquals(6, json.getValue("domains").jsonArray.size)
        assertEquals("1", json.getValue("index").jsonPrimitive.content)
        assertTrue(json.getValue("optionsHash").jsonPrimitive.content.matches(Regex("[0-9a-f]{64}")))
        val questions = json.getValue("questions").jsonArray.map { it.jsonObject }
        assertEquals(70, questions.size)
        assertEquals("true", questions[0].getValue("flagged").jsonPrimitive.content)
        assertTrue(questions[0].getValue("ticked").jsonArray.isNotEmpty())
        val clock = json.getValue("clock").jsonObject
        assertEquals("7200000", clock.getValue("left").jsonPrimitive.content)
        assertEquals("5000", clock.getValue("elapsed").jsonPrimitive.content)
        assertEquals("$NOW", clock.getValue("at").jsonPrimitive.content)
        assertEquals("7", clock.getValue("boot").jsonPrimitive.content)
        assertTrue(json["ended"].let { it == null || it == JsonNull })
    }

    @Test
    fun `AC17 a Practice quiz without a limit is saved without a clock in the results folder`() = quiz {
        practice()
        assertEquals("practice", savedJson().getValue("mode").jsonPrimitive.content)
        assertTrue(savedJson()["clock"].let { it == null || it == JsonNull })
        assertEquals(listOf("${Fixture.EXAM}.round.json"), folder.list()!!.toList())
    }
}
