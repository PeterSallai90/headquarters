package app.headquarters.mobile.core.exam

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOT_STORED = "This result could not be stored."

/** The history file: damaged, unwritable, out of date and large (#174, criteria 8 to 10). */
class HistoryFileTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private val damagedTexts = listOf(
        "not json",
        "",
        """{"version":1,"rounds":[{"at":"yesterday"}]}""",
        """{"version":2,"rounds":[]}""",
    )

    @Test
    fun `AC9 a damaged or other-version file is set aside with a notice and history starts empty`() {
        for (text in damagedTexts) {
            mocks {
                seed(questions = mapOf(questionId("skill-1-1", 1) to true), mocksTaken = listOf(1))
                val results = file.readText()
                historyFile.writeText(text)
                act { open() }
                assertEquals(text, HISTORY_DAMAGED, state.notice)
                assertEquals(text, File(historyFile.path + ".bad").readText())
                openTheHistory()
                assertEquals(HISTORY_DAMAGED, state.notice)
                assertEquals(ExamScreen.History(emptyList(), NO_HISTORY), history)
                assertEquals("results and mocks taken", results, file.readText())
            }
        }
    }

    @Test
    fun `AC9 a file damaged while the app is open is set aside when the next round is added`() = mocks {
        act { open() }
        folder.mkdirs()
        historyFile.writeText("not json")
        beginExam()
        finish()
        assertNull("the round is stored", state.notice)
        assertEquals("not json", File(historyFile.path + ".bad").readText())
        assertEquals(1, stored174().size)
        assertEquals(10, storedQuestions().size)
        openTheHistory()
        assertEquals(HISTORY_DAMAGED, state.notice)
    }

    @Test
    fun `AC9 when a round cannot be added the result is shown with a notice`() = mocks {
        seedHistory(listOf(entry(1, mapOf("domain-1" to (1 to 1)))))
        val before = historyFile.readText()
        block(historyFile)
        beginMock()
        tickRight()
        finish()
        assertEquals(1, quizResult.correct)
        assertEquals(NOT_IN_HISTORY, state.notice)
        act { review() }
        assertEquals(NOT_IN_HISTORY, state.notice)
        assertEquals(before, historyFile.readText())
        assertEquals(setOf("1"), mocksTaken().keys)
        assertEquals(70, storedQuestions().size)
    }

    @Test
    fun `AC9 the notice follows the one about the results`() = mocks {
        beginExam()
        block(file)
        block(historyFile)
        finish()
        assertEquals("$NOT_STORED $NOT_IN_HISTORY", state.notice)
    }

    @Test
    fun `AC8 the history survives a restart of the app and of the phone`() = mocks {
        practiceRound()
        val history = historyFile.readText()
        restart(off = 3_600_000)
        openAllRounds()
        assertEquals(1, historyRounds.rounds.size)
        assertEquals(history, historyFile.readText())
    }

    @Test
    fun `AC8 keys of a later version are ignored and nothing is lost`() = mocks {
        folder.mkdirs()
        historyFile.writeText(
            """{"version":1,"later":1,"rounds":[{"at":1,"mode":"practice","mock":null,"seenBefore":false,
               "repeat":false,"timeRanOut":false,"later":true,"domains":{"domain-1":{"correct":1,"total":1}}}]}""",
        )
        practiceRound()
        assertNull(state.notice)
        assertEquals(2, stored174().size)
    }

    @Test
    fun `AC8 a domain that the content no longer has does not break the screen`() = mocks {
        seedHistory(
            listOf(
                entry(1, mapOf("domain-1" to (1 to 2), "domain-gone" to (3 to 3))),
                entry(2, mapOf("domain-gone" to (0 to 1))),
            ),
        )
        openTheHistory()
        assertNull(state.notice)
        assertEquals(6, history.domains.size)
        assertEquals(listOf("1 of 2 (50 %)"), history.domains[0].rounds.map { it.score })
        act { allRounds() }
        assertEquals(listOf("0 of 1 (0 %)", "4 of 5 (80 %)"), historyRounds.rounds.map { it.score })
    }

    @Test
    fun `AC8 the history of an exam that the content no longer has stays and breaks nothing`() = mocks {
        folder.mkdirs()
        val gone = File(folder, "gone-exam.history.json")
        val text = """{"version":1,"rounds":[${entry(1, mapOf("domain-1" to (1 to 1)))}]}"""
        gone.writeText(text)
        openTheHistory()
        assertNull(state.notice)
        assertEquals(NO_HISTORY, history.note)
        assertEquals(text, gone.readText())
        assertFalse(historyFile.exists())
    }

    @Test
    fun `AC10 with 1000 rounds the screens open and a round is added within 2 seconds, and all are kept`() = mocks {
        val domains = (1..6).associate { "domain-$it" to (8 to 11) }
        seedHistory((1..1_000).map { entry(it * 1_000L, domains) })
        act { open() }

        var begin = System.nanoTime()
        openTheHistory()
        var millis = (System.nanoTime() - begin) / 1_000_000
        assertTrue("History in $millis ms", millis < 2_000)
        assertEquals(List(6) { 1_000 }, history.domains.map { it.rounds.size })

        begin = System.nanoTime()
        act { allRounds() }
        millis = (System.nanoTime() - begin) / 1_000_000
        assertTrue("All rounds in $millis ms", millis < 2_000)
        assertEquals(1_000, historyRounds.rounds.size)

        toHome()
        beginExam()
        begin = System.nanoTime()
        finish()
        millis = (System.nanoTime() - begin) / 1_000_000
        assertTrue("added in $millis ms", millis < 2_000)
        assertEquals(1_001, stored174().size)
    }
}
