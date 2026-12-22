package app.headquarters.mobile.core

import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StatusCheckerTest {
    /** The status of one PC with this address after "Check connection". */
    private suspend fun statusOf(address: String, timeoutMillis: Long = 5_000): RelayStatus? =
        Rig(timeoutMillis = timeoutMillis).use { rig ->
            val pc = rig.add("a", address)
            rig.checker.checkAll(manual = true)
            rig.checker.statuses.value[pc]
        }

    private suspend fun statusFor(reply: Reply): RelayStatus? =
        FakeRelay { reply }.use { relay ->
            val status = statusOf(relay.address)
            assertEquals("one request only", 1, relay.requests.size)
            status
        }

    private suspend fun assertNotARelay(vararg replies: Reply) {
        for (reply in replies) {
            assertEquals("${reply.status} ${reply.body.take(60)}", RelayStatus.NotARelay, statusFor(reply))
        }
    }

    @Test
    fun `AC5 a relay that answers is connected, and no message text is asked for`() = test {
        FakeRelay { connectedReply() }.use { relay ->
            assertEquals(RelayStatus.Connected, statusOf(relay.address))
            val request = relay.requests.single()
            assertEquals("GET", request.method)
            assertEquals("/events", request.path)
            assertNull("no after, no wait for news", request.query)
            assertEquals("Bearer $READ_KEY", request.headers["authorization"])
            assertNull("reading never sends the write code", request.headers["x-write-code"])
        }
    }

    @Test
    fun `AC5 401 is key rejected`() = test {
        assertEquals(RelayStatus.KeyRejected, statusFor(Reply(401, """{"error":"unauthorized"}""")))
    }

    @Test
    fun `AC5 429 is locked with the minutes from Retry-After`() = test {
        val cases = mapOf("600" to 10, "61" to 2, "60" to 1, "1" to 1, "0" to 1, "999999999" to 1440)
        for ((header, minutes) in cases) {
            val status = statusFor(Reply(429, headers = mapOf("Retry-After" to header)))
            assertEquals("Retry-After $header", RelayStatus.Locked(minutes), status)
        }
    }

    @Test
    fun `AC5 429 without a readable Retry-After is locked for 10 minutes`() = test {
        assertEquals(RelayStatus.Locked(10), statusFor(Reply(429)))
        assertEquals(RelayStatus.Locked(10), statusFor(Reply(429, headers = mapOf("Retry-After" to "soon"))))
    }

    @Test
    fun `AC5 an unknown host is offline`() = test {
        assertEquals(RelayStatus.Offline, statusOf("https://no-such-host.invalid"))
    }

    @Test
    fun `AC5 an unreachable port is offline`() = test {
        val port = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
        assertEquals(RelayStatus.Offline, statusOf("https://127.0.0.1:$port"))
    }

    @Test
    fun `AC5 a reset connection is offline`() = test {
        RawServer { socket ->
            socket.getInputStream().read()
            socket.setSoLinger(true, 0)
            socket.close()
        }.use { assertEquals(RelayStatus.Offline, statusOf(it.address)) }
    }

    @Test
    fun `AC5 no answer within the time limit is offline, and the limit is 10 seconds`() = test {
        assertEquals(10_000L, RelayHttp().timeoutMillis)
        val release = CountDownLatch(1)
        RawServer().use { silent ->
            FakeRelay { release.await(20, TimeUnit.SECONDS); connectedReply() }.use { mute ->
                for (address in listOf(silent.address, mute.address)) {
                    val started = System.nanoTime()
                    assertEquals(RelayStatus.Offline, statusOf(address, timeoutMillis = 500))
                    assertTrue("the limit ends the check", System.nanoTime() - started < 4_000_000_000L)
                }
                release.countDown()
            }
        }
    }

    @Test
    fun `AC5 a server that does not speak TLS is not a channel relay`() = test {
        RawServer { socket ->
            socket.getInputStream().read()
            socket.getOutputStream().write("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n".encodeToByteArray())
            socket.getOutputStream().flush()
            Thread.sleep(2_000)
            socket.close()
        }.use { assertEquals(RelayStatus.NotARelay, statusOf(it.address)) }
    }

    @Test
    fun `AC5 other status codes are not a channel relay`() = test {
        assertNotARelay(
            Reply(204),
            Reply(403),
            Reply(404, """{"error":"not found"}"""),
            Reply(500),
            Reply(502, "Bad Gateway"),
            Reply(503, headers = mapOf("Retry-After" to "0")),
        )
    }

    @Test
    fun `AC5 an empty or unreadable answer is not a channel relay`() = test {
        assertNotARelay(
            Reply(200),
            Reply(200, "<html>router login</html>"),
            Reply(200, """{"cursor":"v1.0.","messages":"""),
            Reply(200, "[]"),
            Reply(200, "{}"),
            Reply(200, """{"cursor":"v2.0.","messages":[]}"""),
            Reply(200, """{"cursor":5,"messages":[]}"""),
            Reply(200, """{"cursor":"v1.0."}"""),
            Reply(200, """{"cursor":"v1.0.","messages":{}}"""),
        )
    }

    @Test
    fun `AC5 an answer of more than 64 KB is not a channel relay`() = test {
        val large = """{"cursor":"v1.0.","messages":["${"m".repeat(200_000)}"]}"""
        assertNotARelay(Reply(200, large))
    }

    @Test
    fun `AC5 a redirect is not followed and is not a channel relay`() = test {
        FakeRelay { connectedReply() }.use { target ->
            for (code in listOf(301, 302, 307, 308)) {
                val reply = Reply(code, headers = mapOf("Location" to "${target.address}/events"))
                assertEquals(RelayStatus.NotARelay, statusFor(reply))
            }
            assertEquals(0, target.requests.size)
        }
    }

    @Test
    fun `AC5 a PC whose read key cannot be decrypted does not crash the check`() = test {
        FakeRelay { connectedReply() }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                rig.box.broken = true
                rig.checker.checkAll(manual = true)
                assertEquals(0, relay.requests.size)
                assertFalse(rig.checker.statuses.value[pc] == RelayStatus.Connected)
            }
        }
    }

    @Test
    fun `AC5 without PCs the check ends at once`() = test {
        Rig().use { rig ->
            rig.checker.checkAll(manual = true)
            assertTrue(rig.checker.statuses.value.isEmpty())
        }
    }

    @Test
    fun `AC5 one PC that hangs does not delay or hide the other`() = test {
        RawServer().use { silent ->
            FakeRelay { connectedReply() }.use { relay ->
                Rig(timeoutMillis = 8_000).use { rig ->
                    val hanging = rig.add("a", silent.address)
                    val good = rig.add("b", relay.address)
                    val check = launch(Dispatchers.Default) { rig.checker.checkAll(manual = true) }
                    until("the good PC to be connected") {
                        rig.checker.statuses.value[good] == RelayStatus.Connected
                    }
                    assertTrue("the other check is still running", check.isActive)
                    assertNull(rig.checker.statuses.value[hanging])
                    until("the silent server to have the connection") { silent.connections > 0 }
                    silent.close()
                    check.join()
                    assertEquals(RelayStatus.Connected, rig.checker.statuses.value[good])
                }
            }
        }
    }

    @Test
    fun `AC5 there is one running check per PC`() = test {
        val release = CountDownLatch(1)
        FakeRelay { release.await(20, TimeUnit.SECONDS); connectedReply() }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                val first = launch(Dispatchers.Default) { rig.checker.checkAll(manual = true) }
                until("the first request") { relay.requests.size == 1 }
                val second = launch(Dispatchers.Default) { rig.checker.checkAll(manual = true) }
                delay(500)
                assertEquals(1, relay.requests.size)
                release.countDown()
                first.join()
                second.join()
                assertEquals(1, relay.requests.size)
                assertEquals(RelayStatus.Connected, rig.checker.statuses.value[pc])
            }
        }
    }

    @Test
    fun `AC5 fifty PCs are all checked`() = test {
        FakeRelay { connectedReply() }.use { relay ->
            Rig().use { rig ->
                val ids = (1..50).map { rig.add("id-$it", relay.address) }
                rig.checker.checkAll(manual = true)
                assertEquals(ids.associateWith { RelayStatus.Connected }, rig.checker.statuses.value)
            }
        }
    }

    @Test
    fun `AC6 a rejected key is not sent again automatically, also after a restart`() = test {
        FakeRelay { Reply(401) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                rig.checker.checkAll(manual = false)
                assertEquals(1, relay.requests.size)
                assertTrue(rig.stored(pc).readKeyRejected)
                rig.checker.checkAll(manual = false)
                rig.newChecker().checkAll(manual = false)
                assertEquals(1, relay.requests.size)
                assertEquals(RelayStatus.KeyRejected, rig.checker.statuses.value[pc])
            }
        }
    }

    @Test
    fun `AC6 Check connection sends a rejected key once, and success clears the rejection`() = test {
        FakeRelay { Reply(401) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                rig.checker.checkAll(manual = false)
                rig.checker.checkAll(manual = true)
                assertEquals(2, relay.requests.size)
                relay.handler = { connectedReply() }
                rig.checker.checkAll(manual = true)
                assertEquals(3, relay.requests.size)
                assertFalse(rig.stored(pc).readKeyRejected)
                rig.checker.checkAll(manual = false)
                assertEquals(4, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC6 a locked PC is not asked automatically until the time is over, also after a restart`() = test {
        FakeRelay { Reply(429, headers = mapOf("Retry-After" to "600")) }.use { relay ->
            Rig().use { rig ->
                val pc = rig.add("a", relay.address)
                rig.checker.checkAll(manual = false)
                assertEquals(1, relay.requests.size)
                rig.time += 9 * 60_000L
                rig.checker.checkAll(manual = false)
                rig.newChecker().checkAll(manual = false)
                assertEquals(1, relay.requests.size)
                rig.time += 2 * 60_000L
                relay.handler = { connectedReply() }
                rig.newChecker().checkAll(manual = false)
                assertEquals(2, relay.requests.size)
                rig.checker.checkAll(manual = false)
                assertEquals(RelayStatus.Connected, rig.checker.statuses.value[pc])
            }
        }
    }

    @Test
    fun `AC6 Check connection sends once to a locked PC`() = test {
        FakeRelay { Reply(429, headers = mapOf("Retry-After" to "600")) }.use { relay ->
            Rig().use { rig ->
                rig.add("a", relay.address)
                rig.checker.checkAll(manual = false)
                rig.checker.checkAll(manual = true)
                assertEquals(2, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC7 an expired, wrong name or self-signed certificate is a certificate error and gets no request`() = test {
        for (keys in listOf(TestCerts.expired, TestCerts.wrongName, TestCerts.selfSigned)) {
            FakeRelay(keys) { connectedReply() }.use { relay ->
                assertEquals(RelayStatus.CertificateError, statusOf(relay.address))
                assertEquals("no headers reach the server", 0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC7 an authority the phone does not know is a certificate error`() = test {
        FakeRelay { connectedReply() }.use { relay ->
            Rig(trust = null).use { rig ->
                val pc = rig.add("a", relay.address)
                rig.checker.checkAll(manual = true)
                assertEquals(RelayStatus.CertificateError, rig.checker.statuses.value[pc])
                assertEquals(0, relay.requests.size)
            }
        }
    }

    @Test
    fun `AC7 a stored plain http address is never contacted`() = test {
        RawServer().use { server ->
            Rig(timeoutMillis = 1_000).use { rig ->
                val pc = rig.add("a", server.address.replace("https://", "http://"))
                rig.checker.checkAll(manual = true)
                assertEquals(0, server.connections)
                assertFalse(rig.checker.statuses.value[pc] == RelayStatus.Connected)
            }
        }
    }
}
