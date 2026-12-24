package app.headquarters.mobile.core.exam

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val CHANGED = "The saved quiz cannot be continued because its questions changed."
private const val UNREADABLE = "The saved quiz could not be read and was set aside."
private const val NOT_SAVED = "This round could not be saved."
private const val NOT_STORED = "This result could not be stored."

/** Changes one fixture question in the content files, as an app update does; null removes it. */
internal fun Fixture.editQuestion(id: String, change: (JsonObject) -> JsonObject?) {
    var found = false
    for (path in files.keys.filter { "/questions/" in it }) {
        val file = Json.parseToJsonElement(files.getValue(path)).jsonObject
        val questions = file.getValue("questions").jsonArray.map { it.jsonObject }
        if (questions.none { it.getValue("id").jsonPrimitive.content == id }) continue
        found = true
        val edited = questions.mapNotNull { if (it.getValue("id").jsonPrimitive.content == id) change(it) else it }
        files[path] = file.with("questions", JsonArray(edited)).toString()
    }
    assertTrue("no such question", found)
}

private fun JsonObject.options() = getValue("options").jsonArray.map { it.jsonObject }

private fun JsonObject.options(change: (List<JsonObject>) -> List<JsonObject>) =
    with("options", JsonArray(change(options())))

private fun JsonObject.option(i: Int, key: String, value: kotlinx.serialization.json.JsonElement) =
    options { all -> all.mapIndexed { n, o -> if (n == i) o.with(key, value) else o } }

/** After an update and after errors (#175, criteria 13 to 15). */
class SavedRoundContentTest {
    private fun quiz(select: Int = 1, body: ExamRig.() -> Unit) = examTest(quizFixture(select = select)) { body() }

    private fun ExamRig.practice() {
        setUpQuiz()
        start()
    }

    // ---- An update of the app ----

    @Test
    fun `AC13 a corrected scenario, reason or source is shown and the round continues`() = quiz {
        beginExam()
        val id = question.questionId
        tick(2)
        val before = question
        val link = "https://claude.com/corrected"
        content.editQuestion(id) {
            it.with("scenario", str("Corrected scenario?")).with("source", str(link))
                .option(0, "reason", str("Corrected reason."))
        }
        comeBack()
        assertNull(state.notice)
        assertEquals("Corrected scenario?", question.scenario)
        assertEquals(before.options, question.options)
        finish()
        act { review() }
        val reviewed = review.questions.first()
        assertEquals(link, reviewed.source.value)
        assertTrue(reviewed.options.any { it.reason == "Corrected reason." })
    }

    @Test
    fun `AC13 a change of a question that is not in the round changes nothing`() = examTest(quizFixture(List(6) { 20 })) {
        practice()
        val inRound = savedJson().getValue("questions").jsonArray
            .map { it.jsonObject.getValue("id").jsonPrimitive.content }.toSet()
        val others = (1..20).map { questionId("skill-1-1", it) }.filter { it !in inRound }
        content.editQuestion(others[0]) { null }
        content.editQuestion(others[1]) { it.option(0, "text", str("Another text")) }
        relaunch()
        assertNull(state.notice)
        assertNotNull(offer)
    }

    /** A changed or removed question of the round: discarded with a notice, nothing more stored. */
    private fun discarded(select: Int = 1, change: (JsonObject) -> JsonObject?) = quiz(select) {
        beginExam()
        val id = question.questionId
        tickRight()
        content.editQuestion(id, change)
        relaunch()
        assertEquals(CHANGED, state.notice)
        assertNull(offer)
        assertFalse(roundFile.exists())
        assertFalse(file.exists())
        act { openQuiz(Fixture.EXAM) }
        assertNull(state.notice)
        start()
        assertNull(state.confirmDiscard)
    }

    @Test
    fun `AC13 a changed option text discards the round`() =
        discarded { it.option(1, "text", str("A new wording")) }

    @Test
    fun `AC13 another right answer discards the round`() = discarded { q ->
        q.option(0, "correct", bool(false)).option(1, "correct", bool(true))
    }

    @Test
    fun `AC13 another number of answers to select discards the round`() = discarded(select = 2) { q ->
        q.with("select", num(1)).options { all -> all.drop(1) }
    }

    @Test
    fun `AC13 options in another order in the content count as changed`() =
        discarded { q -> q.options { it.reversed() } }

    @Test
    fun `AC13 a removed question discards the round`() = discarded { null }

    @Test
    fun `AC13 a changed mock is discarded and stays not taken, also when its time is over`() {
        for (over in listOf(false, true)) {
            examTest(mockFixture()) {
                beginMock()
                val id = question.questionId
                tickRight()
                if (over) away(121 * MINUTE)
                content.editQuestion(id) { it.option(0, "text", str("A new wording")) }
                relaunch()
                assertTrue("over: $over", screen is ExamScreen.Home)
                assertEquals(CHANGED, state.notice)
                assertNull(offer)
                assertTrue(mocksTaken().isEmpty())
                assertTrue(storedQuestions().isEmpty())
                assertFalse(roundFile.exists())
            }
        }
    }

    @Test
    fun `AC13 results checked before the update stay`() = quiz {
        practice()
        answer()
        val before = file.readText()
        content.editQuestion(question.questionId) { null }
        relaunch()
        assertEquals(CHANGED, state.notice)
        assertEquals(before, file.readText())
    }

    @Test
    fun `AC13 the hash of the options keeps the parts apart and sees order, answer and select`() {
        val skill = Domain("d", "D", 100, listOf("s" to "S")).skills.single()
        fun question(select: Int, vararg options: Pair<String, Boolean>) = Question(
            "s-q001",
            skill,
            Pool.Ordinary,
            "Scenario",
            select,
            options.map { Option(it.first, it.second, "Reason") },
            SourceLink.of(SOURCE)!!,
        )
        fun hash(vararg questions: Question) = optionsHash(questions.toList())
        val base = hash(question(1, "ab" to true, "c" to false))
        assertEquals(base, hash(question(1, "ab" to true, "c" to false)))
        assertNotEquals(base, hash(question(1, "a" to true, "bc" to false)))
        assertNotEquals(base, hash(question(1, "c" to false, "ab" to true)))
        assertNotEquals(base, hash(question(1, "ab" to false, "c" to true)))
        assertNotEquals(base, hash(question(2, "ab" to true, "c" to false)))
    }

    // ---- A file that cannot be read ----

    private fun setAside(damage: (String) -> String) = quiz {
        practice()
        answer()
        val results = file.readText()
        val damaged = damage(roundFile.readText())
        roundFile.writeText(damaged)
        relaunch()
        assertEquals(UNREADABLE, state.notice)
        assertNull(offer)
        assertFalse(roundFile.exists())
        assertEquals(damaged, File(roundFile.path + ".bad").readText())
        assertEquals(results, file.readText())
        // The section works normally.
        act { openQuiz(Fixture.EXAM) }
        start()
        assertNull(state.confirmDiscard)
        val shown = question
        comeBack()
        assertEquals(shown, question)
    }

    @Test
    fun `AC14 an empty saved round is set aside`() = setAside { "" }

    @Test
    fun `AC14 garbage is set aside`() = setAside { "not json " + "x".repeat(1_000_000) }

    @Test
    fun `AC14 a half-written saved round is set aside`() = setAside { it.take(it.length / 2) }

    @Test
    fun `AC14 a saved round of another version is set aside`() =
        setAside { it.replaceFirst(Regex(""""version"\s*:\s*1"""), "\"version\":2") }

    @Test
    fun `AC14 an order that is no order of the options is set aside`() =
        setAside { it.replaceFirst(Regex(""""order"\s*:\s*\[[^\]]*]"""), "\"order\":[0,0,1,2]") }

    @Test
    fun `AC14 a place outside the quiz is set aside`() =
        setAside { it.replaceFirst(Regex(""""index"\s*:\s*\d+"""), "\"index\":999") }

    @Test
    fun `AC14 a tick on an option that is not there is set aside`() =
        setAside { it.replaceFirst(Regex(""""ticked"\s*:\s*\[[^\]]*]"""), "\"ticked\":[9]") }

    @Test
    fun `AC14 a half-written temporary file beside a good round is ignored`() = quiz {
        practice()
        File(roundFile.path + ".tmp").writeText("{\"vers")
        relaunch()
        assertNull(state.notice)
        assertNotNull(offer)
    }

    // ---- A round that cannot be written ----

    @Test
    fun `AC15 when the round cannot be saved the quiz goes on with a notice`() = quiz {
        folder.parentFile.mkdirs()
        block(roundFile)
        practice()
        assertEquals(NOT_SAVED, state.notice)
        tickRight()
        assertEquals(NOT_SAVED, state.notice)
        check()
        next()
        assertEquals(2, question.position)
        assertEquals(1, storedQuestions().size)
        playQuiz()
        assertEquals(10, quizResult.total)
        assertEquals(10, storedQuestions().size)
        assertNull("the end of the round clears the notice", state.notice)
    }

    @Test
    fun `AC15 a later successful save removes the notice`() = quiz {
        beginExam()
        block(roundFile)
        tick(0)
        assertEquals(NOT_SAVED, state.notice)
        unblock(roundFile)
        tick(1)
        assertNull(state.notice)
    }

    @Test
    fun `AC15 when nothing can be written both notices are shown`() = quiz {
        folder.parentFile.mkdirs()
        folder.writeText("a file where the folder should be")
        practice()
        assertEquals(NOT_SAVED, state.notice)
        answer()
        assertTrue(state.notice!!, NOT_SAVED in state.notice!! && NOT_STORED in state.notice!!)
        assertEquals(2, question.position)
    }

    @Test
    fun `AC15 results are stored also when the round cannot be marked as ended`() = quiz {
        beginExam()
        tickRight()
        block(roundFile)
        finish()
        assertEquals(10, quizResult.total)
        assertEquals(10, storedQuestions().size)
        assertFalse(roundFile.exists())
    }

    @Test
    fun `AC15 a failed save of a new round does not bring the old one back`() = quiz {
        practice()
        answer()
        relaunch()
        block(roundFile)
        act { openQuiz(Fixture.EXAM) }
        start()
        discardNow()
        assertEquals(NOT_SAVED, state.notice)
        relaunch()
        assertNull(offer)
    }
}
