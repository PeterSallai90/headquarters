package app.headquarters.mobile.core.exam

import org.junit.Assert.assertTrue
import org.junit.Test

private const val OTHER = "other-exam"

/**
 * The note of the review of #176, fixed in #178: "Remove" in the list is still being written when an item of
 * another exam is already shown. The model is called directly, without `act`, so that the write is pending
 * until the next `act` or `advance`.
 */
class ReportLateRemovalTest {
    private fun twoExams(): Fixture {
        val f = mockFixture()
        f.exams(Fixture.EXAM, OTHER)
        f.exam(OTHER, listOf(FixtureDomain("other-domain", 100, listOf("other-skill"))), "Other exam")
        f.cards("other-skill", 3, OTHER)
        f.files["exams/$OTHER/questions/ordinary/other-skill.json"] = obj(
            "skill" to str("other-skill"),
            "pool" to str("ordinary"),
            "questions" to arr((1..10).map { question("other-skill", it) }),
        ).toString()
        return f
    }

    private val removed = cardId("skill-1-1", 1)

    @Test
    fun `AC4 a late removal in one exam leaves the card of the other as Reported`() = examTest(twoExams()) {
        seedReports(listOf(report(removed, kind = "card")))
        seedReports((1..3).map { report(cardId("other-skill", it), kind = "card") }, OTHER)
        openTheReports()
        model.removeFromList(Fixture.EXAM, removed)
        model.back()
        model.openCards(OTHER)
        model.start()
        model.turn()
        assertTrue(card.reported)
        act {}
        assertTrue("the removal was not written", !reportsFile().readText().contains(removed))
        assertTrue("the card of the other exam lost its mark", card.reported)
    }

    @Test
    fun `AC4 a late removal in one exam leaves the question of the other as Reported`() = examTest(twoExams()) {
        seedReports(listOf(report(removed, kind = "card")))
        seedReports((1..10).map { report(questionId("other-skill", it)) }, OTHER)
        // A saved quiz of the other exam with an explained question: "Continue" shows it at once.
        act { open() }
        act { openQuiz(OTHER) }
        start()
        tickRight()
        check()
        relaunch()
        openTheReports()
        model.removeFromList(Fixture.EXAM, removed)
        model.back()
        model.continueRound(OTHER)
        assertTrue(question.reported)
        act {}
        assertTrue("the removal was not written", !reportsFile().readText().contains(removed))
        assertTrue("the question of the other exam lost its mark", question.reported)
    }
}
