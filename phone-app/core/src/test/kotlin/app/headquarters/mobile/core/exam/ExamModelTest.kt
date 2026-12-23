package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NO_CARDS = "No cards for this choice yet"

class ExamModelTest {
    @Test
    fun `AC2 the section lists each exam by name`() = examTest {
        act { open() }
        val home = screen as ExamScreen.Home
        assertEquals(listOf(Fixture.EXAM to "Exam test-exam"), home.exams.map { it.id to it.name })
        assertNull(state.notice)
    }

    @Test
    fun `AC3 two exams give two entries`() {
        val f = fixture()
        f.exams(Fixture.EXAM, "second-exam")
        f.exam("second-exam", listOf(FixtureDomain("only", 100, listOf("other-skill"))), "Architect")
        examTest(f) {
            act { open() }
            assertEquals(listOf("Exam test-exam", "Architect"), (screen as ExamScreen.Home).exams.map { it.name })
        }
    }

    @Test
    fun `AC16 the content is read at the first opening only, not at start`() = examTest {
        assertEquals(0, content.opened)
        act { open() }
        val read = content.opened
        assertTrue(read > 0)
        act { open() }
        assertEquals(read, content.opened)
    }

    @Test
    fun `AC16 unreadable content says it could not be loaded, and the next opening tries again`() {
        val f = fixture()
        val good = f.files.getValue("exams/exams.json")
        f.files["exams/exams.json"] = "{"
        examTest(f) {
            act { open() }
            assertTrue((screen as ExamScreen.Failed).text.contains("could not be loaded"))
            content.files["exams/exams.json"] = good
            act { open() }
            assertTrue(screen is ExamScreen.Home)
        }
    }

    @Test
    fun `AC8 all six domains are ticked and all cards chosen at the start`() = examTest {
        setUp()
        assertEquals((1..6).map { "domain-$it" }, setup.domains.map { it.id })
        assertEquals("Name of domain-1", setup.domains[0].name)
        assertTrue(setup.domains.all { it.ticked })
        assertTrue(setup.allCards)
        assertEquals(18, setup.available)
        assertEquals(18, setup.roundSize)
        assertNull(setup.note)
        assertTrue(setup.startEnabled)
    }

    @Test
    fun `AC8 without a domain Start is disabled and a text says why`() = examTest {
        setUp()
        only()
        assertFalse(setup.startEnabled)
        assertNotNull(setup.note)
        start()
        assertTrue(screen is ExamScreen.Setup)
        act { toggleDomain("domain-4") }
        assertTrue(setup.startEnabled)
        assertEquals(3, setup.roundSize)
    }

    @Test
    fun `AC8 a new setup has all domains ticked again`() = examTest {
        setUp()
        only(2)
        act { back() }
        assertTrue(screen is ExamScreen.Home)
        act { openCards(Fixture.EXAM) }
        assertTrue(setup.domains.all { it.ticked })
    }

    @Test
    fun `AC8 a smaller number is the size of the round`() = examTest {
        setUp()
        number("5")
        assertFalse(setup.allCards)
        assertEquals("5", setup.number)
        assertEquals(5, setup.roundSize)
        assertNull(setup.note)
        start()
        assertEquals(5, card.total)
        assertEquals(5, play().toSet().size)
        assertEquals(5, result.total)
    }

    @Test
    fun `AC8 a number above what exists is reduced and the screen says so`() = examTest(fixture(List(6) { 2 })) {
        setUp()
        number("9999")
        assertEquals(12, setup.available)
        assertEquals(12, setup.roundSize)
        assertEquals("Only 12 cards for this choice. The round has 12.", setup.note)
        assertTrue(setup.startEnabled)
        start()
        assertEquals(12, card.total)
    }

    @Test
    fun `AC8 the number is digits only and at most four`() = examTest {
        setUp()
        number("1a2 -.")
        assertEquals("12", setup.number)
        act { setNumber("123456") }
        assertEquals("1234", setup.number)
    }

    @Test
    fun `AC8 no number or zero disables Start with a reason`() = examTest {
        setUp()
        for (text in listOf("", "0", "0000")) {
            number(text)
            assertFalse(text, setup.startEnabled)
            assertNotNull(text, setup.note)
            start()
            assertTrue(screen is ExamScreen.Setup)
        }
        act { useAll() }
        assertTrue(setup.startEnabled)
        assertEquals(18, setup.roundSize)
    }

    @Test
    fun `AC16 no card for the choice disables Start with a reason`() = examTest(fixture(listOf(0, 3, 3, 3, 3, 3))) {
        setUp()
        only(1)
        assertEquals(0, setup.available)
        assertFalse(setup.startEnabled)
        assertEquals(NO_CARDS, setup.note)
        start()
        assertTrue(screen is ExamScreen.Setup)
    }

    @Test
    fun `AC16 an exam without cards disables Start`() = examTest(fixture(List(6) { 0 })) {
        setUp()
        assertFalse(setup.startEnabled)
        assertEquals(NO_CARDS, setup.note)
    }

    @Test
    fun `AC9 a smaller number is drawn by the weights of the chosen domains`() =
        examTest(fixture(List(6) { 20 })) {
            setUp()
            only(1, 2)
            number("10")
            start()
            assertEquals(mapOf(1 to 4, 2 to 6), play().groupingBy(::domainOf).eachCount())
        }

    @Test
    fun `AC9 the other domains fill up for one that has too few`() = examTest(fixture(listOf(20, 3, 0, 0, 0, 0))) {
        setUp()
        only(1, 2)
        number("10")
        start()
        assertEquals(mapOf(1 to 7, 2 to 3), play().groupingBy(::domainOf).eachCount())
    }

    @Test
    fun `AC10 cards come in random order, each once`() {
        fun order(seed: Int): List<String> {
            var seen = emptyList<String>()
            examTest(fixture(List(6) { 5 }), seed) {
                setUp()
                start()
                seen = play()
            }
            return seen
        }
        val one = order(1)
        assertEquals(30, one.toSet().size)
        assertNotEquals(one, order(2))
        assertNotEquals(one.sorted(), one)
    }

    @Test
    fun `AC10 the front is shown, a tap turns the card with skill and source, and turns it back`() = examTest {
        setUp()
        only(1)
        start()
        val id = card.cardId
        val n = id.takeLast(3).toInt()
        assertEquals(1, card.position)
        assertEquals(3, card.total)
        assertFalse(card.turned)
        assertEquals("Front $n of skill-1-1?", card.front)
        turn()
        assertTrue(card.turned)
        assertEquals(id, card.cardId)
        assertEquals("Back $n of skill-1-1.\n\nExample: more.", card.back)
        assertEquals("Name of skill-1-1", card.skill)
        assertEquals(SOURCE, card.source.value)
        turn()
        assertFalse(card.turned)
        assertEquals(id, card.cardId)
    }

    @Test
    fun `AC10 a rating is stored and the next card shows its front`() = examTest {
        setUp()
        start()
        val first = card.cardId
        rate(Rating.Unsure)
        assertNotEquals(first, card.cardId)
        assertEquals(2, card.position)
        assertFalse(card.turned)
        val stored = stored().getValue(first)
        assertEquals(Rating.Unsure, stored.rating)
        assertEquals(NOW, stored.at)
        assertEquals(1, stored().size)
    }

    @Test
    fun `AC10 a rating before the card is turned is ignored`() = examTest {
        setUp()
        start()
        val first = card.cardId
        act { rate(first, Rating.Knew) }
        assertEquals(first, card.cardId)
        assertTrue(stored().isEmpty())
    }

    @Test
    fun `AC10 a double tap never rates the next card`() = examTest {
        setUp()
        start()
        val first = card.cardId
        turn()
        act {
            rate(first, Rating.Knew)
            rate(first, Rating.DidntKnow)
        }
        assertEquals(2, card.position)
        val second = card.cardId
        turn()
        act { rate(first, Rating.DidntKnow) }
        assertEquals(second, card.cardId)
        assertEquals(Rating.Knew, stored().getValue(first).rating)
        assertEquals(setOf(first), stored().keys)
    }

    @Test
    fun `AC13 opening the section again keeps the round, the card and its side`() = examTest {
        setUp()
        start()
        rate(Rating.Knew)
        turn()
        val before = card
        act { open() }
        assertEquals(before.cardId, card.cardId)
        assertEquals(2, card.position)
        assertTrue(card.turned)
    }

    @Test
    fun `AC13 leaving a round asks first, and Keep going stays`() = examTest {
        setUp()
        start()
        turn()
        val id = card.cardId
        act { back() }
        assertTrue(state.confirmLeave)
        assertEquals(id, card.cardId)
        act { keepGoing() }
        assertFalse(state.confirmLeave)
        assertEquals(id, card.cardId)
        assertTrue(card.turned)
    }

    @Test
    fun `AC13 after leaving the given ratings stay stored`() = examTest {
        setUp()
        start()
        val first = card.cardId
        rate(Rating.Knew)
        act { back() }
        act { leave() }
        assertTrue(screen is ExamScreen.Home)
        assertFalse(state.confirmLeave)
        assertEquals(Rating.Knew, stored().getValue(first).rating)
    }

    @Test
    fun `AC12 Done closes the result`() = examTest {
        setUp()
        start()
        play()
        act { done() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC14 a later rating of a card replaces the earlier one`() = examTest {
        setUp()
        start()
        play { Rating.DidntKnow }
        act { done() }
        act { openCards(Fixture.EXAM) }
        now += 1_000
        start()
        play { Rating.Knew }
        assertEquals(18, stored().size)
        assertTrue(stored().values.all { it.rating == Rating.Knew && it.at == NOW + 1_000 })
    }

    @Test
    fun `AC16 an unreadable results file is reported and the section starts empty`() = examTest {
        folder.mkdirs()
        file.writeText("not json")
        setUp()
        assertTrue(state.notice.orEmpty(), state.notice.orEmpty().contains("could not be read"))
        start()
        rate(Rating.Knew)
        assertEquals(1, stored().size)
    }

    @Test
    fun `AC16 a rating that cannot be stored is reported and the round goes on`() = examTest {
        // A file where the folder should be: nothing can be written into it.
        folder.writeText("in the way")
        setUp()
        start()
        rate(Rating.Knew)
        assertEquals("This result could not be stored.", state.notice)
        assertEquals(2, card.position)
        play()
        assertEquals(18, result.total)
    }

    @Test
    fun `AC16 the could not be stored text goes away after the next successful store`() = examTest {
        folder.writeText("in the way")
        setUp()
        start()
        rate(Rating.Knew)
        assertEquals("This result could not be stored.", state.notice)
        assertTrue(folder.delete())
        val second = card.cardId
        rate(Rating.Knew)
        assertEquals(setOf(second), stored().keys)
        assertNull(state.notice)
    }
}
