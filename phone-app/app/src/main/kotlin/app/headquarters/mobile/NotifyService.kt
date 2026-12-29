package app.headquarters.mobile

import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import app.headquarters.mobile.core.NetworkWatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

private const val NO_NETWORK = 0L

private val TRANSPORTS = listOf(
    NetworkCapabilities.TRANSPORT_CELLULAR,
    NetworkCapabilities.TRANSPORT_WIFI,
    NetworkCapabilities.TRANSPORT_BLUETOOTH,
    NetworkCapabilities.TRANSPORT_ETHERNET,
    NetworkCapabilities.TRANSPORT_VPN,
)

/**
 * The foreground service that lets the messages be read while the app is closed (ADR 0020). It only
 * connects Android to NotifyModel. Nobody stops it from outside: it ends itself when it is not wanted,
 * because a service stopped before its startForeground ends the app.
 */
class NotifyService : Service() {
    /** Everything here runs on the main thread, where the sync lives. */
    private var scope: CoroutineScope? = null
    private var parts: AppGraph.Parts? = null
    private var lastStart = 0

    private var wakeLock: PowerManager.WakeLock? = null
    private var network: ConnectivityManager.NetworkCallback? = null
    private var screen: BroadcastReceiver? = null

    override fun onBind(intent: Intent?): IBinder? = null

    /** [intent] is null when Android starts the service again by itself. */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStart = startId
        // First, before anything is read: Android gives only a few seconds for it.
        try {
            val states = AppGraph.created?.notifications?.ongoing?.value
            startForeground(AndroidNotices.ONGOING_ID, AndroidNotices.ongoing(this, states))
        } catch (e: IllegalStateException) {
            return refused(startId)
        } catch (e: SecurityException) {
            return refused(startId)
        }
        val graph = parts ?: AppGraph.parts(this).also { parts = it }
        graph.notifications.locked(getSystemService(KeyguardManager::class.java).isKeyguardLocked)
        graph.notifications.serviceStarted()
        if (scope == null) watch(graph)
        if (!graph.notifications.wanted.value) stopSelf(startId)
        return START_STICKY
    }

    private fun refused(startId: Int): Int {
        stopSelf(startId)
        return START_NOT_STICKY
    }

    private fun watch(graph: AppGraph.Parts) {
        val model = graph.notifications
        val lock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "headquarters:notifications")
            .apply { setReferenceCounted(false) }
        wakeLock = lock
        watchNetwork(graph)
        watchScreen(graph)
        val running = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        scope = running
        // Without it the phone sleeps with the screen off, and waits and time limits stand still.
        running.launch { model.awake.collect { if (it) lock.acquire() else release() } }
        val manager = getSystemService(NotificationManager::class.java)
        running.launch {
            model.ongoing.collect {
                manager.notify(AndroidNotices.ONGOING_ID, AndroidNotices.ongoing(this@NotifyService, it))
            }
        }
        // Only a start that is not followed by a newer one is ended.
        running.launch { model.wanted.collect { if (!it) stopSelf(lastStart) } }
    }

    private fun watchNetwork(graph: AppGraph.Parts) {
        val connectivity = getSystemService(ConnectivityManager::class.java)
        val watch = NetworkWatch()
        // Started without any network: the first one that comes is a change, not the first report.
        if (connectivity.activeNetwork == null) watch.changed(NO_NETWORK, emptySet())
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                val transports = TRANSPORTS.filter(capabilities::hasTransport).toSet()
                if (watch.changed(network.networkHandle, transports)) graph.sync.networkChanged()
            }
        }
        connectivity.registerDefaultNetworkCallback(callback, Handler(Looper.getMainLooper()))
        network = callback
    }

    /** What a locked phone shows depends on this. */
    private fun watchScreen(graph: AppGraph.Parts) {
        val keyguard = getSystemService(KeyguardManager::class.java)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.action) {
                    Intent.ACTION_SCREEN_OFF -> graph.notifications.locked(true)
                    Intent.ACTION_USER_PRESENT -> graph.notifications.locked(false)
                    Intent.ACTION_SCREEN_ON -> graph.notifications.locked(keyguard.isKeyguardLocked)
                }
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        // Only Android's own broadcasts, which no other app can send: no export flag is given for those.
        registerReceiver(receiver, filter)
        screen = receiver
    }

    private fun release() {
        wakeLock?.let { if (it.isHeld) it.release() }
    }

    override fun onDestroy() {
        // Each step on its own: the wake lock must be released whatever else happens.
        scope?.cancel()
        scope = null
        release()
        network?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
        network = null
        screen?.let { runCatching { unregisterReceiver(it) } }
        screen = null
        parts?.notifications?.serviceEnded()
        super.onDestroy()
    }
}
