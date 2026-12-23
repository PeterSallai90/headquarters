package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** `GET /starter` and the three session writes over HTTPS (#139). */
class RelayStarterTest {
    private val start = WriteRequest.StartSession("example-story", "P", "example-model")
    private val stop = WriteRequest.StopSession("s1")
    private val fresh = WriteRequest.StartFresh("s1")

    private suspend fun resultFor(request: WriteRequest, reply: Reply): WriteResult =
        FakeRelay { reply }.use { relay ->
            Rig().use { rig ->
                val result = rig.writer.send(rig.add("a", relay.address), request)
                delay(100)
                assertEquals("exactly one request", 1, relay.requests.size)
                result
            }
        }

    private fun table(request: WriteRequest, vararg rows: Pair<Reply, WriteResult>) = test {
        for ((reply, result) in rows) {
            assertEquals("$request ${reply.status} ${reply.body}", result, resultFor(request, reply))
        }
    }

    private fun refused(why: StartRefusal, stopped: Boolean?) = WriteResult.StartRefused(why, stopped)

    private fun reply(status: Int, error: String, more: String = "") = Reply(status, """{"error":"$error"$more}""")

    @Test
    fun `AC1 AC2 AC10 each write has its path, body, window title and one fingerprint`() = test {
        FakeRelay { request ->
            when (request.path) {
                "/stop" -> Reply(200, """{"id":"s1"}""")
                "/start-fresh" -> Reply(201, """{"id":"n2","state":"starting","stopped":true}""")
                else -> Reply(201, """{"id":"n1","state":"starting"}""")
            }
        }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address, name = "Desk")
                assertEquals(WriteResult.Created("n1"), rig.writer.send(pc, start))
                assertEquals(
                    WriteResult.Created("n1"),
                    rig.writer.send(pc, WriteRequest.StartSession("example-story", "C", null)),
                )
                assertEquals(WriteResult.Accepted, rig.writer.send(pc, stop))
                assertEquals(WriteResult.Created("n2"), rig.writer.send(pc, fresh))
                val seen = relay.requests.toList()
                assertEquals(listOf("/start", "/start", "/stop", "/start-fresh"), seen.map { it.path })
                assertTrue(seen.all { it.method == "POST" && it.headers["x-write-code"] == WRITE_CODE })
                assertEquals(
                    listOf(
                        """{"project":"example-story","account":"P","model":"example-model"}""",
                        """{"project":"example-story","account":"C"}""",
                        """{"id":"s1"}""",
                        """{"id":"s1"}""",
                    ),
                    seen.map { it.body },
                )
                assertEquals(
                    listOf("Start session", "Start session", "Stop session", "Start fresh"),
                    rig.vault.opens.map { it.title },
                )
                assertTrue(rig.vault.handedOut.all { bytes -> bytes.all { it == 0.toByte() } })
            }
        }
    }

    @Test
    fun `AC3 the answers of Start`() = table(
        start,
        reply(400, "project not listed") to refused(StartRefusal.NotOffered, null),
        reply(409, "already listening") to refused(StartRefusal.AlreadyListening, null),
        reply(409, "already starting") to refused(StartRefusal.AlreadyStarting, null),
        reply(409, "after wrap-up time", ""","shutdown":"23:59"""") to refused(StartRefusal.TooLate("23:59"), null),
        reply(409, "after wrap-up time", ""","shutdown":"soon <b>"""") to WriteResult.Unsure,
        reply(409, "something else") to WriteResult.Unsure,
        reply(502, "starter not set up") to refused(StartRefusal.NotSetUp, null),
        reply(502, "project folder missing") to refused(StartRefusal.FolderMissing, null),
        reply(502, "launcher failed") to refused(StartRefusal.LauncherFailed, null),
        Reply(502, "<html>bad gateway</html>") to WriteResult.Unsure,
        reply(500, "internal error") to WriteResult.Unsure,
        Reply(201, """{"state":"starting"}""") to WriteResult.Unsure,
        Reply(200, """{"id":"s1"}""") to WriteResult.Unsure,
        reply(404, "not found") to WriteResult.Unsure,
        reply(403, "forbidden") to WriteResult.CodeRejected,
        Reply(503) to WriteResult.Busy,
    )

    @Test
    fun `AC3 the answers of Stop`() = table(
        stop,
        Reply(200, """{"id":"s1"}""") to WriteResult.Accepted,
        Reply(200, """{"id":"other"}""") to WriteResult.Unsure,
        Reply(201, """{"id":"n1"}""") to WriteResult.Unsure,
        reply(400, "bad request") to WriteResult.Refused,
        reply(404, "not found") to WriteResult.Gone,
        Reply(404, "404 page not found") to WriteResult.Unsure,
        reply(500, "internal error") to WriteResult.Unsure,
        reply(502, "launcher failed") to WriteResult.Unsure,
        reply(403, "forbidden") to WriteResult.CodeRejected,
    )

    @Test
    fun `AC12 AC13 the answers of Start fresh`() {
        val no = ""","stopped":false"""
        val yes = ""","stopped":true"""
        table(
            fresh,
            Reply(201, """{"id":"n1","state":"starting","stopped":true}""") to WriteResult.Created("n1"),
            Reply(201, """{"id":"s1","state":"starting","stopped":true}""") to WriteResult.Unsure,
            Reply(200, """{"id":"s1"}""") to WriteResult.Unsure,
            reply(400, "model not offered", no) to refused(StartRefusal.NotOffered, false),
            reply(404, "not found", no) to WriteResult.Gone,
            reply(409, "already listening", no) to refused(StartRefusal.AlreadyListening, false),
            reply(409, "already starting", yes) to refused(StartRefusal.AlreadyStarting, true),
            reply(409, "after wrap-up time", ""","shutdown":"23:59"$no""") to
                refused(StartRefusal.TooLate("23:59"), false),
            reply(502, "starter not set up", no) to refused(StartRefusal.NotSetUp, false),
            reply(502, "launcher failed", yes) to refused(StartRefusal.LauncherFailed, true),
            reply(500, "not stopped", no) to WriteResult.StopFailed,
            reply(500, "internal error", yes) to refused(StartRefusal.LauncherFailed, true),
            reply(500, "internal error") to WriteResult.Unsure,
            reply(400, "bad request") to WriteResult.Unsure,
            reply(409, "already listening") to WriteResult.Unsure,
            reply(502, "launcher failed") to WriteResult.Unsure,
            reply(502, "launcher failed", ""","stopped":"true"""") to WriteResult.Unsure,
            Reply(502) to WriteResult.Unsure,
        )
    }

    @Test
    fun `AC3 AC13 a dropped answer is not sure and nothing is repeated`() = test {
        for (request in listOf(start, stop, fresh)) {
            assertEquals(WriteResult.Unsure, resultFor(request, Reply(0, drop = true)))
        }
    }

    @Test
    fun `the app waits 50 seconds for a start and 75 for a Start fresh`() {
        val http = RelayHttp()
        assertEquals(50_000L, http.startMillis)
        assertEquals(75_000L, http.startFreshMillis)
    }

    @Test
    fun `AC3 each kind of write has its own time limit, and a time-out sends one request`() = test {
        FakeRelay {
            Thread.sleep(1_500)
            when (it.path) {
                "/stop" -> Reply(200, """{"id":"s1"}""")
                "/start-fresh" -> Reply(201, """{"id":"n2","stopped":true}""")
                else -> Reply(201, """{"id":"n1"}""")
            }
        }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                suspend fun send(request: WriteRequest, message: Long, start: Long, fresh: Long): WriteResult {
                    val http = RelayHttp(
                        TestCerts.trust, timeoutMillis = 5_000, writeMillis = message, startMillis = start,
                        startFreshMillis = fresh,
                    )
                    return RelayWriter(rig.store, rig.box, rig.vault, http) { rig.time }.send(pc, request)
                }
                assertEquals(WriteResult.Created("n1"), send(start, 500, 4_000, 500))
                assertEquals(WriteResult.Created("n2"), send(fresh, 500, 500, 4_000))
                assertEquals(WriteResult.Accepted, send(stop, 4_000, 500, 500))
                assertEquals(3, relay.requests.size)
                assertEquals(WriteResult.Unsure, send(start, 4_000, 500, 4_000))
                delay(300)
                assertEquals(4, relay.requests.size)
            }
        }
    }

    @Test
    fun `a message gets its own window and is sent while a start waits for its answer`() = test {
        val answer = java.util.concurrent.CountDownLatch(1)
        FakeRelay {
            if (it.path == "/start") {
                answer.await()
                Reply(201, """{"id":"n1"}""")
            } else {
                Reply(200, """{"id":"q1"}""")
            }
        }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                val starting = async(Dispatchers.Default) { rig.writer.send(pc, start) }
                try {
                    until("the start is sent") { relay.requests.size == 1 }
                    val window = CompletableDeferred<Unit>()
                    rig.vault.gate = window
                    val delete = async(Dispatchers.Default) { rig.writer.send(pc, WriteRequest.Delete("q1")) }
                    val other = async(Dispatchers.Default) { rig.writer.send(pc, WriteRequest.Delete("q1")) }
                    until("the second window") { rig.vault.opens.size == 2 }
                    delay(300)
                    assertEquals("never two windows at once", 2, rig.vault.opens.size)
                    window.complete(Unit)
                    assertEquals(WriteResult.Accepted, delete.await())
                    assertEquals(WriteResult.Accepted, other.await())
                    assertFalse(starting.isCompleted)
                } finally {
                    answer.countDown()
                }
                assertEquals(WriteResult.Created("n1"), starting.await())
            }
        }
    }

    // ---- GET /starter ----

    private suspend fun read(reply: Reply): ReadAnswer<Starter> = FakeRelay { reply }.use { relay ->
        val answer = RelayHttp(TestCerts.trust).starter(relay.address, Secret(READ_KEY.encodeToByteArray()))
        val request = relay.requests.single()
        assertEquals("GET /starter", "${request.method} ${request.path}")
        assertEquals("Bearer $READ_KEY", request.headers["authorization"])
        assertFalse("x-write-code" in request.headers)
        answer
    }

    private suspend fun starter(body: String): Starter = (read(Reply(200, body)) as ReadAnswer.Ok<Starter>).value

    @Test
    fun `GET starter is read field by field`() = test {
        val s = starter(
            """{"configured":true,"startFresh":true,"projects":[{"id":"example-story","name":"Example Story"}],
            "accounts":["C","P"],"models":["example-model"],"sessions":[{"id":"u1","project":"example-story",
            "session":"Example Story C","account":"C","model":null,"state":"listening",
            "started":"2026-01-01T10:00:00.000Z"},{"id":"u2","project":"example-story","account":"P",
            "model":"example-model","state":"started, not listening","session":"Example Story P"},
            {"id":"u3","account":"C","state":"starting"},{"id":"u4","account":"P","state":"busy"}]}""",
        )
        assertTrue(s.configured && s.startFresh)
        assertEquals(listOf("example-story" to "Example Story"), s.projects.map { it.id to it.name })
        assertEquals(listOf("C", "P"), s.accounts)
        assertEquals(listOf("example-model"), s.models)
        assertEquals(listOf("u1", "u2", "u3", "u4"), s.sessions.map { it.id })
        assertEquals(
            listOf(SessionState.Listening, SessionState.NotListening, SessionState.Starting, SessionState.Busy),
            s.sessions.map { it.state },
        )
        assertEquals(listOf(null, "example-model"), s.sessions.take(2).map { it.model })
        assertEquals("Example Story C", s.sessions[0].session)
    }

    @Test
    fun `wrong types give defaults, and unusable entries are left out`() = test {
        val s = starter(
            """{"configured":"yes","startFresh":"true","projects":[{"name":"no id"},7,{"id":"a","name":"A"}],
            "accounts":["C","X",5],"models":{"a":1},"sessions":[{"account":"C"},null,{"id":5,"account":"C"},
            {"id":"u1","account":"X"},{"id":"u2","account":"C","state":"new state","model":7}],"extra":1}""",
        )
        assertFalse(s.configured)
        assertFalse(s.startFresh)
        assertEquals(listOf("a"), s.projects.map { it.id })
        assertEquals(listOf("C"), s.accounts)
        assertEquals(emptyList<String>(), s.models)
        assertEquals(listOf("u2"), s.sessions.map { it.id })
        assertEquals(SessionState.Busy, s.sessions.single().state)
        assertEquals(null, s.sessions.single().model)
    }

    @Test
    fun `AC15 an answer without startFresh says no support`() = test {
        assertFalse(starter("""{"configured":true,"projects":[],"accounts":[],"models":[],"sessions":[]}""").startFresh)
    }

    @Test
    fun `AC3 404 means too old, and refusals are reported as the status`() = test {
        assertTrue(read(Reply(404, """{"error":"not found"}""")) is ReadAnswer.Missing)
        fun status(answer: ReadAnswer<Starter>) = (answer as ReadAnswer.Failed).status
        assertEquals(RelayStatus.KeyRejected, status(read(Reply(401))))
        assertEquals(RelayStatus.Locked(10), status(read(Reply(429, headers = mapOf("Retry-After" to "600")))))
        assertEquals(RelayStatus.NotARelay, status(read(Reply(200, "<html></html>"))))
    }

    @Test
    fun `AC6 an answer of more than 64 KB with 200 long Hungarian names is read completely`() = test {
        val names = (0 until 200).map { "Árvíztűrő tükörfúrógép ${"ű".repeat(40)}".take(56) + " $it" }
        val projects = names.mapIndexed { i, n -> """{"id":"p$i","name":"$n","note":"${"x".repeat(400)}"}""" }
        val body = """{"configured":true,"projects":[${projects.joinToString(",")}],"accounts":["C"],
            "models":[],"sessions":[]}"""
        assertTrue(body.encodeToByteArray().size > 65_536)
        assertEquals(names, starter(body).projects.map { it.name })
    }
}
