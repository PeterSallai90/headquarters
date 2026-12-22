package app.headquarters.mobile.core

import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

private const val HARD = "  Árvíztűrő tükörfúrógép \uD83D\uDE00 <b>x</b>\n\t\"q\" \\ https://example.invalid/?a=1&c=2  "

/** Answer, new message and delete over HTTPS (#138). The limits here only turn a hang into a failure. */
class RelayWriteTest {
    private val answer = WriteRequest.Answer("q1", PrivateText(HARD))
    private val newMessage = WriteRequest.NewMessage("Project C", "P", PrivateText(HARD))
    private val delete = WriteRequest.Delete("q1")

    private fun accepted(request: Received) = when (request.path) {
        "/message" -> Reply(201, """{"id":"m1"}""")
        else -> Reply(200, """{"id":"q1"}""")
    }

    private suspend fun resultFor(request: WriteRequest, reply: Reply): WriteResult =
        FakeRelay { reply }.use { relay ->
            Rig().use { rig ->
                val result = rig.writer.send(rig.add("a", relay.address), request)
                delay(100)
                assertEquals("exactly one request", 1, relay.requests.size)
                result
            }
        }

    /** As the relay reads it: the value of one string field. */
    private fun field(body: String, name: String): String? =
        kotlinx.serialization.json.Json.parseToJsonElement(body)
            .let { (it as kotlinx.serialization.json.JsonObject)[name].string() }

    private fun names(body: String): Set<String> =
        (kotlinx.serialization.json.Json.parseToJsonElement(body) as kotlinx.serialization.json.JsonObject).keys

    @Test
    fun `AC7 each write has its path and body, and the text arrives unchanged`() = test {
        FakeRelay { accepted(it) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address, name = "Desk")
                assertEquals(WriteResult.Accepted, rig.writer.send(pc, answer))
                assertEquals(WriteResult.Created("m1"), rig.writer.send(pc, newMessage))
                assertEquals(
                    WriteResult.Created("m1"),
                    rig.writer.send(pc, WriteRequest.NewMessage(null, null, PrivateText("x"))),
                )
                assertEquals(WriteResult.Accepted, rig.writer.send(pc, delete))
                val seen = relay.requests.toList()
                assertEquals(listOf("/answer", "/message", "/message", "/delete"), seen.map { it.path })
                assertTrue(seen.all { it.method == "POST" && it.query == null })
                assertTrue(seen.all { it.headers["authorization"] == "Bearer $READ_KEY" })
                assertTrue(seen.all { it.headers["x-write-code"] == WRITE_CODE })
                assertEquals(setOf("id", "text"), names(seen[0].body))
                assertEquals("q1", field(seen[0].body, "id"))
                assertEquals(HARD, field(seen[0].body, "text"))
                assertEquals(setOf("text", "session", "account"), names(seen[1].body))
                assertEquals("Project C", field(seen[1].body, "session"))
                assertEquals("P", field(seen[1].body, "account"))
                assertEquals(HARD, field(seen[1].body, "text"))
                assertTrue("sent as UTF-8, not escaped", "Árvíztűrő" in seen[1].body && "\uD83D\uDE00" in seen[1].body)
                assertEquals(setOf("text"), names(seen[2].body))
                assertEquals(setOf("id"), names(seen[3].body))
                assertEquals(4, rig.vault.opens.size)
                assertEquals(
                    listOf("Answer question", "Send message", "Send message", "Delete message"),
                    rig.vault.opens.map { it.title },
                )
                assertTrue(rig.vault.opens.all { "Desk" in it.subtitle && "127.0.0.1" in it.subtitle })
                assertTrue(rig.vault.opens.none { "Árvíz" in it.title + it.subtitle })
            }
        }
    }

    @Test
    fun `AC3 the answers of the relay are told apart`() = test {
        fun reply(code: Int, error: String) = Reply(code, """{"error":"$error"}""")
        val cases = listOf(
            Triple(answer, reply(409, "already answered"), WriteResult.NotOpen(notice = false)),
            Triple(answer, reply(409, "not a question"), WriteResult.NotOpen(notice = true)),
            Triple(answer, reply(404, "not found"), WriteResult.Gone),
            Triple(delete, reply(404, "not found"), WriteResult.Gone),
            Triple(answer, reply(403, "forbidden"), WriteResult.CodeRejected),
            Triple(newMessage, reply(403, "forbidden"), WriteResult.CodeRejected),
            Triple(answer, reply(503, "busy"), WriteResult.Busy),
            Triple(newMessage, reply(400, "invalid"), WriteResult.Refused),
            Triple(newMessage, reply(413, "too large"), WriteResult.Refused),
            Triple(answer, Reply(401), WriteResult.Failed(RelayStatus.KeyRejected)),
            Triple(
                delete,
                Reply(429, headers = mapOf("Retry-After" to "600")),
                WriteResult.Failed(RelayStatus.Locked(10)),
            ),
        )
        for ((request, reply, expected) in cases) {
            assertEquals("$request ${reply.status} ${reply.body}", expected, resultFor(request, reply))
        }
    }

    @Test
    fun `AC3 an unclear answer after sending is not sure`() = test {
        val replies = listOf(
            Reply(500, """{"error":"failed"}"""),
            Reply(502),
            Reply(307, headers = mapOf("Location" to "https://other.invalid/answer")),
            Reply(200, "<html></html>"),
            Reply(200, """{"id":"another"}"""),
            Reply(404, "404 page not found"),
            Reply(0, drop = true),
        )
        for (reply in replies) assertEquals("${reply.status}", WriteResult.Unsure, resultFor(answer, reply))
        assertEquals(WriteResult.Unsure, resultFor(newMessage, Reply(201, "{}")))
        assertEquals(WriteResult.Unsure, resultFor(newMessage, Reply(0, drop = true)))
    }

    @Test
    fun `AC3 an unreachable PC or a bad certificate fails before anything is sent`() = test {
        val port = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
        Rig().use { rig ->
            val pc = rig.add("a", "https://127.0.0.1:$port")
            assertEquals(WriteResult.Failed(RelayStatus.Offline), rig.writer.send(pc, answer))
        }
        FakeRelay(TestCerts.expired) { accepted(it) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                assertEquals(WriteResult.Failed(RelayStatus.CertificateError), rig.writer.send(pc, answer))
                assertEquals(0, relay.requests.size)
            }
        }
    }

    private suspend fun timed(request: WriteRequest, writeMillis: Long, answersAfter: Long): WriteResult {
        val never = CountDownLatch(1)
        return FakeRelay {
            never.await(answersAfter, TimeUnit.MILLISECONDS)
            Reply(200, """{"id":"q1"}""")
        }.use { relay ->
            Rig().use { rig ->
                val http = RelayHttp(TestCerts.trust, timeoutMillis = 1_000, writeMillis = writeMillis)
                val writer = RelayWriter(rig.store, rig.box, rig.vault, http) { rig.time }
                val result = writer.send(rig.add("a", relay.address), request)
                assertEquals(1, relay.requests.size)
                result
            }
        }
    }

    @Test
    fun `AC3 a write waits longer than a check, and a later end is not sure`() = test {
        assertEquals(WriteResult.Accepted, timed(answer, writeMillis = 10_000, answersAfter = 2_000))
        assertEquals(WriteResult.Accepted, timed(delete, writeMillis = 10_000, answersAfter = 2_000))
        assertEquals(WriteResult.Unsure, timed(answer, writeMillis = 1_500, answersAfter = 4_000))
        // "Check write code" keeps the short limit.
        assertEquals(
            WriteResult.Failed(RelayStatus.Offline),
            timed(WriteRequest.CheckWriteCode, writeMillis = 10_000, answersAfter = 2_000),
        )
    }

    @Test
    fun `AC1 the last look runs after the fingerprint, and no means nothing is sent`() = test {
        FakeRelay { accepted(it) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                val caller = Thread.currentThread()
                var prompts = -1
                var thread: Thread? = null
                val result = rig.writer.send(pc, answer) {
                    prompts = rig.vault.opens.size
                    thread = Thread.currentThread()
                    false
                }
                assertEquals(WriteResult.Withdrawn, result)
                assertEquals(1, prompts)
                assertSame(caller, thread)
                assertEquals(0, relay.requests.size)
                assertTrue("the code is wiped", rig.vault.handedOut.single().all { it == 0.toByte() })
            }
        }
    }

    @Test
    fun `AC1 a cancelled fingerprint sends nothing and asks no last look`() = test {
        FakeRelay { accepted(it) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                rig.vault.openAnswer = OpenResult.Cancelled
                var looked = false
                assertEquals(WriteResult.Cancelled, rig.writer.send(pc, answer) { looked = true; true })
                assertEquals(false, looked)
                assertEquals(0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC6 after a write answered 401 nothing is sent automatically`() = test {
        FakeRelay { Reply(401) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                rig.writer.send(pc, newMessage)
                rig.newChecker().checkAll(manual = false)
                assertTrue(rig.stored(pc).readKeyRejected)
                assertEquals(1, relay.requests.size)
            }
        }
    }
}
