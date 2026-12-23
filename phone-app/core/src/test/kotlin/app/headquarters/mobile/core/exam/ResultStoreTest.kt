package app.headquarters.mobile.core.exam

import java.io.File
import java.nio.file.Files
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ID = "test-exam"

class ResultStoreTest {
    private val root: File = Files.createTempDirectory("hq-results").toFile()
    private val folder = File(root, "exam-practice")
    private val file = File(folder, "$ID.json")

    @After
    fun remove() {
        root.deleteRecursively()
    }

    private fun load() = ResultStore(folder).load(ID)

    private fun json() = Json.parseToJsonElement(file.readText()).jsonObject

    @Test
    fun `AC14 without a file there are no results and nothing is damaged`() {
        assertTrue(load().cards.isEmpty())
        assertFalse(load().damaged)
    }

    @Test
    fun `AC14 the last result of each card is still there after a restart`() {
        val store = ResultStore(folder)
        store.rate(ID, "a-c001", Rating.Knew, 1)
        store.rate(ID, "a-c002", Rating.Unsure, 2)
        store.rate(ID, "a-c001", Rating.DidntKnow, 3)
        val cards = load().cards
        assertEquals(setOf("a-c001", "a-c002"), cards.keys)
        assertEquals(Rating.DidntKnow, cards.getValue("a-c001").rating)
        assertEquals(3L, cards.getValue("a-c001").at)
        assertEquals(Rating.Unsure, cards.getValue("a-c002").rating)
        assertEquals(listOf("$ID.json"), folder.list()!!.toList())
    }

    @Test
    fun `AC14 the file has the documented format`() {
        val store = ResultStore(folder)
        store.rate(ID, "a-c001", Rating.Knew, 1)
        store.rate(ID, "a-c002", Rating.Unsure, 2)
        store.rate(ID, "a-c003", Rating.DidntKnow, 3)
        val json = json()
        assertEquals("1", json.getValue("version").jsonPrimitive.content)
        val cards = json.getValue("cards").jsonObject
        assertEquals(
            listOf("knew", "unsure", "didnt-know"),
            (1..3).map { cards.getValue("a-c00$it").jsonObject.getValue("rating").jsonPrimitive.content },
        )
        assertEquals("1", cards.getValue("a-c001").jsonObject.getValue("at").jsonPrimitive.content)
    }

    @Test
    fun `AC14 each exam has its own file`() {
        ResultStore(folder).rate(ID, "a-c001", Rating.Knew, 1)
        ResultStore(folder).rate("second-exam", "b-c001", Rating.Knew, 1)
        assertEquals(setOf("$ID.json", "second-exam.json"), folder.list()!!.toSet())
        assertEquals(setOf("a-c001"), load().cards.keys)
    }

    @Test
    fun `AC15 results of ids that are not in the content, and the other results, survive a rating`() {
        folder.mkdirs()
        file.writeText(
            """{"version":1,"later":true,"cards":{"gone-c001":{"rating":"knew","at":5}},
               "questions":{"a-q001":{"result":"wrong","at":6}},"mocksTaken":{"1":7}}""",
        )
        assertFalse(load().damaged)
        ResultStore(folder).rate(ID, "new-c001", Rating.Unsure, 8)
        assertEquals(setOf("gone-c001", "new-c001"), load().cards.keys)
        val json = json()
        val question = json.getValue("questions").jsonObject.getValue("a-q001").jsonObject
        assertEquals("wrong", question.getValue("result").jsonPrimitive.content)
        assertEquals("6", question.getValue("at").jsonPrimitive.content)
        assertEquals("7", json.getValue("mocksTaken").jsonObject.getValue("1").jsonPrimitive.content)
    }

    @Test
    fun `AC16 an unreadable file is kept as bad, reported and not overwritten`() {
        folder.mkdirs()
        val bad = File(folder, "$ID.json.bad")
        for (content in listOf("", "not json", "{\"version\":2,\"cards\":{}}", "{\"version\":1,\"cards\":", "x".repeat(1_000_000))) {
            bad.delete()
            file.writeText(content)
            val store = ResultStore(folder)
            val loaded = store.load(ID)
            assertTrue("damaged: ${content.take(20)}", loaded.damaged)
            assertTrue(loaded.cards.isEmpty())
            assertEquals(content, bad.readText())
            store.rate(ID, "a-c001", Rating.Knew, 1)
            assertEquals(content, bad.readText())
            assertEquals(1, load().cards.size)
            file.delete()
        }
    }

    @Test
    fun `AC16 an unreadable file that cannot be renamed is not overwritten`() {
        folder.mkdirs()
        File(folder, "$ID.json.bad/in-the-way").mkdirs()
        file.writeText("not json")
        val store = ResultStore(folder)
        assertTrue(store.load(ID).damaged)
        assertTrue(runCatching { store.rate(ID, "a-c001", Rating.Knew, 1) }.isFailure)
        assertEquals("not json", file.readText())
    }

    @Test
    fun `AC14 an exam id that is no plain name never becomes a file name`() {
        for (bad in listOf("../outside", "a/b", "a\\b", "", "A", "x".repeat(65))) {
            runCatching { ResultStore(folder).rate(bad, "a-c001", Rating.Knew, 1) }
        }
        assertEquals(emptyList<String>(), root.walk().filter { it.isFile }.map { it.name }.toList())
        // And a good one still works.
        ResultStore(folder).rate(ID, "a-c001", Rating.Knew, 1)
        assertTrue(file.isFile)
    }

    @Test
    fun `AC17 two thousand results are stored and read`() {
        folder.mkdirs()
        val cards = (1..2_000).joinToString(",") { "\"c$it\":{\"rating\":\"knew\",\"at\":$it}" }
        file.writeText("{\"version\":1,\"cards\":{$cards}}")
        ResultStore(folder).rate(ID, "one-more", Rating.Knew, 1)
        assertEquals(2_001, load().cards.size)
    }
}
