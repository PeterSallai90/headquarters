package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val OTHER = "architect"

/** The list "Reported items" and the text of "Copy all" and "Share" (#176, criteria 4, 5, 7 and 8). */
class ReportListTest {
    private fun section(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun twoExams(): Fixture {
        val f = mockFixture()
        f.exams(Fixture.EXAM, OTHER)
        f.exam(OTHER, sixDomains(), name = "Architect")
        f.cards("skill-1-1", 3, exam = OTHER)
        return f
    }

    @Test
    fun `AC4 without a report there is nothing to open and no text`() = section {
        act { open() }
        assertEquals(0, home.reports)
        act { openReports() }
        assertTrue(screen is ExamScreen.Home)
        assertNull(model.reportText(VERSION))
    }

    @Test
    fun `AC4 the list shows exam, kind, id, date and note, newest first`() = section {
        val question = questionId("skill-1-1", 1)
        val card = cardId("skill-2-1", 2)
        seedReports(listOf(report(card, NOW - 86_400_000, "old", "card"), report(question, NOW, "new")))
        act { open() }
        assertEquals(2, home.reports)
        openTheReports()
        val name = "Exam ${Fixture.EXAM}"
        assertEquals(
            listOf(
                ReportRow(Fixture.EXAM, name, "Question", question, NOW_TEXT, "new"),
                ReportRow(Fixture.EXAM, name, "Card", card, "2027-01-14 13:30", "old"),
            ),
            reports.rows,
        )
        act { back() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC4 Remove takes one report away, also the last`() = section {
        val first = questionId("skill-1-1", 1)
        val second = questionId("skill-1-1", 2)
        seedReports(listOf(report(first, NOW), report(second, NOW - 1)))
        openTheReports()
        act { removeFromList(Fixture.EXAM, first) }
        assertEquals(listOf(second), reports.rows.map { it.id })
        assertFalse(reportsFile().readText().contains(first))
        act { removeFromList(Fixture.EXAM, second) }
        assertTrue(reports.rows.isEmpty())
        assertNull(model.reportText(VERSION))
        act { back() }
        assertEquals(0, home.reports)
        relaunch()
        assertEquals(0, home.reports)
    }

    @Test
    fun `AC4 each exam has its own reports, also for the same id`() = examTest(twoExams()) {
        val ids = (1..3).map { cardId("skill-1-1", it) }
        seedReports(ids.map { report(it, NOW - 60_000, "first exam", "card") })
        act { open() }
        act { openCards(OTHER) }
        start()
        turn()
        val id = card.cardId
        assertFalse("not reported in this exam", card.reported)
        reportNow(id, "second exam")
        assertTrue(card.reported)
        leaveNow()
        assertEquals(4, home.reports)
        openTheReports()
        assertEquals(ReportRow(OTHER, "Architect", "Card", id, NOW_TEXT, "second exam"), reports.rows.first())
        act { removeFromList(OTHER, id) }
        assertEquals(listOf(Fixture.EXAM, Fixture.EXAM, Fixture.EXAM), reports.rows.map { it.examId })
        assertEquals(ids.toSet(), reports.rows.map { it.id }.toSet())
    }

    @Test
    fun `AC5 a report of an item the content no longer has stays listed with its id`() = section {
        val gone = questionId("skill-1-1", 999)
        seedReports(listOf(report(gone, note = "gone")))
        openTheReports()
        assertEquals(gone, reports.rows.single().id)
        assertTrue(model.reportText(VERSION)!!.contains(gone))
        assertTrue(reportsFile().readText().contains(gone))
    }

    @Test
    fun `AC5 reports survive a restart of the app and of the phone`() = section {
        reportNow(turnedCard(), "kept")
        val stored = reportsFile().readText()
        restart(off = 3_600_000)
        openTheReports()
        assertEquals("kept", reports.rows.single().note)
        assertEquals(stored, reportsFile().readText())
    }

    @Test
    fun `AC7 the text has the app version and per report id, kind, date and note`() = examTest(twoExams()) {
        val question = questionId("skill-1-1", 1)
        val card = cardId("skill-2-1", 2)
        val other = cardId("skill-1-1", 1)
        seedReports(listOf(report(question, NOW, "Two answers fit."), report(card, NOW - 120_000, "", "card")))
        seedReports(listOf(report(other, NOW - 60_000, "typo", "card")), OTHER)
        openTheReports()
        assertEquals(
            "App version $VERSION\n" +
                "\n" +
                "${Fixture.EXAM} | $question | question | $NOW_TEXT\n" +
                "  Two answers fit.\n" +
                "\n" +
                "$OTHER | $other | card | 2027-01-15 13:29\n" +
                "  typo\n" +
                "\n" +
                "${Fixture.EXAM} | $card | card | 2027-01-15 13:28",
            model.reportText(VERSION),
        )
    }

    @Test
    fun `AC7 line breaks and special characters of a note go into the text as they are`() = section {
        val id = explainedQuestion()
        val special = "\"quoted\" \\ | <b> & \u00E1rv\u00EDzt\u0171r\u0151 \uD83D\uDE00 \t%s \$x"
        reportNow(id, "$special\n\nlast\r\nend")
        openTheReports()
        assertEquals(
            "App version $VERSION\n\n${Fixture.EXAM} | $id | question | $NOW_TEXT\n" +
                "  $special\n  \n  last\n  end",
            model.reportText(VERSION),
        )
    }

    @Test
    fun `AC7 the text and the list hold no question, option or card text`() = section {
        reportNow(explainedQuestion(), "q")
        leaveNow()
        reportNow(turnedCard(), "c")
        openTheReports()
        val all = model.reportText(VERSION) + reports.rows + reportsFile().readText()
        for (part in listOf("Scenario", "Choice", "Because of", "Front ", "Back ", "Name of", SOURCE)) {
            assertFalse(part, all.contains(part))
        }
    }

    @Test
    fun `AC8 after sharing the reports stay`() = section {
        seedReports(listOf(report(questionId("skill-1-1", 1))))
        openTheReports()
        val text = model.reportText(VERSION)
        val stored = reportsFile().readText()
        assertEquals(text, model.reportText(VERSION))
        assertEquals(1, reports.rows.size)
        assertEquals(stored, reportsFile().readText())
    }
}
