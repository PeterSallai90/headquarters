package app.headquarters.mobile.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RelayWriterTest {
    private suspend fun withPc(
        reply: Reply = acceptedReply(),
        timeoutMillis: Long = 5_000,
        block: suspend (Rig, FakeRelay, PcId) -> Unit,
    ) {
        FakeRelay { reply }.use { relay ->
            Rig(timeoutMillis = timeoutMillis).use { rig ->
                block(rig, relay, rig.add("a", relay.address, name = "Desk"))
            }
        }
    }

    private suspend fun Rig.check(pc: PcId) = writer.send(pc, WriteRequest.CheckWriteCode)

    private suspend fun resultFor(reply: Reply): WriteResult {
        var result: WriteResult? = null
        withPc(reply) { rig, relay, pc ->
            result = rig.check(pc)
            assertEquals("exactly one request", 1, relay.requests.size)
        }
        return result!!
    }

    @Test
    fun `AC11 Check write code sends exactly one delete of an impossible id`() = test {
        withPc { rig, relay, pc ->
            assertEquals(WriteResult.Accepted, rig.check(pc))
            val request = relay.requests.single()
            assertEquals("POST", request.method)
            assertEquals("/delete", request.path)
            assertNull(request.query)
            assertEquals("Bearer $READ_KEY", request.headers["authorization"])
            assertEquals(WRITE_CODE, request.headers["x-write-code"])
            assertTrue(request.headers.getValue("content-type").startsWith("application/json"))
            assertEquals("""{"id":"check_write_code"}""", request.body.filterNot { it.isWhitespace() })
        }
    }

    @Test
    fun `AC11 403 is a rejected write code`() = test {
        assertEquals(WriteResult.CodeRejected, resultFor(Reply(403, """{"error":"forbidden"}""")))
    }

    @Test
    fun `AC11 a 404 that is not the relay's does not count as accepted`() = test {
        for (body in listOf("", "404 page not found", "<html></html>", """{"error":"other"}""")) {
            assertEquals(body, WriteResult.Failed(RelayStatus.NotARelay), resultFor(Reply(404, body)))
        }
    }

    @Test
    fun `AC11 401, 429 and other answers are reported as the status`() = test {
        assertEquals(WriteResult.Failed(RelayStatus.KeyRejected), resultFor(Reply(401)))
        assertEquals(
            WriteResult.Failed(RelayStatus.Locked(10)),
            resultFor(Reply(429, headers = mapOf("Retry-After" to "600"))),
        )
        for (code in listOf(200, 500, 502)) {
            assertEquals(WriteResult.Failed(RelayStatus.NotARelay), resultFor(Reply(code, """{"id":"x"}""")))
        }
    }

    @Test
    fun `AC11 offline and certificate error are reported as the status`() = test {
        Rig().use { rig ->
            val pc = rig.add("a", "https://no-such-host.invalid")
            assertEquals(WriteResult.Failed(RelayStatus.Offline), rig.check(pc))
        }
        FakeRelay(TestCerts.expired) { acceptedReply() }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                assertEquals(WriteResult.Failed(RelayStatus.CertificateError), rig.check(pc))
                assertEquals("no headers reach the server", 0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC10 the prompt names the PC and its host, and the code is wiped after sending`() = test {
        withPc { rig, relay, pc ->
            rig.check(pc)
            val prompt = rig.vault.opens.single()
            val text = prompt.title + " " + prompt.subtitle
            assertTrue(text, "Desk" in text)
            assertTrue(text, "127.0.0.1" in text)
            assertEquals(1, relay.requests.size)
            assertTrue(rig.vault.handedOut.single().all { it == 0.toByte() })
        }
    }

    @Test
    fun `AC10 two writes in a row ask for the fingerprint twice`() = test {
        withPc { rig, relay, pc ->
            rig.check(pc)
            rig.check(pc)
            assertEquals(2, rig.vault.opens.size)
            assertEquals(2, relay.requests.size)
        }
    }

    @Test
    fun `AC10 two writes at once are asked one after the other`() = test {
        withPc { rig, relay, pc ->
            val gate = CompletableDeferred<Unit>()
            rig.vault.gate = gate
            val first = async(Dispatchers.Default) { rig.check(pc) }
            val second = async(Dispatchers.Default) { rig.check(pc) }
            until("the first prompt") { rig.vault.opens.size == 1 }
            delay(300)
            assertEquals("no second prompt on top of the first", 1, rig.vault.opens.size)
            assertEquals(0, relay.requests.size)
            gate.complete(Unit)
            assertEquals(WriteResult.Accepted, first.await())
            assertEquals(WriteResult.Accepted, second.await())
            assertEquals(2, rig.vault.opens.size)
            assertEquals(2, relay.requests.size)
        }
    }

    @Test
    fun `AC10 cancel, failure, too many attempts and an unavailable sensor send nothing`() = test {
        val cases = mapOf(
            OpenResult.Cancelled to WriteResult.Cancelled,
            OpenResult.TooManyAttempts to WriteResult.TooManyAttempts,
            OpenResult.Unavailable to WriteResult.Unavailable,
            OpenResult.NoneEnrolled to WriteResult.NoneEnrolled,
        )
        for ((answer, expected) in cases) {
            withPc { rig, relay, pc ->
                rig.vault.openAnswer = answer
                assertEquals(expected, rig.check(pc))
                assertEquals(0, relay.requests.size)
                assertTrue("the code stays", rig.stored(pc).writeCode != null)
            }
        }
    }

    @Test
    fun `AC10 without a usable sensor or enrolled fingerprint there is no prompt and no request`() = test {
        val cases = mapOf(
            FingerprintAvailability.NoneEnrolled to WriteResult.NoneEnrolled,
            FingerprintAvailability.Unavailable to WriteResult.Unavailable,
        )
        for ((availability, expected) in cases) {
            withPc { rig, relay, pc ->
                rig.vault.availability = availability
                assertEquals(expected, rig.check(pc))
                assertEquals(0, rig.vault.opens.size)
                assertEquals(0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC10 a write cancelled while the prompt is open sends nothing`() = test {
        withPc { rig, relay, pc ->
            val gate = CompletableDeferred<Unit>()
            rig.vault.gate = gate
            val write = launch(Dispatchers.Default) { rig.check(pc) }
            until("the prompt") { rig.vault.opens.size == 1 }
            write.cancel()
            gate.complete(Unit)
            write.join()
            delay(300)
            assertEquals(0, relay.requests.size)
            rig.vault.gate = null
            assertEquals("the path is free again", WriteResult.Accepted, rig.check(pc))
        }
    }

    @Test
    fun `AC3 a PC without a write code is read-only`() = test {
        FakeRelay { acceptedReply() }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address, writeCode = null)
                assertEquals(WriteResult.NoWriteCode, rig.check(pc))
                assertEquals(0, rig.vault.opens.size)
                assertEquals(0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC12 changed fingerprints delete the unreadable code and keep the PC`() = test {
        withPc { rig, relay, pc ->
            rig.vault.openAnswer = OpenResult.MustReenter
            assertEquals(WriteResult.MustReenter, rig.check(pc))
            assertEquals(0, relay.requests.size)
            assertEquals(listOf(pc), rig.vault.deleted.toList())
            val stored = rig.stored(pc)
            assertNull(stored.writeCode)
            assertTrue(stored.writeCodeLost)
            assertEquals("Desk", stored.name)
            assertTrue(stored.readKey.ct.isNotEmpty())
        }
    }

    @Test
    fun `AC4 a stored write code that equals the read key is refused at the next write`() = test {
        FakeRelay { acceptedReply() }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address, readKey = READ_KEY, writeCode = READ_KEY)
                assertEquals(WriteResult.SameAsReadKey, rig.check(pc))
                assertEquals(0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC8 a read key that cannot be decrypted sends nothing`() = test {
        withPc { rig, relay, pc ->
            rig.box.broken = true
            assertFalse(rig.check(pc) == WriteResult.Accepted)
            assertEquals(0, relay.requests.size)
        }
    }

    @Test
    fun `AC10 success sends one request even when the relay says 503 with Retry-After 0`() = test {
        assertEquals(
            WriteResult.Failed(RelayStatus.NotARelay),
            resultFor(Reply(503, headers = mapOf("Retry-After" to "0"))),
        )
    }

    @Test
    fun `AC10 a redirected write is not sent to the other server`() = test {
        FakeRelay { acceptedReply() }.use { target ->
            val result = resultFor(Reply(307, headers = mapOf("Location" to "${target.address}/delete")))
            assertEquals(WriteResult.Failed(RelayStatus.NotARelay), result)
            assertEquals(0, target.requests.size)
        }
    }

    @Test
    fun `AC6 a write whose connection drops is not sent again`() = test {
        withPc(Reply(0, drop = true)) { rig, relay, pc ->
            assertTrue(rig.check(pc) is WriteResult.Failed)
            delay(300)
            assertEquals(1, relay.requests.size)
        }
    }

    @Test
    fun `AC6 a write without an answer ends as offline after one request`() = test {
        val release = CountDownLatch(1)
        FakeRelay { release.await(20, TimeUnit.SECONDS); acceptedReply() }.use { relay ->
            Rig(timeoutMillis = 500).use { rig ->
                val pc = rig.add("a", relay.address)
                assertEquals(WriteResult.Failed(RelayStatus.Offline), rig.check(pc))
                assertEquals(1, relay.requests.size)
                release.countDown()
            }
        }
    }

    @Test
    fun `AC6 after a write answered 401 or 429 nothing is sent automatically`() = test {
        for (reply in listOf(Reply(401), Reply(429, headers = mapOf("Retry-After" to "600")))) {
            withPc(reply) { rig, relay, pc ->
                rig.check(pc)
                rig.newChecker().checkAll(manual = false)
                assertEquals("after ${reply.status}", 1, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC6 after a rejected write code nothing with a write code is sent by itself`() = test {
        withPc(Reply(403)) { rig, relay, pc ->
            rig.check(pc)
            rig.newChecker().checkAll(manual = false)
            assertEquals(1, relay.requests.count { it.method == "POST" })
            assertEquals(1, relay.requests.count { "x-write-code" in it.headers })
        }
    }
}
