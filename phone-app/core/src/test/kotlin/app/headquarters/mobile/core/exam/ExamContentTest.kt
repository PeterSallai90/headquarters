package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExamContentTest {
    private val skill = "skill-1-1"

    private fun small() = fixture(List(6) { 0 })

    @Test
    fun `AC4 an exam has its domains with weights and skills`() {
        val exam = small().load()
        assertEquals(Fixture.EXAM, exam.id)
        assertEquals("Exam test-exam", exam.name)
        assertEquals((1..6).map { "domain-$it" }, exam.domains.map { it.id })
        assertEquals(listOf(15, 20, 15, 18, 15, 17), exam.domains.map { it.weight })
        assertEquals(listOf("skill-2-1", "skill-2-2"), exam.domains[1].skills.map { it.id })
        assertEquals("Name of skill-2-1", exam.domains[1].skills[0].name)
        assertEquals("domain-2", exam.domains[1].skills[0].domain.id)
    }

    @Test
    fun `AC5 a card has an id, a skill, a front, a back and a source`() {
        val f = small()
        f.cards(skill, 2)
        val card = f.load().cards.first { it.id == "skill-1-1-c001" }
        assertEquals(skill, card.skill.id)
        assertEquals("domain-1", card.skill.domain.id)
        assertEquals("Front 1 of skill-1-1?", card.front)
        assertEquals("Back 1 of skill-1-1.\n\nExample: more.", card.back)
        assertEquals(SOURCE, card.source.value)
    }

    @Test
    fun `AC5 a question has a scenario, options with reasons, the number to select and a pool mark`() {
        val f = small()
        f.questionFile(skill, listOf(question(skill, 1)))
        f.questionFile(skill, listOf(question(skill, 101, select = 2)), pool = "mock-1")
        f.questionFile(skill, listOf(question(skill, 201)), pool = "mock-2")
        val all = f.load().questionBank.associateBy { it.id }
        val one = all.getValue("skill-1-1-q001")
        assertEquals(Pool.Ordinary, one.pool)
        assertEquals(1, one.select)
        assertEquals(4, one.options.size)
        assertEquals(listOf(true, false, false, false), one.options.map { it.correct })
        assertEquals("Because of Choice 1.", one.options[0].reason)
        assertEquals("Scenario 1 of skill-1-1. What do you do?", one.scenario)
        assertEquals(skill, one.skill.id)
        assertEquals(SOURCE, one.source.value)
        val two = all.getValue("skill-1-1-q101")
        assertEquals(Pool.Mock(1), two.pool)
        assertEquals(2, two.select)
        assertEquals(5, two.options.size)
        assertEquals(Pool.Mock(2), all.getValue("skill-1-1-q201").pool)
    }

    @Test
    fun `AC16 a missing item file means no items yet`() {
        val exam = small().load()
        assertTrue(exam.cards.isEmpty())
        assertTrue(exam.questionBank.isEmpty())
    }

    @Test
    fun `AC3 a second exam needs new data only`() {
        val f = fixture()
        f.exams(Fixture.EXAM, "second-exam")
        f.exam("second-exam", listOf(FixtureDomain("only", 100, listOf("other-skill"))), "Architect")
        f.cards("other-skill", 1, "second-exam")
        val exams = ExamContent(f).load()
        assertEquals(listOf(Fixture.EXAM, "second-exam"), exams.map { it.id })
        assertEquals("Architect", exams[1].name)
        assertEquals(1, exams[1].cards.size)
    }

    @Test
    fun `AC11 a link to an official host over https is accepted`() {
        for (host in OFFICIAL_HOSTS) {
            assertEquals("https://$host/a/b-c", assertLink("https://$host/a/b-c"))
        }
        assertLink("https://claude.com")
        assertLink(SOURCE)
    }

    @Test
    fun `AC6 the official hosts are kept in one list`() {
        assertEquals(
            setOf(
                "www.anthropic.com",
                "claude.com",
                "platform.claude.com",
                "support.claude.com",
                "code.claude.com",
                "academy.claude.com",
                "privacy.claude.com",
                "trust.anthropic.com",
            ),
            OFFICIAL_HOSTS.toSet(),
        )
    }

    @Test
    fun `AC11 any other link is no SourceLink`() {
        for (bad in listOf(
            "",
            "claude.com/a",
            "http://claude.com/a",
            "ftp://claude.com/a",
            "javascript:alert(1)",
            "intent://claude.com/a",
            "https://example.org/a",
            "https://docs.claude.com/a",
            "https://docs.anthropic.com/a",
            "https://claude.com.example.org/a",
            "https://exampleclaude.com/a",
            "https://user${"@"}claude.com/a",
            "https://claude.com${"@"}example.org/a",
            "https://claude.com:443/a",
            "https://claude.com:8443/a",
            "https://claude.com/a b",
            "https://claude.com\\${"@"}example.org",
            "https://claude.com/a\\b",
            " https://claude.com/a",
            "https://claude.com/a ",
            "https://claude.com/a\nhttps://example.org",
        )) {
            assertNull(bad, SourceLink.of(bad))
        }
    }

    private fun assertLink(text: String): String {
        val link = SourceLink.of(text)
        assertNotNull(text, link)
        return link!!.value
    }
}
