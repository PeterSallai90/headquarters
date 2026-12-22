package app.headquarters.mobile.core

import java.util.concurrent.TimeUnit
import java.util.concurrent.CountDownLatch
import java.time.ZoneOffset
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
private const val HARD = "Árvíztűrő \uD83D\uDE00 <b>x</b> https://example.invalid/a?b=1&c=2\nsecond\t\"quoted\""

/** The reading calls over HTTPS. The limits here only turn a hang into a failure. */
class RelayReadsTest {
    private val http = RelayHttp(TestCerts.trust, timeoutMillis = 5_000)
    private val key = Secret(READ_KEY.encodeToByteArray())

    private suspend fun <T> against(reply: Reply, call: suspend (String) -> ReadAnswer<T>): ReadAnswer<T> =
        FakeRelay { reply }.use { call(it.address) }

    private fun <T> ok(answer: ReadAnswer<T>): T {
        assertTrue("not an answer: $answer", answer is ReadAnswer.Ok)
        return (answer as ReadAnswer.Ok).value
    }

    private fun <T> status(answer: ReadAnswer<T>): RelayStatus {
        assertTrue("not a failure: $answer", answer is ReadAnswer.Failed)
        return (answer as ReadAnswer.Failed).status
    }

    @Test
    fun `AC12 the four calls are GET requests with the read key and nothing else`() = test {
        val fake = ChannelFake(ID)
        FakeRelay { fake.http(it) }.use { relay ->
            http.info(relay.address, key)
            http.presence(relay.address, key)
            http.messages(relay.address, key, limit = 50, offset = 100, open = false)
            http.messages(relay.address, key, limit = 25, offset = 0, open = true)
            http.changes(relay.address, key, "v1.3.", waitSeconds = 25)
            val seen = relay.requests.toList()
            assertEquals(listOf("/info", "/presence", "/messages", "/messages", "/events"), seen.map { it.path })
            assertTrue(seen.all { it.method == "GET" && it.body.isEmpty() })
            assertTrue(seen.all { it.headers["authorization"] == "Bearer $READ_KEY" })
            assertTrue(seen.all { "x-write-code" !in it.headers })
            fun query(i: Int) = seen[i].query!!.split('&').toSet()
            assertEquals(setOf("limit=50", "offset=100"), query(2))
            assertEquals(setOf("limit=25", "offset=0", "open=1"), query(3))
            assertEquals(setOf("after=v1.3.", "wait=25"), query(4))
        }
    }

    @Test
    fun `AC7 text, choices and the answer come through unchanged`() = test {
        val fake = ChannelFake(ID)
        val sent = message(
            "x", "Árvíz", HARD, kind = "question", state = "answered", choices = listOf(HARD),
            answer = Answer(PrivateText(HARD), "voice", created(2)),
        )
        fake.put(message("old"), sent)
        FakeRelay { fake.http(it) }.use { relay ->
            val page = ok(http.messages(relay.address, key, 50, 0, false))
            assertEquals(listOf("x", "old"), page.messages.map { it.id })
            assertEquals(sent, page.messages.first())
            assertEquals("v1.1.", page.cursor)
            assertNull(page.nextOffset)
            assertEquals(1, ok(http.messages(relay.address, key, 1, 0, false)).nextOffset)
            val changes = ok(http.changes(relay.address, key, "v1.0.", 0))
            assertEquals(2, changes.messages.size)
            assertEquals(false, changes.reset)
        }
    }

    @Test
    fun `AC3 reset is read, and unknown fields are ignored`() = test {
        val body = """{"cursor":"v1.9.","messages":[],"reset":true,"later":{"a":1}}"""
        assertTrue(ok(against(Reply(200, body)) { http.changes(it, key, "v1.1.", 0) }).reset)
    }

    @Test
    fun `AC5 a wrong field type gives the default and a message without a valid id is skipped`() = test {
        val long = "i".repeat(65)
        val body = """{"cursor":"v1.1.","nextOffset":null,"messages":[
            {"id":"good","session":5,"account":7,"text":["x"],"choices":"no","from":{},"created":1,"state":null,"kind":3,
             "answer":"yes","extra":[1]},
            {"session":"no id","text":"t"},{"id":5},{"id":""},{"id":"$long"},{"id":"last","text":"kept"}]}"""
        val page = ok(against(Reply(200, body)) { http.messages(it, key, 50, 0, false) })
        assertEquals(listOf("good", "last"), page.messages.map { it.id })
        val bad = page.messages.first()
        assertEquals("", bad.session)
        assertEquals("", bad.text.value)
        assertTrue(bad.choices.isEmpty())
        assertNull(bad.account)
        assertNull(bad.kind)
        assertNull(bad.answer)
    }

    @Test
    fun `AC5 an answer without a v1 cursor or a message list is not a channel relay`() = test {
        for (body in listOf("", "<html>", "[]", "{}", """{"cursor":"v1.0."}""", """{"cursor":"v2.0.","messages":[]}""",
            """{"cursor":5,"messages":[]}""", """{"cursor":"v1.0.","messages":{}}""")) {
            val answer = against(Reply(200, body)) { http.messages(it, key, 50, 0, false) }
            assertEquals(body, RelayStatus.NotARelay, status(answer))
        }
    }

    @Test
    fun `AC5 an answer of over 64 KB and up to 16 MB is accepted`() = test {
        val text = "y".repeat(3_000_000)
        val body = """{"cursor":"v1.1.","messages":[{"id":"a","text":"$text"}],"nextOffset":null}"""
        val page = ok(against(Reply(200, body)) { http.messages(it, key, 50, 0, false) })
        assertEquals(text.length, page.messages.single().text.value.length)
    }

    @Test
    fun `AC5 an answer of more than 16 MB is too large`() = test {
        val body = """{"cursor":"v1.1.","messages":[{"id":"a","text":"${"y".repeat(17 * 1024 * 1024)}"}]}"""
        assertTrue(against(Reply(200, body)) { http.messages(it, key, 50, 0, false) } === ReadAnswer.TooLarge)
        assertTrue(against(Reply(200, body)) { http.changes(it, key, "v1.0.", 0) } === ReadAnswer.TooLarge)
    }

    @Test
    fun `AC9 401 and 429 are told as such`() = test {
        assertEquals(RelayStatus.KeyRejected, status(against(Reply(401)) { http.info(it, key) }))
        assertEquals(RelayStatus.KeyRejected, status(against(Reply(401)) { http.messages(it, key, 50, 0, false) }))
        val locked = Reply(429, headers = mapOf("Retry-After" to "600"))
        assertEquals(RelayStatus.Locked(10), status(against(locked) { http.changes(it, key, "v1.0.", 0) }))
        assertEquals(RelayStatus.Locked(10), status(against(locked) { http.presence(it, key) }))
    }

    @Test
    fun `AC11 404 means the relay does not have the call, 400 that it refuses the cursor`() = test {
        val missing = Reply(404, """{"error":"not found"}""")
        assertTrue(against(missing) { http.info(it, key) } === ReadAnswer.Missing)
        assertTrue(against(missing) { http.presence(it, key) } === ReadAnswer.Missing)
        assertTrue(against(Reply(400)) { http.changes(it, key, "v1.0.", 0) } === ReadAnswer.BadCursor)
    }

    @Test
    fun `AC11 the PC id is read in lower case, and one that is no UUID counts as missing`() = test {
        val upper = Reply(200, """{"machine":{"id":"${ID.uppercase()}","label":"box"}}""")
        assertEquals(ID, ok(against(upper) { http.info(it, key) }))
        for (body in listOf("""{"machine":{"id":"desk"}}""", """{"machine":{}}""", """{"machine":{"id":5}}""")) {
            assertTrue(body, against(Reply(200, body)) { http.info(it, key) } === ReadAnswer.Missing)
        }
    }

    @Test
    fun `AC10 presence gives the listeners with their accounts and the state of each account`() = test {
        val body = """{"sessions":[{"session":"Project  C (phone)","account":"C","state":"listening"},
            {"session":"Árvíz","account":"P","state":"listening"}],
            "accounts":{"C":"listening","P":"listening","L":"stored, nobody listening"}}"""
        val presence = ok(against(Reply(200, body)) { http.presence(it, key) })
        assertEquals(listOf("project c", "árvíz"), presence.sessions.map { it.key })
        assertEquals(listOf("Project  C (phone)", "Árvíz"), presence.sessions.map { it.session })
        assertEquals(listOf("C", "P"), presence.sessions.map { it.account })
        assertEquals(mapOf("C" to true, "P" to true, "L" to false), presence.accounts)
    }

    @Test
    fun `AC6 missing or malformed account states are derived from the listed sessions`() = test {
        val sessions = """"sessions":[{"session":"Alpha","account":"P","state":"listening"}]"""
        for (body in listOf("{$sessions}", """{$sessions,"accounts":"no"}""")) {
            val accounts = ok(against(Reply(200, body)) { http.presence(it, key) }).accounts
            assertEquals(body, listOf("P"), accounts.filterValues { it }.keys.toList())
        }
    }

    @Test
    fun `AC4 a long poll may take longer than the time limit of the status check`() = test {
        val release = CountDownLatch(1)
        val short = RelayHttp(TestCerts.trust, timeoutMillis = 500)
        FakeRelay {
            release.await(1_500, TimeUnit.MILLISECONDS)
            connectedReply()
        }.use { relay ->
            ok(short.changes(relay.address, key, "v1.0.", 25))
        }
    }

    @Test
    fun `AC2 a PC that does not answer is offline`() = test {
        RawServer().use { silent ->
            val short = RelayHttp(TestCerts.trust, timeoutMillis = 500)
            assertEquals(RelayStatus.Offline, status(short.info(silent.address, key)))
        }
    }

    @Test
    fun `AC7 one run over HTTPS shows accents and emoji unchanged, with GET requests only`() = test {
        val fake = ChannelFake(ID)
        fake.put(message("x", "Árvíz \uD83D\uDE00", HARD))
        FakeRelay { fake.http(it) }.use { relay ->
            Rig().use { rig ->
                rig.add("a", relay.address, name = "Desk")
                val main = Dispatchers.Default.limitedParallelism(1)
                val scope = CoroutineScope(SupervisorJob() + main)
                try {
                    val sync = MessageSync(rig.store, rig.box, rig.checker, rig.cache, http, scope, Dispatchers.IO) { rig.time }
                    val model = MessagesModel(sync, scope, Dispatchers.IO, ZoneOffset.UTC)
                    withContext(main) { model.show() }
                    val row = withTimeout(30_000) { model.state.first { it.threads.isNotEmpty() } }.threads.single()
                    withContext(main) { model.openThread(row.key) }
                    val view = withTimeout(30_000) { model.state.first { it.thread != null } }.thread!!
                    assertEquals("Árvíz \uD83D\uDE00", view.title)
                    assertEquals(HARD, view.text("x"))
                    until("the cache") { rig.cache.load(PcId("a"))?.messages?.singleOrNull()?.text?.value == HARD }
                    withContext(main) { model.hide() }
                    assertTrue(relay.requests.all { it.method == "GET" })
                } finally {
                    scope.cancel()
                }
            }
        }
    }
}
