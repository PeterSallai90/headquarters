package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val DAY = 24 * 60 * MINUTE
private const val TWO_HOURS = 120 * MINUTE

/** The clock of a saved round (#175, criteria 4 to 6). */
class SavedRoundClockTest {
    /** 10 minutes left, saved at 1,000,000 since the start of the phone, in its start number 7. */
    private val saved = SavedClock(left = 10 * MINUTE, elapsed = 1_000_000, at = NOW, boot = 7)

    private fun left(elapsed: Long, wall: Long, boot: Int = 7) =
        timeLeft(saved, ClockReading(elapsed = elapsed, wall = wall, boot = boot))

    private fun exam(minutes: Int = 10, body: ExamRig.() -> Unit) = examTest(quizFixture()) {
        beginExam(minutes)
        body()
    }

    private fun practice(body: ExamRig.() -> Unit) = examTest(quizFixture()) {
        setUpQuiz()
        limit(10)
        start()
        body()
    }

    // ---- The rule ----

    @Test
    fun `AC4 without a restart only the time since the start of the phone counts`() {
        for (wall in listOf(NOW, NOW + DAY, NOW - DAY, 0L)) {
            assertEquals("$wall", 7 * MINUTE, left(1_000_000 + 3 * MINUTE, wall))
            assertEquals("$wall", 10 * MINUTE, left(1_000_000, wall))
            assertTrue("$wall", left(1_000_000 + 11 * MINUTE, wall) <= 0)
        }
    }

    @Test
    fun `AC5 after a restart the time off counts, by the phone's clock`() {
        // Another start number: also when its clock has already passed the saved one.
        assertEquals(6 * MINUTE, left(30_000, NOW + 4 * MINUTE, boot = 8))
        val early = SavedClock(left = 10 * MINUTE, elapsed = 5_000, at = NOW, boot = 7)
        assertEquals(6 * MINUTE, timeLeft(early, ClockReading(elapsed = MINUTE, wall = NOW + 4 * MINUTE, boot = 8)))
        // The same number, but the clock since the start went back: a restart, too.
        assertEquals(6 * MINUTE, left(30_000, NOW + 4 * MINUTE))
        assertTrue(left(30_000, NOW + DAY, boot = 8) <= 0)
    }

    @Test
    fun `AC5 a clock set back never adds time, at least the time since the start counts`() {
        for (wall in listOf(NOW - DAY, NOW - 1, NOW, 0L)) {
            assertEquals("$wall", 10 * MINUTE - 30_000, left(30_000, wall, boot = 8))
        }
        // Up for longer than the wall clock says that has passed.
        assertEquals(10 * MINUTE - 5 * MINUTE, left(5 * MINUTE, NOW + MINUTE, boot = 8))
    }

    // ---- In the model ----

    @Test
    fun `AC4 the clock keeps running while the app is closed`() = exam {
        away(4 * MINUTE)
        relaunch()
        assertEquals("6:00", offer!!.timeLeft)
        away(MINUTE)
        resume()
        assertEquals("5:00", question.timeLeft)
    }

    @Test
    fun `AC4 a changed wall clock does not change the time left without a restart`() {
        for (wall in listOf(NOW + DAY, NOW - DAY, 0L)) {
            exam {
                away(MINUTE)
                now = wall
                comeBack()
                assertEquals("9:00", question.timeLeft)
                now = wall + 3 * DAY
                comeBack()
                assertEquals("9:00", question.timeLeft)
            }
        }
    }

    @Test
    fun `AC5 the time the phone was off counts`() = exam {
        restart(off = 4 * MINUTE)
        act { open() }
        assertEquals("6:00", offer!!.timeLeft)
        resume()
        assertEquals("6:00", question.timeLeft)
    }

    @Test
    fun `AC5 a clock set back before a restart gives no time beyond the last save`() = exam {
        away(5 * MINUTE)
        tick(0)
        restart(off = -DAY)
        act { open() }
        assertEquals("4:30", offer!!.timeLeft)
    }

    @Test
    fun `AC5 the time left never grows over restarts with the clock set back`() = exam {
        away(3 * MINUTE)
        tick(0)
        repeat(3) {
            restart(off = -DAY, up = 0)
            act { open() }
            assertEquals("7:00", offer!!.timeLeft)
        }
    }

    @Test
    fun `AC5 after two restarts both times off count`() = exam {
        restart(off = 3 * MINUTE)
        act { open() }
        restart(off = 3 * MINUTE)
        act { open() }
        assertEquals("4:00", offer!!.timeLeft)
    }

    @Test
    fun `AC4 after a restart the phone's time does not matter any more`() = exam {
        restart(off = 5 * MINUTE)
        act { open() }
        assertEquals("5:00", offer!!.timeLeft)
        // Without a save at the opening, the wall clock of before the restart would count again.
        now -= DAY
        relaunch()
        assertEquals("5:00", offer!!.timeLeft)
        now += 2 * DAY
        relaunch()
        assertEquals("5:00", offer!!.timeLeft)
    }

    @Test
    fun `AC4 the time left of a continued round still ends it`() = exam {
        comeBack()
        pass(10 * MINUTE)
        assertTrue(quizResult.timeRanOut)
        assertNoRound()
    }

    private fun ExamRig.assertNoRound() = assertTrue("the saved round is removed", !roundFile.exists())

    // ---- Time over ----

    @Test
    fun `AC6 a mock whose time ran out while closed shows its result at once and counts as taken`() =
        examTest(mockFixture()) {
            beginMock()
            val answered = question.questionId
            tickRight()
            away(TWO_HOURS)
            now += 1_000
            relaunch()
            assertTrue(quizResult.timeRanOut)
            assertEquals(70, quizResult.total)
            assertEquals(1, quizResult.correct)
            assertEquals(mapOf("1" to NOW + TWO_HOURS + 1_000), mocksTaken())
            val stored = storedQuestions()
            assertEquals(mockIds(1), stored.keys)
            assertEquals("right", stored.getValue(answered).result)
            assertNoRound()
            act { review() }
            assertEquals(70, review.total)
            act { back() }
            act { done() }
            assertNull(offer)
            val results = file.readText()
            now += MINUTE
            relaunch()
            assertNull(offer)
            assertEquals(results, file.readText())
        }

    @Test
    fun `AC6 an Exam mode quiz whose time ran out over a restart ends at the next opening`() = exam {
        tickRight()
        restart(off = TWO_HOURS)
        act { open() }
        assertTrue(quizResult.timeRanOut)
        assertEquals(1, quizResult.correct)
        assertEquals(10, storedQuestions().size)
        assertNoRound()
    }

    @Test
    fun `AC6 in Practice mode unchecked questions count as not correct when the time ran out while closed`() =
        practice {
            val checked = question.questionId
            answer()
            tickRight()
            away(10 * MINUTE)
            relaunch()
            assertTrue(quizResult.timeRanOut)
            assertEquals(1, quizResult.correct)
            val stored = storedQuestions()
            assertEquals(10, stored.size)
            assertEquals("right", stored.getValue(checked).result)
            assertEquals(9, stored.values.count { it.result == "wrong" })
            act { review() }
            assertEquals(listOf(true) + List(9) { false }, review.questions.map { it.checkedInTime })
        }

    @Test
    fun `AC6 time over at the moment Continue is tapped ends the round`() = exam {
        relaunch()
        assertEquals("10:00", offer!!.timeLeft)
        away(10 * MINUTE)
        resume()
        assertTrue(quizResult.timeRanOut)
        assertEquals(10, storedQuestions().size)
        assertNoRound()
    }

    @Test
    fun `AC6 opening the section again in the same app also ends the round`() = exam {
        relaunch()
        away(10 * MINUTE)
        act { open() }
        assertTrue(quizResult.timeRanOut)
        assertNoRound()
    }

    @Test
    fun `AC6 time over at Discard, Start or the dialog ends the round instead`() {
        val beforeDialog = listOf<ExamRig.() -> Unit>(
            { askDiscard() },
            {
                act { openQuiz(Fixture.EXAM) }
                away(10 * MINUTE)
                start()
            },
        )
        val inDialog = listOf<ExamRig.() -> Unit>({ discardNow() }, { act { keepGoing() } })
        for ((index, tap) in beforeDialog.withIndex()) {
            exam {
                relaunch()
                if (index == 0) away(10 * MINUTE)
                tap()
                assertTrue("$index", quizResult.timeRanOut)
                assertNull(state.confirmDiscard)
                assertEquals(10, storedQuestions().size)
                assertNoRound()
            }
        }
        for (tap in inDialog) {
            exam {
                relaunch()
                askDiscard()
                away(10 * MINUTE)
                tap()
                assertTrue(quizResult.timeRanOut)
                assertNull(state.confirmDiscard)
                assertEquals(10, storedQuestions().size)
            }
        }
    }
}
