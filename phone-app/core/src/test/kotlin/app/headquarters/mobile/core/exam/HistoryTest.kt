package app.headquarters.mobile.core.exam

import java.time.ZoneId
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** What is stored of a round and what the two history screens show (#174, criteria 1 to 7). */
class HistoryTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    // ---- What is stored ----

    @Test
    fun `AC1 a finished Practice quiz is stored with its time, kind and counts per domain`() = mocks {
        setUpQuiz()
        start()
        now += 5_000
        var n = 0
        val ids = playQuiz { n++ % 3 != 0 }
        val round = stored174().single()
        assertEquals(NOW + 5_000, round.at)
        assertEquals("practice", round.text("mode"))
        assertEquals(JsonNull, round["mock"])
        assertEquals("false", round.text("seenBefore"))
        assertEquals("false", round.text("repeat"))
        assertEquals("false", round.text("timeRanOut"))
        assertEquals(expected(ids) { ids.indexOf(it) % 3 != 0 }, round.scores)
    }

    @Test
    fun `AC1 Show answer counts as not correct`() = mocks {
        setUpQuiz()
        only(1)
        start()
        val total = question.total
        tickRight()
        showAnswer()
        next()
        playQuiz()
        assertEquals(mapOf("domain-1" to (total - 1 to total)), stored174().single().scores)
    }

    @Test
    fun `AC1 an Exam mode quiz counts unanswered questions as not correct`() = mocks {
        beginExam()
        val ids = sitExam { if (domainOf(it) == 2) null else true }
        val round = stored174().single()
        assertEquals("exam", round.text("mode"))
        assertEquals(expected(ids) { domainOf(it) != 2 }, round.scores)
    }

    @Test
    fun `AC1 a time-out is stored as time ran out, with the unchecked questions not correct`() = mocks {
        setUpQuiz()
        limit(1)
        start()
        val first = question.questionId
        answer()
        tickRight()
        pass(MINUTE)
        val round = stored174().single()
        assertEquals("true", round.text("timeRanOut"))
        assertEquals("practice", round.text("mode"))
        assertEquals(10, round.scores.values.sumOf { it.second })
        assertEquals(1, round.scores.values.sumOf { it.first })
        assertEquals(1, round.scores.getValue("domain-${domainOf(first)}").first)
    }

    @Test
    fun `AC1 a finished mock exam is stored with its number`() = mocks {
        beginMock()
        sitExam()
        val round = stored174().single()
        assertEquals("1", round.text("mock"))
        assertEquals("exam", round.text("mode"))
        val all = MOCK_COUNTS[0].mapIndexed { i, count -> "domain-${i + 1}" to (count to count) }.toMap()
        assertEquals(all, round.scores)
    }

    @Test
    fun `AC8 the history holds no question, answer or name text`() = mocks {
        beginMock()
        tickRight()
        finish()
        practiceRound()
        val text = historyFile.readText()
        for (word in listOf("Scenario", "Choice", "Because", "Name of", "https")) {
            assertTrue("$word in the history", word !in text)
        }
        for (round in stored174()) {
            assertEquals(
                setOf("at", "mode", "mock", "seenBefore", "repeat", "timeRanOut", "domains"),
                round.keys,
            )
        }
    }

    // ---- What is not stored ----

    @Test
    fun `AC2 card rounds are not stored`() = mocks {
        setUp()
        number("3")
        start()
        play()
        assertTrue(stored174().isEmpty())
    }

    @Test
    fun `AC2 left and discarded quizzes and mocks are not stored`() = mocks {
        setUpQuiz()
        start()
        answer()
        leaveNow()
        beginExam()
        tickRight()
        leaveNow()
        beginMock()
        tickRight()
        leaveNow()
        setUpQuiz()
        start()
        answer()
        relaunch()
        askDiscard()
        discardNow()
        // "Discard and start" stores nothing of the old round.
        beginMock()
        relaunch()
        setUpQuiz()
        start()
        discardNow()
        leaveNow()
        relaunch()
        assertTrue(stored174().isEmpty())
    }

    @Test
    fun `AC2 a quiz continued after the app was closed is stored once, when it ends`() = mocks {
        setUpQuiz()
        start()
        val first = question.questionId
        answer()
        comeBack()
        assertTrue("not before it ends", stored174().isEmpty())
        now += MINUTE
        val rest = playQuiz()
        val round = stored174().single()
        assertEquals(NOW + MINUTE, round.at)
        assertEquals(expected(listOf(first) + rest) { true }, round.scores)
        relaunch()
        assertEquals(1, stored174().size)
    }

    @Test
    fun `AC1 a round whose time was over while the app was closed is stored once`() = mocks {
        beginExam(minutes = 1)
        val first = question.questionId
        tickRight()
        away(10 * MINUTE)
        relaunch()
        assertTrue(screen is ExamScreen.QuizResult)
        val round = stored174().single()
        assertEquals(NOW + 10 * MINUTE, round.at)
        assertEquals("true", round.text("timeRanOut"))
        assertEquals(1, round.scores.values.sumOf { it.first })
        assertEquals(1, round.scores.getValue("domain-${domainOf(first)}").first)
        now += MINUTE
        relaunch()
        assertEquals(1, stored174().size)
    }

    @Test
    fun `AC3 results stored before this version make no history`() = mocks {
        seed(questions = mockIds(1).associateWith { true }, mocksTaken = listOf(1))
        openTheHistory()
        assertEquals(ExamScreen.History(emptyList(), NO_HISTORY), history)
        assertNull(state.notice)
    }

    // ---- The screens ----

    @Test
    fun `AC3 without a round the screen says that there is no history, and there is no list`() = mocks {
        openTheHistory()
        assertEquals(ExamScreen.History(emptyList(), NO_HISTORY), history)
        val shown = screen
        act { allRounds() }
        assertEquals(shown, screen)
        act { back() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC4 History shows every domain with its rounds, newest first`() = mocks {
        seedHistory(
            listOf(
                entry(NOW, mapOf("domain-1" to (8 to 11))),
                entry(NOW + 24 * 60 * MINUTE, mapOf("domain-1" to (2 to 3), "domain-2" to (0 to 4)), mode = "exam"),
            ),
        )
        openTheHistory()
        assertNull(history.note)
        assertEquals((1..6).map { "Name of domain-$it" }, history.domains.map { it.name })
        assertEquals(
            HistoryDomain(
                "Name of domain-1",
                listOf(
                    HistoryRow("2027-01-16 13:30", "Exam", "2 of 3 (67 %)"),
                    HistoryRow(NOW_TEXT, "Practice", "8 of 11 (73 %)"),
                ),
                null,
            ),
            history.domains[0],
        )
        assertEquals(
            listOf(HistoryRow("2027-01-16 13:30", "Exam", "0 of 4 (0 %)")),
            history.domains[1].rounds,
        )
        for (domain in history.domains.drop(2)) {
            assertEquals(HistoryDomain(domain.name, emptyList(), NO_RESULTS), domain)
        }
    }

    @Test
    fun `AC4 the date is in the phone's own time zone`() = mocks {
        seedHistory(listOf(entry(NOW, mapOf("domain-1" to (1 to 1)))))
        zone = ZoneId.of("America/St_Johns")
        reopen()
        openAllRounds()
        assertEquals("2027-01-15 04:30", historyRounds.rounds.single().date)
    }

    @Test
    fun `AC5 All rounds lists the rounds newest first with their totals, and Back returns`() = mocks {
        // The order in the file does not matter.
        seedHistory(
            listOf(
                entry(NOW + MINUTE, mapOf("domain-1" to (8 to 11), "domain-2" to (5 to 9))),
                entry(NOW + 2 * MINUTE, mapOf("domain-3" to (10 to 10)), mode = "exam"),
                entry(NOW, mapOf("domain-4" to (0 to 1))),
            ),
        )
        openTheHistory()
        val byDomain = screen
        act { allRounds() }
        assertEquals(
            listOf(
                HistoryRow("2027-01-15 13:32", "Exam", "10 of 10 (100 %)"),
                HistoryRow("2027-01-15 13:31", "Practice", "13 of 20 (65 %)"),
                HistoryRow(NOW_TEXT, "Practice", "0 of 1 (0 %)"),
            ),
            historyRounds.rounds,
        )
        act { back() }
        assertEquals(byDomain, screen)
        act { back() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC6 mock exams are marked with their number, and seen before when taken again`() = mocks {
        for (number in listOf(1, 2, 1)) {
            beginMock(number)
            finish()
            now += MINUTE
        }
        assertEquals(listOf("false", "false", "true"), stored174().sortedBy { it.at }.map { it.text("seenBefore") })
        openAllRounds()
        assertEquals(
            listOf("Mock exam 1, seen before", "Mock exam 2", "Mock exam 1"),
            historyRounds.rounds.map { it.kind },
        )
        act { back() }
        assertEquals(
            listOf("Mock exam 1, seen before", "Mock exam 2", "Mock exam 1"),
            history.domains[0].rounds.map { it.kind },
        )
    }

    @Test
    fun `AC6 a repeat round is only in the list of rounds, marked Repeat`() = mocks {
        seed(questions = mapOf(questionId("skill-1-1", 1) to false, questionId("skill-2-1", 1) to false))
        for (mode in QuizMode.entries) {
            repeatQuizSetup()
            act { useMode(mode) }
            start()
            if (mode == QuizMode.Exam) sitExam { false } else playQuiz { false }
            now += MINUTE
        }
        assertEquals(listOf("true", "true"), stored174().map { it.text("repeat") })
        openTheHistory()
        assertNull("there is a history", history.note)
        for (domain in history.domains) {
            assertEquals(HistoryDomain(domain.name, emptyList(), NO_RESULTS), domain)
        }
        act { allRounds() }
        assertEquals(listOf("Repeat", "Repeat"), historyRounds.rounds.map { it.kind })
        assertEquals(listOf("0 of 2 (0 %)", "0 of 2 (0 %)"), historyRounds.rounds.map { it.score })
    }

    @Test
    fun `AC4 a round without questions of a domain does not appear under it`() = mocks {
        setUpQuiz()
        only(3)
        start()
        playQuiz()
        assertEquals(setOf("domain-3"), stored174().single().scores.keys)
        openTheHistory()
        assertEquals(1, history.domains[2].rounds.size)
        assertEquals(List(5) { NO_RESULTS }, history.domains.filterIndexed { i, _ -> i != 2 }.map { it.note })
    }

    @Test
    fun `AC3 History opens behind the writes of a round that just ended`() = mocks {
        beginExam()
        model.finish()
        model.finishNow()
        model.done()
        act { openHistory(Fixture.EXAM) }
        assertNull(history.note)
    }
}
