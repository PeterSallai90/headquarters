package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val NOT_STORED = "This result could not be stored."

/**
 * A round is in the history exactly once (#174, criteria 1, 2 and 9). The end of a round is: mark it as
 * ended, store the results, add it to the history, delete the round file. A blocked file stands for the
 * app being gone before that step.
 */
class HistoryEndTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    /** Opens the app again, twice, and expects the history unchanged. */
    private fun ExamRig.staysAs(history: String) {
        repeat(2) {
            now += MINUTE
            relaunch()
            assertNull(offer)
            assertEquals(history, historyFile.readText())
        }
    }

    @Test
    fun `AC1 closed before the round ended, it is not in the history yet`() = mocks {
        beginExam()
        tickRight()
        relaunch()
        assertFalse(historyFile.exists())
    }

    @Test
    fun `AC1 closed before the results were stored, the round is added once`() = mocks {
        beginMock()
        tickRight()
        block(file)
        block(historyFile)
        now += 1_000
        finish()
        assertFalse(file.exists())
        assertFalse(historyFile.exists())
        unblock(file)
        unblock(historyFile)
        now += MINUTE
        relaunch()
        assertEquals(NOW + 1_000, stored174().single().at)
        assertEquals("1", stored174().single().text("mock"))
        assertEquals(1, stored174().single().scores.values.sumOf { it.first })
        assertEquals(70, stored174().single().scores.values.sumOf { it.second })
        assertFalse(roundFile.exists())
        staysAs(historyFile.readText())
    }

    @Test
    fun `AC1 closed between the results and the history, the round is added at the next opening`() = mocks {
        setUpQuiz()
        start()
        block(historyFile)
        var n = 0
        now += 1_000
        val ids = playQuiz { n++ % 2 == 0 }
        val results = file.readText()
        assertTrue("the round stays until it is in the history", roundFile.isFile)
        relaunch()
        assertNull("an ended round is never offered", offer)
        assertTrue(roundFile.isFile)
        unblock(historyFile)
        now += MINUTE
        relaunch()
        assertEquals(NOW + 1_000, stored174().single().at)
        assertEquals(expected(ids) { ids.indexOf(it) % 2 == 0 }, stored174().single().scores)
        assertEquals("the results are not touched", results, file.readText())
        assertFalse(roundFile.exists())
        staysAs(historyFile.readText())
    }

    @Test
    fun `AC1 closed between the history and the deletion, the round is not added again`() = mocks {
        beginMock()
        tickRight()
        block(historyFile)
        finish()
        val ended = roundFile.readText()
        unblock(historyFile)
        relaunch()
        val history = historyFile.readText()
        val results = file.readText()
        assertEquals(1, stored174().size)
        // As if the app were gone before the round file was deleted.
        roundFile.writeText(ended)
        now += MINUTE
        relaunch()
        assertNull(offer)
        assertFalse(roundFile.exists())
        assertEquals(history, historyFile.readText())
        assertEquals(results, file.readText())
    }

    @Test
    fun `AC1 the history is written although the results are not, and only once`() = mocks {
        beginExam()
        tickRight()
        block(file)
        finish()
        assertEquals(NOT_STORED, state.notice)
        relaunch()
        unblock(file)
        relaunch()
        assertEquals(1, stored174().size)
        assertEquals(10, storedQuestions().size)
        assertFalse(roundFile.exists())
        staysAs(historyFile.readText())
    }

    @Test
    fun `AC1 a round that cannot be marked as ended is still added once`() = mocks {
        beginExam()
        block(roundFile)
        finish()
        unblock(roundFile)
        assertEquals(1, stored174().size)
        assertFalse(roundFile.exists())
        staysAs(historyFile.readText())
    }

    @Test
    fun `AC9 without the ended mark a failing history does not bring the round back`() = mocks {
        beginMock()
        tickRight()
        block(roundFile)
        block(historyFile)
        finish()
        unblock(roundFile)
        unblock(historyFile)
        relaunch()
        assertNull(offer)
        assertFalse(roundFile.exists())
        assertEquals(setOf("1"), mocksTaken().keys)
    }

    @Test
    fun `AC1 a new round that replaces an ended one adds it first`() = mocks {
        beginExam()
        block(historyFile)
        now += 1_000
        finish()
        unblock(historyFile)
        toHome()
        assertFalse("not added before it is replaced", historyFile.exists())
        setUpQuiz()
        start()
        assertNull(state.confirmDiscard)
        assertEquals(NOW + 1_000, stored174().single().at)
        leaveNow()
        relaunch()
        assertEquals(1, stored174().size)
    }

    @Test
    fun `AC1 an ended round is added although its results stay unwritable when it is replaced`() = mocks {
        beginExam()
        block(file)
        block(historyFile)
        finish()
        unblock(historyFile)
        toHome()
        assertFalse("not added before it is replaced", historyFile.exists())
        setUpQuiz()
        start()
        assertEquals(1, stored174().size)
    }

    @Test
    fun `AC1 an ended round needs no content, so a changed question loses nothing`() = mocks {
        setUpQuiz()
        start()
        block(historyFile)
        val ids = playQuiz()
        unblock(historyFile)
        content.editQuestion(ids[0]) { null }
        content.editQuestion(ids[1]) { null }
        relaunch()
        assertNull(state.notice)
        assertEquals(expected(ids) { true }, stored174().single().scores)
    }

    @Test
    fun `AC1 the documented format of an ended round is added to the history`() = mocks {
        folder.mkdirs()
        val id = questionId("skill-1-1", 101)
        roundFile.writeText(
            """{"version":1,"mode":"exam","mock":1,"seenBefore":true,"repeat":false,"domains":["domain-1"],
               "index":0,"optionsHash":"00","questions":[{"id":"$id","order":[0,1,2,3],"ticked":[],
               "explained":true,"gaveUp":false,"flagged":false}],"clock":null,
               "ended":{"at":5,"timeRanOut":true,"right":{},"score":{"domain-1":{"correct":1,"total":1}}}}""",
        )
        act { open() }
        val round = stored174().single()
        assertEquals(5L, round.at)
        assertEquals("true", round.text("seenBefore"))
        assertEquals("true", round.text("timeRanOut"))
        assertEquals(mapOf("domain-1" to (1 to 1)), round.scores)
        assertFalse(roundFile.exists())
    }

    @Test
    fun `AC3 a round that ended before this version makes no history`() = mocks {
        folder.mkdirs()
        val id = questionId("skill-1-1", 1)
        roundFile.writeText(
            """{"version":1,"mode":"practice","mock":null,"seenBefore":false,"repeat":false,
               "domains":["domain-1"],"index":0,"optionsHash":"00","questions":[{"id":"$id",
               "order":[0,1,2,3],"ticked":[0],"explained":true,"gaveUp":false,"flagged":false}],
               "clock":null,"ended":{"at":5,"timeRanOut":false,"right":{"$id":true}}}""",
        )
        act { open() }
        assertNull(state.notice)
        assertTrue(stored174().isEmpty())
        assertEquals("right", storedQuestions().getValue(id).result)
        assertFalse(roundFile.exists())
    }
}
