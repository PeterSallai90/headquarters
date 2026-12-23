package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Setup and draw of the quiz (#169, criteria 2 to 5). */
class QuizSetupTest {
    private val fillUp = "Some chosen domains have too few questions. The others fill up."

    /** Questions of each domain in the running quiz, domain 1 to 6. */
    private fun ExamRig.perDomain(): List<Int> {
        val ids = playQuiz()
        assertEquals(ids.size, ids.toSet().size)
        return (1..6).map { d -> ids.count { domainOf(it) == d } }
    }

    @Test
    fun `AC2 the setup starts with all 6 domains and 10 questions`() = examTest(quizFixture()) {
        setUpQuiz()
        assertEquals(6, quizSetup.domains.size)
        assertTrue(quizSetup.domains.all { it.ticked })
        assertEquals(10, quizSetup.preset)
        assertEquals(60, quizSetup.available)
        assertEquals(10, quizSetup.roundSize)
        assertNull(quizSetup.note)
        assertTrue(quizSetup.startEnabled)
        start()
        assertEquals(10, question.total)
        assertEquals(1, question.position)
    }

    @Test
    fun `AC2 20 and 40 can be chosen`() = examTest(quizFixture()) {
        setUpQuiz()
        act { usePreset(20) }
        assertEquals(20, quizSetup.preset)
        assertEquals(20, quizSetup.roundSize)
        act { usePreset(40) }
        assertEquals(40, quizSetup.roundSize)
        start()
        assertEquals(40, question.total)
    }

    @Test
    fun `AC2 an own number from 1 can be chosen and only digits count`() = examTest(quizFixture()) {
        setUpQuiz()
        number("1x")
        assertNull(quizSetup.preset)
        assertEquals("1", quizSetup.number)
        assertEquals(1, quizSetup.roundSize)
        assertTrue(quizSetup.startEnabled)
        start()
        assertEquals(1, question.total)
    }

    @Test
    fun `AC2 no number or 0 disables Start with a text`() = examTest(quizFixture()) {
        setUpQuiz()
        for (text in listOf("", "0")) {
            number(text)
            assertFalse(text, quizSetup.startEnabled)
            assertEquals("Enter how many questions you want.", quizSetup.note)
            start()
            assertTrue(screen is ExamScreen.QuizSetup)
        }
    }

    @Test
    fun `AC2 a number above what is available is reduced and the screen says so`() =
        examTest(quizFixture(listOf(2, 1, 1, 1, 0, 0))) {
            setUpQuiz()
            assertEquals(5, quizSetup.roundSize)
            assertEquals("Only 5 questions for this choice. The quiz has 5.", quizSetup.note)
            number("9999")
            assertEquals("Only 5 questions for this choice. The quiz has 5.", quizSetup.note)
            start()
            assertEquals(5, question.total)
        }

    @Test
    fun `AC2 with one question available the text is singular`() = examTest(quizFixture(listOf(1, 0, 0, 0, 0, 0))) {
        setUpQuiz()
        assertEquals("Only 1 question for this choice. The quiz has 1.", quizSetup.note)
    }

    @Test
    fun `AC2 with no domain ticked Start is disabled with a text`() = examTest(quizFixture()) {
        setUpQuiz()
        only()
        assertEquals(0, quizSetup.available)
        assertFalse(quizSetup.startEnabled)
        assertEquals("Tick at least one domain.", quizSetup.note)
    }

    @Test
    fun `AC2 with no question available Start is disabled with a text`() = examTest(fixture()) {
        setUpQuiz()
        assertEquals(0, quizSetup.available)
        assertFalse(quizSetup.startEnabled)
        assertEquals("No question available for this choice.", quizSetup.note)
        start()
        assertTrue(screen is ExamScreen.QuizSetup)
    }

    @Test
    fun `AC3 only ordinary questions are drawn`() {
        val content = quizFixture(listOf(3, 0, 0, 0, 0, 0))
        content.questionFile("skill-2-1", (101..103).map { question("skill-2-1", it) }, pool = "mock-1")
        content.questionFile("skill-3-1", (201..203).map { question("skill-3-1", it) }, pool = "mock-2")
        examTest(content) {
            setUpQuiz()
            assertEquals(3, quizSetup.available)
            start()
            assertEquals(listOf(3, 0, 0, 0, 0, 0), perDomain())
        }
    }

    @Test
    fun `AC3 the questions of a mock that was taken are drawn too, the others not`() {
        val content = quizFixture(listOf(3, 0, 0, 0, 0, 0))
        content.questionFile("skill-2-1", (101..103).map { question("skill-2-1", it) }, pool = "mock-1")
        content.questionFile("skill-3-1", (201..203).map { question("skill-3-1", it) }, pool = "mock-2")
        examTest(content) {
            folder.mkdirs()
            file.writeText("""{"version":1,"mocksTaken":{"1":$NOW}}""")
            setUpQuiz()
            assertEquals(6, quizSetup.available)
            start()
            assertEquals(listOf(3, 3, 0, 0, 0, 0), perDomain())
        }
    }

    @Test
    fun `AC4 the draw follows the domain weights and the total is exact`() {
        val cases = mapOf(
            10 to listOf(2, 2, 1, 2, 1, 2),
            20 to listOf(3, 4, 3, 4, 3, 3),
            40 to listOf(6, 8, 6, 7, 6, 7),
        )
        for ((asked, expected) in cases) {
            examTest(quizFixture()) {
                setUpQuiz()
                act { usePreset(asked) }
                start()
                assertEquals("$asked", expected, perDomain())
            }
        }
    }

    @Test
    fun `AC4 several chosen domains share the number by their weights`() = examTest(quizFixture()) {
        setUpQuiz()
        only(1, 2)
        assertNull(quizSetup.note)
        start()
        assertEquals(listOf(4, 6, 0, 0, 0, 0), perDomain())
    }

    @Test
    fun `AC4 a domain with too few is filled up by the others and the screen says so`() =
        examTest(quizFixture(listOf(20, 3, 0, 0, 0, 0))) {
            setUpQuiz()
            only(1, 2)
            assertEquals(fillUp, quizSetup.note)
            assertTrue(quizSetup.startEnabled)
            start()
            assertEquals(listOf(7, 3, 0, 0, 0, 0), perDomain())
        }

    @Test
    fun `AC4 within a domain questions not answered before come first`() {
        for (seed in 1..5) {
            examTest(quizFixture(listOf(20, 0, 0, 0, 0, 0)), seed) {
                setUpQuiz()
                start()
                // Right or wrong: both count as answered.
                val first = playQuiz { it.last().digitToInt() % 2 == 0 }
                act { done() }
                setUpQuiz()
                start()
                assertEquals("seed $seed", emptySet<String>(), playQuiz().toSet() intersect first.toSet())
            }
        }
    }

    @Test
    fun `AC4 with too few new questions the answered ones complete the quiz`() =
        examTest(quizFixture(listOf(12, 0, 0, 0, 0, 0))) {
            setUpQuiz()
            start()
            val first = playQuiz()
            act { done() }
            setUpQuiz()
            start()
            val second = playQuiz()
            assertEquals(10, second.size)
            assertEquals(2, (second.toSet() - first.toSet()).size)
        }

    @Test
    fun `AC5 questions and answer options are shuffled`() {
        val questions = mutableSetOf<List<String>>()
        val options = mutableSetOf<List<String>>()
        for (seed in 1..10) {
            examTest(quizFixture(listOf(10, 0, 0, 0, 0, 0)), seed) {
                setUpQuiz()
                start()
                assertEquals((1..4).map { "Choice $it" }.toSet(), question.options.map { it.text }.toSet())
                options += question.options.map { it.text }
                questions += playQuiz()
            }
        }
        assertTrue("questions are not shuffled", questions.size > 1)
        assertTrue("options are not shuffled", options.size > 1)
    }

    @Test
    fun `AC5 each question states how many to select`() {
        for (select in 1..2) {
            examTest(quizFixture(select = select)) {
                setUpQuiz()
                start()
                assertEquals(select, question.select)
                assertEquals(if (select == 1) 4 else 5, question.options.size)
            }
        }
    }

    @Test
    fun `AC5 no more than the stated number can be ticked`() {
        for (select in 1..2) {
            examTest(quizFixture(select = select)) {
                setUpQuiz()
                start()
                question.options.indices.forEach { tick(it) }
                assertEquals(select, question.options.count { it.ticked })
                tick(question.options.indexOfFirst { it.ticked })
                assertEquals(select - 1, question.options.count { it.ticked })
            }
        }
    }

    @Test
    fun `AC2 each opening of the setup starts fresh`() = examTest(quizFixture()) {
        setUpQuiz()
        only(1)
        act { usePreset(40) }
        act { back() }
        assertTrue(screen is ExamScreen.Home)
        setUpQuiz()
        assertEquals(10, quizSetup.preset)
        assertNotEquals(10, quizSetup.available)
        assertTrue(quizSetup.domains.all { it.ticked })
    }
}
