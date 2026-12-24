package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExamLargeTest {
    /** 1,008 cards and 1,008 questions over 21 skills, some with very long texts. */
    private fun large(): Fixture {
        val f = Fixture()
        val domains = sixDomains(skillsPerDomain = 4).mapIndexed { i, d ->
            FixtureDomain(d.id, d.weight, d.skills.take(if (i < 3) 4 else 3))
        }
        f.exams(Fixture.EXAM)
        f.exam(Fixture.EXAM, domains)
        val long = "A long sentence about the task. ".repeat(100).trim()
        for (skill in domains.flatMap { it.skills }) {
            f.cardFile(skill, (1..48).map { card(skill, it).with("back", str("$long $it $skill")) })
            f.questionFile(skill, (1..48).map { question(skill, it, select = if (it % 5 == 0) 2 else 1) })
        }
        return f
    }

    /** 280 ordinary questions and two mocks of 70: the planned full set. */
    private fun fullSet(): Fixture {
        val f = quizFixture(listOf(47, 47, 47, 47, 46, 46))
        sixDomains().forEachIndexed { i, d ->
            val skill = d.skills.first()
            for (mock in 1..2) {
                val questions = (1..MOCK_COUNTS[mock - 1][i]).map { question(skill, mock * 100 + it) }
                f.questionFile(skill, questions, pool = "mock-$mock")
            }
        }
        return f
    }

    @Test
    fun `AC16 a saved round of 420 questions is offered and continued within 2 seconds, and ticks stay quick`() =
        examTest(fullSet()) {
            seed(mocksTaken = listOf(1, 2))
            setUpQuiz()
            act { useMode(QuizMode.Exam) }
            act { useTimeLimit(TimeLimit.ExamPace) }
            number("420")
            start()
            assertEquals(420, question.total)
            tickRight()

            var begin = System.nanoTime()
            comeBack()
            var millis = (System.nanoTime() - begin) / 1_000_000
            assertEquals(420, question.total)
            assertTrue("opened and continued in $millis ms", millis < 2_000)

            begin = System.nanoTime()
            repeat(20) { tick(it % 4) }
            millis = (System.nanoTime() - begin) / 1_000_000
            // Each of these ticks saves the round.
            assertTrue("20 ticks in $millis ms", millis < 4_000)
            val shown = question
            comeBack()
            assertEquals(shown, question)
        }

    @Test
    fun `AC17 with 1000 cards and 1000 questions the section opens and a round starts within 2 seconds`() {
        val content = large()
        examTest(content) {
            val begin = System.nanoTime()
            setUp()
            start()
            val millis = (System.nanoTime() - begin) / 1_000_000
            assertEquals(1_008, card.total)
            assertTrue("$millis ms", millis < 2_000)
        }
        assertEquals(1_008, content.load().questionBank.size)
    }
}
