package app.headquarters.mobile.core

/**
 * Says whether the default network really changed: another network or another set of transports. With
 * Tailscale the default network is the VPN, which stays the same when Wi-Fi changes to mobile data;
 * only its transports change.
 */
class NetworkWatch {
    private var last: Pair<Long, Set<Int>>? = null

    /** The first report is no change. */
    fun changed(network: Long, transports: Set<Int>): Boolean {
        val before = last
        val now = network to transports
        last = now
        return before != null && before != now
    }
}
