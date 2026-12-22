package app.headquarters.mobile.core

import java.io.IOException
import java.net.URI
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The test rig itself, without app code: passes from the start, so that a failure elsewhere is not
 * a broken certificate or fake relay.
 */
class FixtureTest {
    private fun get(address: String): Int {
        val connection = URI("$address/events").toURL().openConnection() as HttpsURLConnection
        connection.sslSocketFactory =
            SSLContext.getInstance("TLS").apply { init(null, arrayOf(TestCerts.trust), null) }.socketFactory
        connection.connectTimeout = 5_000
        connection.readTimeout = 5_000
        return connection.responseCode
    }

    @Test
    fun `rig the fake relay with the valid certificate answers`() {
        FakeRelay { connectedReply() }.use { relay ->
            assertEquals(200, get(relay.address))
            assertEquals("/events", relay.requests.single().path)
        }
    }

    @Test
    fun `rig the fake relay can drop a connection without an answer`() {
        FakeRelay { Reply(0, drop = true) }.use { relay ->
            assertThrows(IOException::class.java) { get(relay.address) }
            assertTrue(relay.requests.isNotEmpty())
        }
    }

    @Test
    fun `rig the expired, wrong name and self-signed certificates are refused`() {
        for (keys in listOf(TestCerts.expired, TestCerts.wrongName, TestCerts.selfSigned)) {
            FakeRelay(keys) { connectedReply() }.use { relay ->
                assertThrows(SSLException::class.java) { get(relay.address) }
                assertEquals(0, relay.requests.size)
            }
        }
    }
}
