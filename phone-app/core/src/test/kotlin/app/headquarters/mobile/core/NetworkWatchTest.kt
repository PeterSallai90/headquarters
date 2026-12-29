package app.headquarters.mobile.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val WIFI = 1
private const val MOBILE = 0
private const val VPN = 4

/** Whether the default network really changed (#116): another network id or other transports. */
class NetworkWatchTest {
    @Test
    fun `116 AC4 the first report and the same network again are no change`() {
        val watch = NetworkWatch()
        assertFalse(watch.changed(100, setOf(WIFI)))
        assertFalse(watch.changed(100, setOf(WIFI)))
        assertFalse(watch.changed(100, setOf(WIFI)))
    }

    @Test
    fun `116 AC4 another network is a change`() {
        val watch = NetworkWatch()
        watch.changed(100, setOf(WIFI))
        assertTrue(watch.changed(101, setOf(WIFI)))
        assertFalse(watch.changed(101, setOf(WIFI)))
    }

    @Test
    fun `116 AC4 with Tailscale the same network with other transports is a change`() {
        val watch = NetworkWatch()
        watch.changed(100, setOf(VPN, WIFI))
        assertTrue(watch.changed(100, setOf(VPN, MOBILE)))
        assertFalse(watch.changed(100, setOf(MOBILE, VPN)))
        assertTrue(watch.changed(100, setOf(VPN)))
    }
}
