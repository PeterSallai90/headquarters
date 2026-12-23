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
