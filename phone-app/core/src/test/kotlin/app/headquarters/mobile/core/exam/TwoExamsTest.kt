package app.headquarters.mobile.core.exam

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SECOND = "second-exam"

private val secondDomains = listOf(
    FixtureDomain("second-a", 60, listOf("other-a")),
    FixtureDomain("second-b", 40, listOf("other-b")),
)

/** Two exams side by side (#178, criteria 4 and 6). The second has cards only, as after part 1. */
class TwoExamsTest {
    private fun addSecond(f: Fixture) {
        f.exams(Fixture.EXAM, SECOND)
        f.exam(SECOND, secondDomains, "Second exam")
        f.cards("other-a", 3, SECOND)
        f.cards("other-b", 2, SECOND)
    }

    /** The second exam also has ordinary questions, so that it can have results and a saved round. */
    private fun addSecondQuestions(f: Fixture) {
        for (skill in listOf("other-a", "other-b")) {
            f.files["exams/$SECOND/questions/ordinary/$skill.json"] = obj(
                "skill" to str(skill),
                "pool" to str("ordinary"),
                "questions" to arr((1..10).map { question(skill, it) }),
            ).toString()
        }
    }

    private fun cardsOnly() = mockFixture().also { addSecond(it) }

    private fun both() = cardsOnly().also { addSecondQuestions(it) }

    private fun ExamRig.fileOf(exam: String, kind: String = "") = File(folder, "$exam$kind.json")

    /** Every stored file of the first exam and its text. */
    private fun ExamRig.firstFiles() = folder.listFiles().orEmpty()
        .filter { it.name.startsWith(Fixture.EXAM) }
        .associate { it.name to it.readText() }

    private fun ExamRig.savedOf(exam: String) = home.exams.single { it.id == exam }.saved

    private fun ExamRig.quizOfSecond() {
        toHome()
        act { openQuiz(SECOND) }
        start()
    }

    /** A finished quiz, a taken mock, a rated card and a saved round of the first exam. */
    private fun ExamRig.useTheFirst() {
        setUpQuiz()
        start()
        playQuiz { false }
        // The history holds one round per end time.
        away(60_000)
        beginMock()
        finish()
        toHome()
        setUp()
        start()
        rate(Rating.Unsure)
        leaveNow()
        beginExam()
        tick(0)
        relaunch()
    }

    @Test
    fun `AC4 both exams can have a saved round at once, each under its own heading`() = examTest(both()) {
        beginExam()
        relaunch()
        quizOfSecond()
        assertNull(state.confirmDiscard)
        relaunch()
        assertNotNull(savedOf(Fixture.EXAM))
        assertNotNull(savedOf(SECOND))
        assertTrue(fileOf(Fixture.EXAM, ".round").isFile)
        assertTrue(fileOf(SECOND, ".round").isFile)
    }

    @Test
    fun `AC4 starting, finishing and discarding a round of one exam changes nothing of the other`() =
        examTest(both()) {
            useTheFirst()
            val before = firstFiles()
            val offered = offer
            quizOfSecond()
            playQuiz { false }
            quizOfSecond()
            relaunch()
            act { askDiscard(SECOND) }
            discardNow()
            assertNull(savedOf(SECOND))
            assertEquals(offered, offer)
            assertEquals(before, firstFiles())
        }

    @Test
    fun `AC4 results, mistakes, mocks taken and history are per exam`() = examTest(both()) {
        useTheFirst()
        act { openRepeat(SECOND) }
        assertEquals(0 to 0, repeatChoice.quiz.count to repeatChoice.cards.count)
        act { done() }
        act { openHistory(SECOND) }
        val history = screen as ExamScreen.History
        assertEquals(NO_HISTORY, history.note)
        act { back() }
        quizOfSecond()
        playQuiz()
        assertTrue(fileOf(SECOND).isFile)
        assertTrue(ResultStore(folder).load(SECOND).mocksTaken.isEmpty())
        assertTrue(ResultStore(folder).load(SECOND).questions.keys.all { it.startsWith("other-") })
        assertTrue(ResultStore(folder).load(Fixture.EXAM).questions.keys.none { it.startsWith("other-") })
        assertEquals(1, HistoryStore(folder).load(SECOND).rounds.size)
        assertEquals(2, HistoryStore(folder).load(Fixture.EXAM).rounds.size)
    }

    @Test
    fun `AC4 after an update that adds the second exam the first keeps everything`() {
        val content = mockFixture()
        examTest(content) {
            useTheFirst()
            val before = firstFiles()
            val offered = offer
            val mistakes = missCounts()
            addSecond(content)
            relaunch()
            assertEquals(listOf(Fixture.EXAM, SECOND), home.exams.map { it.id })
            assertNull(state.notice)
            assertEquals(offered, offer)
            assertNull(savedOf(SECOND))
            assertEquals(before, firstFiles())
            assertEquals(mistakes, missCounts())
            assertEquals(setOf("1"), mocksTaken().keys)
        }
    }

    @Test
    fun `AC6 an exam with cards only says that there is no question, mock, mistake or history`() =
        examTest(cardsOnly()) {
            act { open() }
            act { openQuiz(SECOND) }
            assertEquals("No question available for this choice.", quizSetup.note)
            assertFalse(quizSetup.startEnabled)
            act { done() }
            act { openMock(SECOND) }
            assertEquals("No mock exam yet.", mockSetup.note)
            assertTrue(mockSetup.offers.isEmpty())
            act { done() }
            act { openRepeat(SECOND) }
            assertEquals("No mistakes to repeat", repeatChoice.quiz.note)
            assertEquals("No mistakes to repeat", repeatChoice.cards.note)
            act { done() }
            act { openHistory(SECOND) }
            assertEquals(NO_HISTORY, (screen as ExamScreen.History).note)
        }

    @Test
    fun `AC6 Cards of that exam works and Repeat my mistakes offers the missed cards only`() =
        examTest(cardsOnly()) {
            act { open() }
            act { openCards(SECOND) }
            assertEquals(5, setup.available)
            start()
            var rated = 0
            play { if (rated++ == 0) Rating.DidntKnow else Rating.Knew }
            act { done() }
            act { openRepeat(SECOND) }
            assertEquals(0 to 1, repeatChoice.quiz.count to repeatChoice.cards.count)
        }

    @Test
    fun `AC6 the first exam is not affected by the empty one`() = examTest(cardsOnly()) {
        setUpQuiz()
        assertTrue(quizSetup.startEnabled)
        assertEquals(60, quizSetup.available)
        setUpMock()
        assertEquals(listOf(1), mockSetup.offers.map { it.number })
    }
}
