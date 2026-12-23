package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExamResultTest {
    private fun List<RatingRow>.rows() = map { Triple(it.rating, it.count, it.percent) }

    private fun row(rating: Rating, count: Int, percent: Int) = Triple(rating, count, percent)

    private fun cardNumber(cardId: String) = cardId.takeLast(3).toInt()

    @Test
    fun `AC12 the result has number and percentage of each rating`() = examTest {
        setUp()
        only(1)
        start()
        play { if (cardNumber(it) <= 2) Rating.Knew else Rating.Unsure }
        assertEquals(3, result.total)
        assertEquals(
            listOf(row(Rating.Knew, 2, 67), row(Rating.Unsure, 1, 33), row(Rating.DidntKnow, 0, 0)),
            result.ratings.rows(),
        )
    }

    @Test
    fun `AC12 a half percent is rounded up`() = examTest(fixture(listOf(8, 0, 0, 0, 0, 0))) {
        setUp()
        only(1)
        start()
        play { if (cardNumber(it) == 1) Rating.Knew else Rating.DidntKnow }
        assertEquals(listOf(13, 0, 88), result.ratings.map { it.percent })
    }

    @Test
    fun `AC12 with one domain chosen there is no result per domain`() = examTest {
        setUp()
        only(3)
        start()
        play()
        assertTrue(result.domains.isEmpty())
    }

    @Test
    fun `AC12 with one domain chosen the weak skills are still shown`() = examTest {
        setUp()
        only(3)
        start()
        play { Rating.DidntKnow }
        assertEquals(
            listOf(Triple("Name of skill-3-1", 0, 3)),
            result.weakSkills.map { Triple(it.name, it.known, it.total) },
        )
    }

    @Test
    fun `AC12 with several domains the result is also given per domain, in exam order`() = examTest {
        setUp()
        only(1, 2)
        start()
        play { if (domainOf(it) == 1) Rating.Knew else Rating.DidntKnow }
        assertEquals(listOf("Name of domain-1", "Name of domain-2"), result.domains.map { it.name })
        assertEquals(
            listOf(row(Rating.Knew, 3, 100), row(Rating.Unsure, 0, 0), row(Rating.DidntKnow, 0, 0)),
            result.domains[0].ratings.rows(),
        )
        assertEquals(
            listOf(row(Rating.Knew, 0, 0), row(Rating.Unsure, 0, 0), row(Rating.DidntKnow, 3, 100)),
            result.domains[1].ratings.rows(),
        )
    }

    @Test
    fun `AC12 a chosen domain without a card in the round is left out`() = examTest(fixture(listOf(3, 3, 0, 0, 0, 0))) {
        setUp()
        only(1, 2, 3)
        start()
        play()
        assertEquals(listOf("Name of domain-1", "Name of domain-2"), result.domains.map { it.name })
    }

    @Test
    fun `AC12 a skill below 70 percent Knew it is weak, weakest first, each with x of y`() {
        // 7 of 10 (not weak), 2 of 3 (weak), 0 of 2, 1 of 3 and 0 of 1.
        val f = fixture(listOf(10, 3, 2, 3, 1, 0))
        val knew = mapOf(1 to 7, 2 to 2, 3 to 0, 4 to 1, 5 to 0)
        examTest(f) {
            setUp()
            start()
            play { if (cardNumber(it) <= knew.getValue(domainOf(it))) Rating.Knew else Rating.Unsure }
            assertEquals(
                listOf(
                    Triple("Name of skill-3-1", 0, 2),
                    Triple("Name of skill-5-1", 0, 1),
                    Triple("Name of skill-4-1", 1, 3),
                    Triple("Name of skill-2-1", 2, 3),
                ),
                result.weakSkills.map { Triple(it.name, it.known, it.total) },
            )
        }
    }

    @Test
    fun `AC12 when all is known there is no weak skill`() = examTest {
        setUp()
        start()
        play()
        assertTrue(result.weakSkills.isEmpty())
    }
}
