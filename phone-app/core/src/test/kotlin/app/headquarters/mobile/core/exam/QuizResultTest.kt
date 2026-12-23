package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Result and review of a quiz (#169, criterion 9). */
class QuizResultTest {
    private fun ExamRig.begin(vararg domains: Int) {
        setUpQuiz()
        if (domains.isNotEmpty()) only(*domains)
        start()
    }

    @Test
    fun `AC9 the result shows correct of total and the percentage`() = examTest(quizFixture()) {
        begin()
        var n = 0
        playQuiz { n++ < 7 }
        assertEquals(10, quizResult.total)
        assertEquals(7, quizResult.correct)
        assertEquals(70, quizResult.percent)
    }

    @Test
    fun `AC9 with several domains each has its own result`() = examTest(quizFixture()) {
        begin(1, 2)
        playQuiz { domainOf(it) == 1 }
        assertEquals(
            listOf(DomainScore("Name of domain-1", 4, 4, 100), DomainScore("Name of domain-2", 0, 6, 0)),
            quizResult.domains,
        )
        assertEquals(listOf(SkillResult("Name of skill-2-1", 0, 6)), quizResult.weakSkills)
    }

    @Test
    fun `AC9 weak skills are under 70 percent, and they are shown with one domain too`() =
        examTest(quizFixture(listOf(3, 0, 0, 0, 0, 0))) {
            begin(1)
            var n = 0
            playQuiz { n++ < 2 }
            assertEquals(emptyList<DomainScore>(), quizResult.domains)
            assertEquals(listOf(SkillResult("Name of skill-1-1", 2, 3)), quizResult.weakSkills)
            assertEquals(67, quizResult.percent)
        }

    @Test
    fun `AC9 exactly 70 percent is not weak`() = examTest(quizFixture(listOf(10, 0, 0, 0, 0, 0))) {
        begin(1)
        var n = 0
        playQuiz { n++ < 7 }
        assertTrue(quizResult.weakSkills.isEmpty())
    }

    @Test
    fun `AC9 every question can be reviewed with the owner's answer and the explanation`() =
        examTest(quizFixture(select = 2)) {
            begin()
            val ids = mutableListOf<String>()
            val shownOrder = mutableListOf<List<String>>()
            val ticked = mutableListOf<List<Boolean>>()
            while (screen is ExamScreen.Question) {
                ids += question.questionId
                shownOrder += question.options.map { it.text }
                when (ids.size) {
                    1 -> { tickRight(); check() }
                    2 -> { tickWrong(); check() }
                    else -> showAnswer()
                }
                ticked += question.options.map { it.ticked }
                next()
            }
            act { review() }
            val reviewed = review.questions
            assertEquals(ids, reviewed.map { it.questionId })
            assertEquals(shownOrder, reviewed.map { q -> q.options.map { it.text } })
            assertEquals(ticked, reviewed.map { q -> q.options.map { it.ticked } })
            assertEquals(listOf(true) + List(9) { false }, reviewed.map { it.right })
            for (q in reviewed) {
                assertTrue(q.scenario.startsWith("Scenario "))
                assertEquals(SOURCE, q.source.value)
                for (option in q.options) {
                    assertEquals(option.text in setOf("Choice 1", "Choice 2"), option.correct)
                    assertEquals("Because of ${option.text}.", option.reason)
                }
            }
        }

    @Test
    fun `AC9 back from the review returns to the result and Done goes home`() = examTest(quizFixture()) {
        begin()
        playQuiz()
        val result = quizResult
        act { review() }
        act { back() }
        assertEquals(result, quizResult)
        act { review() }
        act { done() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC12 a quiz of all 1008 available questions starts within 2 seconds`() {
        val content = quizFixture(List(6) { 168 })
        examTest(content) {
            val begin = System.nanoTime()
            setUpQuiz()
            number("9999")
            start()
            val millis = (System.nanoTime() - begin) / 1_000_000
            assertEquals(1_008, question.total)
            assertTrue("$millis ms", millis < 2_000)
        }
    }
}
