package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Result and review after an Exam mode quiz (#170, criterion 7). */
class QuizExamResultTest {
    /** Answers the first three of ten questions rightly and finishes. */
    private fun ExamRig.threeRight(): List<String> {
        val ids = (1..10).map { n ->
            val id = question.questionId
            if (n <= 3) tickRight() else if (n == 4) tickWrong()
            next()
            id
        }
        finish()
        return ids
    }

    @Test
    fun `AC7 the result has the total, the domains and the weak skills`() = examTest(quizFixture()) {
        setUpQuiz()
        act { useMode(QuizMode.Exam) }
        only(1, 2)
        start()
        repeat(10) {
            if (domainOf(question.questionId) == 1) tickRight()
            next()
        }
        finish()
        assertEquals(4, quizResult.correct)
        assertEquals(10, quizResult.total)
        assertEquals(40, quizResult.percent)
        assertEquals(
            listOf(DomainScore("Name of domain-1", 4, 4, 100), DomainScore("Name of domain-2", 0, 6, 0)),
            quizResult.domains,
        )
        assertEquals(listOf(SkillResult("Name of skill-2-1", 0, 6)), quizResult.weakSkills)
    }

    @Test
    fun `AC7 weak skills are shown with one domain too`() = examTest(quizFixture(listOf(3, 0, 0, 0, 0, 0))) {
        beginExam()
        finish()
        assertEquals(listOf(SkillResult("Name of skill-1-1", 0, 3)), quizResult.weakSkills)
    }

    @Test
    fun `AC7 the review shows every question with the answer, the reasons and the source`() =
        examTest(quizFixture()) {
            beginExam()
            val ids = threeRight()
            act { review() }
            assertFalse(review.onlyWrong)
            assertEquals(10, review.total)
            assertEquals(ids, review.questions.map { it.questionId })
            assertEquals((1..10).toList(), review.questions.map { it.position })
            assertEquals(List(3) { true } + List(7) { false }, review.questions.map { it.right })
            assertEquals(List(4) { 1 } + List(6) { 0 }, review.questions.map { q -> q.options.count { it.ticked } })
            for (q in review.questions) {
                assertEquals(SOURCE, q.source.value)
                for (option in q.options) {
                    assertEquals(option.text == "Choice 1", option.correct)
                    assertEquals("Because of ${option.text}.", option.reason)
                }
            }
        }

    @Test
    fun `AC7 a filter shows only the wrong ones with their numbers, and all again`() = examTest(quizFixture()) {
        beginExam()
        val ids = threeRight()
        act { review() }
        val all = review.questions
        act { showOnlyWrong(true) }
        assertTrue(review.onlyWrong)
        assertEquals(ids.drop(3), review.questions.map { it.questionId })
        assertEquals((4..10).toList(), review.questions.map { it.position })
        assertEquals(10, review.total)
        act { showOnlyWrong(false) }
        assertEquals(all, review.questions)
    }

    @Test
    fun `AC7 with everything right the filtered review is empty`() = examTest(quizFixture()) {
        beginExam()
        repeat(10) {
            tickRight()
            next()
        }
        finish()
        act { review() }
        act { showOnlyWrong(true) }
        assertEquals(emptyList<ReviewedQuestion>(), review.questions)
        act { back() }
        assertEquals(10, quizResult.correct)
        act { review() }
        assertFalse(review.onlyWrong)
        assertEquals(10, review.questions.size)
    }

    @Test
    fun `AC7 the result after a time-out still says so after the review`() = examTest(quizFixture()) {
        beginExam(1)
        pass(60_000)
        act { review() }
        assertEquals(10, review.questions.size)
        assertTrue(review.questions.all { it.checkedInTime })
        act { back() }
        assertTrue(quizResult.timeRanOut)
        act { done() }
        assertTrue(screen is ExamScreen.Home)
    }
}
