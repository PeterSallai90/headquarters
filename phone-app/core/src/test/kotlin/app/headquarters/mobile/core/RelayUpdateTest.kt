package app.headquarters.mobile.core

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** GET /app and GET /app/apk over HTTPS (#117). */
class RelayUpdateTest {
    private val http = RelayHttp(TestCerts.trust, timeoutMillis = 5_000)
    private val key = Secret(READ_KEY.encodeToByteArray())
    private val folder: File = Files.createTempDirectory("hq-update").toFile()
    private val target = File(folder, "download.apk")
    private val bytes = apk(100_000)
    private val size = bytes.size.toLong()

    @After
    fun clean() {
        folder.deleteRecursively()
    }

    private suspend fun app(reply: Reply) = FakeRelay { reply }.use { http.app(it.address, key) }

    private suspend fun download(reply: Reply, to: File = target, progress: (Long) -> Unit = {}) =
        FakeRelay { reply }.use { http.apk(it.address, key, size, to, progress) }

    private fun <T> status(answer: ReadAnswer<T>): RelayStatus {
        assertTrue("not a failure: $answer", answer is ReadAnswer.Failed)
        return (answer as ReadAnswer.Failed).status
    }

    private fun failed(answer: Download): RelayStatus {
        assertTrue("not a failure: $answer", answer is Download.Failed)
        return (answer as Download.Failed).status
    }

    private fun done(answer: Download): Download.Done {
        assertTrue("not done: $answer", answer is Download.Done)
        return answer as Download.Done
    }

    @Test
    fun `both calls are GET requests with the read key and nothing else`() = test {
        FakeRelay { if (it.path == "/app") Reply(200, appBody(bytes)) else Reply(200, bytes = bytes) }.use { relay ->
            http.app(relay.address, key)
            http.apk(relay.address, key, size, target) {}
            val seen = relay.requests.toList()
            assertEquals(listOf("/app", "/app/apk"), seen.map { it.path })
            assertTrue(seen.all { it.method == "GET" && it.body.isEmpty() && it.query == null })
            assertTrue(seen.all { it.headers["authorization"] == "Bearer $READ_KEY" })
            assertTrue(seen.all { "x-write-code" !in it.headers })
        }
    }

    @Test
    fun `the published app is read`() = test {
        val answer = app(Reply(200, appBody(bytes)))
        assertTrue("$answer", answer is ReadAnswer.Ok)
        val published = (answer as ReadAnswer.Ok).value
        assertEquals(APP_ID, published.applicationId)
        assertEquals(44L, published.versionCode)
        assertEquals("0.0.44", published.versionName)
        assertEquals(size, published.size)
        assertEquals(sha(bytes), published.sha256)
    }

    @Test
    fun `the largest allowed values are read`() = test {
        val answer = app(
            Reply(200, appBody(bytes, code = 2_100_000_000, name = "9999.9999.9999", size = 209_715_200)),
        )
        assertTrue("$answer", answer is ReadAnswer.Ok)
    }

    @Test
    fun `criterion 5 each invalid answer is not an answer of a relay`() = test {
        val bad = mapOf(
            "not JSON" to "<html>",
            "a list" to "[]",
            "no app" to "{}",
            "app is text" to """{"app":"x"}""",
            "no application ID" to appBody(bytes, id = null),
            "application ID is a number" to appBody(bytes, id = 5),
            "version code 0" to appBody(bytes, code = 0),
            "version code too high" to appBody(bytes, code = 2_100_000_001L),
            "version code with a fraction" to appBody(bytes, code = 44.5),
            "version code as text" to appBody(bytes, code = "44"),
            "short version name" to appBody(bytes, name = "0.44"),
            "long part in the version name" to appBody(bytes, name = "0.0.44444"),
            "words as version name" to appBody(bytes, name = "newest"),
            "size 0" to appBody(bytes, size = 0),
            "size over 200 MB" to appBody(bytes, size = 209_715_201),
            "size as text" to appBody(bytes, size = "5"),
            "short hash" to appBody(bytes, sha256 = "a".repeat(63)),
            "upper case hash" to appBody(bytes, sha256 = "A".repeat(64)),
            "a path as hash" to appBody(bytes, sha256 = "../x"),
            "no hash" to appBody(bytes, sha256 = null),
        )
        for ((what, body) in bad) {
            val answer = app(Reply(200, body))
            assertTrue("$what: $answer", answer is ReadAnswer.Failed)
            assertEquals(what, RelayStatus.NotARelay, status(answer))
        }
    }

    @Test
    fun `criterion 5 the statuses of GET app`() = test {
        assertTrue(app(Reply(404, """{"error":"not found"}""")) is ReadAnswer.Missing)
        assertEquals(RelayStatus.KeyRejected, status(app(Reply(401))))
        assertEquals(RelayStatus.Locked(10), status(app(Reply(429, headers = mapOf("Retry-After" to "600")))))
        assertEquals(RelayStatus.NotARelay, status(app(Reply(500))))
        assertEquals(RelayStatus.Offline, status(http.app(offAddress(), key)))
    }

    @Test
    fun `a download is stored with its size and hash and tells its progress`() = test {
        val steps = CopyOnWriteArrayList<Long>()
        val answer = done(download(Reply(200, bytes = bytes)) { steps.add(it) })
        assertEquals(size, answer.size)
        assertEquals(sha(bytes), answer.sha256)
        assertArrayEquals(bytes, target.readBytes())
        assertEquals(size, steps.last())
        assertEquals(steps.sorted(), steps.toList())
    }

    @Test
    fun `criterion 1 another announced length stores nothing`() = test {
        for (length in listOf(size - 1, size + 1)) {
            val answer = done(download(Reply(200, bytes = bytes.copyOf(length.toInt()))))
            assertEquals(length, answer.size)
            assertEquals("", answer.sha256)
            assertFalse(target.exists())
        }
    }

    @Test
    fun `criterion 1 without a length a longer download stops after one byte too many`() = test {
        val answer = done(download(Reply(200, bytes = bytes + ByteArray(1_000_000), chunked = true)))
        assertTrue("${answer.size}", answer.size != size)
        assertTrue("${target.length()} stored", !target.exists() || target.length() <= size + 1)
    }

    @Test
    fun `a connection that ends early is offline`() = test {
        val answer = download(Reply(200, bytes = bytes.copyOf(100), declared = size))
        assertEquals(RelayStatus.Offline, failed(answer))
    }

    @Test
    fun `criterion 5 the statuses of the download`() = test {
        assertEquals(Download.Gone, download(Reply(404)))
        assertEquals(Download.Gone, download(Reply(500)))
        assertEquals(RelayStatus.KeyRejected, failed(download(Reply(401))))
        assertEquals(
            RelayStatus.Locked(10),
            failed(download(Reply(429, headers = mapOf("Retry-After" to "600")))),
        )
        assertEquals(RelayStatus.NotARelay, failed(download(Reply(418))))
        assertEquals(RelayStatus.Offline, failed(http.apk(offAddress(), key, size, target) {}))
        assertFalse(target.exists())
    }

    @Test
    fun `a busy PC is asked once and a redirect is not followed`() = test {
        FakeRelay { Reply(503, headers = mapOf("Retry-After" to "0")) }.use {
            assertEquals(Download.Busy, http.apk(it.address, key, size, target) {})
            assertEquals(1, it.requests.size)
        }
        FakeRelay { Reply(302, headers = mapOf("Location" to "/app/apk")) }.use {
            assertEquals(RelayStatus.NotARelay, failed(http.apk(it.address, key, size, target) {}))
            assertEquals(1, it.requests.size)
        }
    }

    @Test
    fun `a file that cannot be written is NotStored`() = test {
        assertEquals(Download.NotStored, download(Reply(200, bytes = bytes), to = folder))
    }

    @Test
    fun `a cancelled download leaves no file`() = test {
        val stalled = Stalled(bytes, 1_000)
        FakeRelay { stalled.reply }.use { relay ->
            val job = launch(Dispatchers.Default) { http.apk(relay.address, key, size, target) {} }
            until("the request") { relay.requests.size == 1 }
            job.cancelAndJoin()
            stalled.release()
            until("the file to be deleted") { !target.exists() }
        }
    }
}
