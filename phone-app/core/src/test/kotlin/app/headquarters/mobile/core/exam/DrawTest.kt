package app.headquarters.mobile.core.exam

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private val WEIGHTS = listOf(15, 20, 15, 18, 15, 17)

class DrawTest {
    private val exam = fixture(List(6) { 20 }).load()

    private fun of(vararg domains: Int) = domains.map { exam.domains[it - 1] }

    private fun cards(domains: List<Domain>, limit: Map<Int, Int> = emptyMap()) = domains.flatMap { d ->
        val n = d.id.removePrefix("domain-").toInt()
        exam.cards.filter { it.skill.domain.id == d.id }.take(limit[n] ?: 20)
    }

    private fun perDomain(items: List<Card>) = items.groupingBy { domainOf(it.id) }.eachCount().toSortedMap()

    @Test
    fun `AC9 ten items over all six domains follow the weights`() {
        assertEquals(listOf(2, 2, 1, 2, 1, 2), shares(10, WEIGHTS, List(6) { 100 }))
    }

    @Test
    fun `AC9 only the weights of the chosen domains count`() {
        assertEquals(listOf(4, 6), shares(10, listOf(15, 20), listOf(100, 100)))
    }

    @Test
    fun `AC9 a domain with too few is filled up by the others`() {
        assertEquals(listOf(7, 3), shares(10, listOf(15, 20), listOf(100, 3)))
        assertEquals(listOf(0, 10), shares(10, listOf(15, 20), listOf(0, 100)))
    }

    @Test
    fun `AC8 a number above what exists gives all of it`() {
        assertEquals(listOf(2, 3), shares(1_000, listOf(15, 20), listOf(2, 3)))
        assertEquals(listOf(0, 0), shares(5, listOf(15, 20), listOf(0, 0)))
    }

    @Test
    fun `AC9 the shares always add up and never exceed what a domain has`() {
        val random = Random(7)
        repeat(2_000) {
            val room = List(6) { random.nextInt(0, 30) }
            val number = random.nextInt(0, 200)
            val shares = shares(number, WEIGHTS, room)
            assertEquals("$number $room", minOf(number, room.sum()), shares.sum())
            assertTrue("$number $room", shares.indices.all { shares[it] in 0..room[it] })
        }
    }

    @Test
    fun `AC9 a draw takes each domain's share, each item once`() {
        val chosen = of(1, 2)
        val drawn = draw(cards(chosen), chosen, 10, Random(1))
        assertEquals(mapOf(1 to 4, 2 to 6), perDomain(drawn.items))
        assertEquals(10, drawn.items.map { it.id }.toSet().size)
        assertFalse(drawn.filledUp)
    }

    @Test
    fun `AC9 a draw says when other domains filled up`() {
        val chosen = of(1, 2)
        val drawn = draw(cards(chosen, mapOf(2 to 3)), chosen, 10, Random(1))
        assertEquals(mapOf(1 to 7, 2 to 3), perDomain(drawn.items))
        assertTrue(drawn.filledUp)
    }

    @Test
    fun `AC10 the order is random and a seed repeats it`() {
        val chosen = of(1, 2, 3, 4, 5, 6)
        fun ids(seed: Int) = draw(cards(chosen), chosen, 120, Random(seed)).items.map { it.id }
        assertEquals(ids(1), ids(1))
        assertNotEquals(ids(1), ids(2))
        assertEquals(ids(1).toSet(), ids(2).toSet())
        // The domains are mixed, not one block after the other.
        assertNotEquals(ids(1).map(::domainOf).sorted(), ids(1).map(::domainOf))
    }

    @Test
    fun `AC9 items of a lower rank are taken first`() {
        val chosen = of(1)
        val low = setOf("skill-1-1-c004", "skill-1-1-c009", "skill-1-1-c017")
        val drawn = draw(cards(chosen), chosen, 3, Random(3)) { if (it.id in low) 0 else 1 }
        assertEquals(low, drawn.items.map { it.id }.toSet())
    }
}
