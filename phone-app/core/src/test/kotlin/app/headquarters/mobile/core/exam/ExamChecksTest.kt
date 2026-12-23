package app.headquarters.mobile.core.exam

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** AC5 and AC6: content with one mistake does not load. Each case starts from content that does. */
class ExamChecksTest {
    private val skill = "skill-1-1"

    private fun valid(): Fixture {
        val f = fixture(List(6) { 1 })
        f.questionFile(skill, listOf(question(skill, 1), question(skill, 2, select = 2)))
        return f
    }

    private fun rejected(what: String, change: Fixture.() -> Unit) {
        val f = valid()
        assertTrue("the unchanged content loads", runCatching { f.load() }.isSuccess)
        f.change()
        assertTrue("accepted: $what", runCatching { f.load() }.isFailure)
    }

    private fun rejectedCard(what: String, change: (JsonObject) -> JsonObject) =
        rejected(what) { cardFile(skill, listOf(change(card(skill, 1)))) }

    private fun rejectedQuestion(what: String, select: Int = 1, change: (JsonObject) -> JsonObject) =
        rejected(what) { questionFile(skill, listOf(change(question(skill, 1, select)))) }

    private fun options(correct: Int, count: Int) = arr((1..count).map { option("Choice $it", it <= correct) })

    @Test
    fun `AC6 content without a mistake has no problem`() {
        assertEquals(emptyList<String>(), problemsOf(valid().load()))
    }

    @Test
    fun `AC6 a duplicate id fails`() {
        rejected("two cards with one id") {
            cardFile(skill, listOf(card(skill, 1), card(skill, 2).with("id", str(cardId(skill, 1)))))
        }
        rejected("two questions with one id") {
            questionFile(skill, listOf(question(skill, 1), question(skill, 3).with("id", str(questionId(skill, 1)))))
        }
        rejected("one id in two pools") {
            questionFile(skill, listOf(question(skill, 1).with("scenario", str("Another one?"))), pool = "mock-1")
        }
    }

    @Test
    fun `AC6 an unknown skill or a skill or pool that does not fit the file fails`() {
        rejected("unknown skill") { cardFile("no-such-skill", listOf(card(skill, 1)), fileSkill = skill) }
        rejected("another skill than the file name") {
            cardFile("skill-1-2", listOf(card(skill, 1)), fileSkill = skill)
        }
        rejected("another pool than the folder") {
            questionFile(skill, listOf(question(skill, 101)), pool = "ordinary", folder = "mock-1")
        }
        rejected("unknown pool") {
            questionFile(skill, listOf(question(skill, 101)), pool = "mock", folder = "mock-1")
        }
    }

    @Test
    fun `AC6 an id of the wrong shape fails`() {
        for (id in listOf("skill-1-2-c001", "$skill-q001", "$skill-c1", "$skill-c0001", "c001", "$skill-c001x")) {
            rejectedCard(id) { it.with("id", str(id)) }
        }
        rejectedQuestion("card id on a question") { it.with("id", str("$skill-c001")) }
    }

    @Test
    fun `AC6 an empty text or a text with spaces around it fails`() {
        for (bad in listOf("", "   ", " x", "x ", "x\n")) {
            for (key in listOf("front", "back")) rejectedCard("$key '$bad'") { it.with(key, str(bad)) }
            rejectedQuestion("scenario '$bad'") { it.with("scenario", str(bad)) }
            rejectedQuestion("option text '$bad'") {
                it.with("options", arr(listOf(option("a", true).with("text", str(bad)), option("b", false), option("c", false), option("d", false))))
            }
        }
        rejected("empty exam name") { exam(Fixture.EXAM, sixDomains(), name = "") }
    }

    @Test
    fun `AC6 Markdown or HTML in a text fails`() {
        for (bad in listOf("A **bold** word", "A <b>bold</b> word", "Line<br>line", "# Heading", "See [the docs](https://claude.com)")) {
            rejectedCard(bad) { it.with("back", str(bad)) }
        }
    }

    @Test
    fun `AC6 a tag such as document is accepted as plain text`() {
        val f = valid()
        val text = "Put the report between <document> and </document> tags."
        f.cardFile(skill, listOf(card(skill, 1).with("back", str(text))))
        val exam = f.load()
        assertEquals(emptyList<String>(), problemsOf(exam))
        assertEquals(text, exam.cards.single { it.id == cardId(skill, 1) }.back)
    }

    @Test
    fun `AC6 a wrong number of options or of correct options fails`() {
        rejectedQuestion("3 options") { it.with("options", options(1, 3)) }
        rejectedQuestion("5 options for one answer") { it.with("options", options(1, 5)) }
        rejectedQuestion("no correct option") { it.with("options", options(0, 4)) }
        rejectedQuestion("2 correct for one answer") { it.with("options", options(2, 4)) }
        rejectedQuestion("4 options for select two", 2) { it.with("options", options(2, 4)) }
        rejectedQuestion("1 correct for select two", 2) { it.with("options", options(1, 5)) }
        rejectedQuestion("3 correct for select two", 2) { it.with("options", options(3, 5)) }
        rejectedQuestion("select 0") { it.with("select", num(0)).with("options", options(0, 4)) }
        rejectedQuestion("select 3") { it.with("select", num(3)).with("options", options(3, 5)) }
    }

    @Test
    fun `AC6 an option without a reason fails`() {
        val rest = listOf(option("b", false), option("c", false), option("d", false))
        rejectedQuestion("no reason key") { it.with("options", arr(listOf(option("a", true).without("reason")) + rest)) }
        rejectedQuestion("empty reason") {
            it.with("options", arr(listOf(option("a", true).with("reason", str(""))) + rest))
        }
    }

    @Test
    fun `AC6 an option text that points at another option fails`() {
        for (bad in listOf("All of the above", "None of the above", "The same as option B", "Both, see answer C")) {
            rejectedQuestion(bad) {
                it.with("options", arr(listOf(option(bad, true), option("b", false), option("c", false), option("d", false))))
            }
        }
    }

    @Test
    fun `AC6 weights that do not sum to 100 fail`() {
        for (last in listOf(16, 18, 0)) {
            rejected("last weight $last") {
                val domains = sixDomains()
                exam(Fixture.EXAM, domains.dropLast(1) + FixtureDomain("domain-6", last, domains.last().skills))
            }
        }
    }

    @Test
    fun `AC6 a source that is not https on an official host fails`() {
        for (bad in listOf("http://claude.com/a", "https://example.org/a", "https://docs.claude.com/a", "")) {
            rejectedCard("card $bad") { it.with("source", str(bad)) }
            rejectedQuestion("question $bad") { it.with("source", str(bad)) }
        }
    }

    @Test
    fun `AC6 two cards with one front or two questions with one scenario fail`() {
        rejected("same front") {
            cardFile(skill, listOf(card(skill, 1), card(skill, 2).with("front", str("front 1  OF skill-1-1?"))))
        }
        rejected("same scenario in two pools") {
            val copy = question(skill, 101).with("scenario", str("scenario 1 of  SKILL-1-1. what do you do?"))
            questionFile(skill, listOf(copy), pool = "mock-1")
        }
    }

    @Test
    fun `AC6 an unknown or missing key and a broken file fail`() {
        rejectedCard("unknown key") { it.with("hint", str("x")) }
        rejectedCard("missing source") { it.without("source") }
        rejectedCard("missing back") { it.without("back") }
        rejectedQuestion("missing select") { it.without("select") }
        rejected("broken card file") { files["exams/test-exam/cards/$skill.json"] = "{\"skill\":" }
        rejected("broken exam file") { files["exams/test-exam/exam.json"] = "not json" }
        rejected("missing exam file") { files.remove("exams/test-exam/exam.json") }
        rejected("missing exam list") { files.remove("exams/exams.json") }
        rejected("an exam id that is not the folder name") {
            files["exams/test-exam/exam.json"] = files.getValue("exams/test-exam/exam.json")
                .replace("\"id\":\"test-exam\"", "\"id\":\"other-exam\"")
        }
    }
}
