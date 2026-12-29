package app.headquarters.mobile

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import app.headquarters.mobile.core.Screen
import app.headquarters.mobile.ui.App

/**
 * The only screen. From the intent that started it, it reads only the two ids of a tapped
 * notification. Any app can send them, so they are only looked up in the stored messages.
 */
class MainActivity : ComponentActivity() {
    private lateinit var parts: AppGraph.Parts

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Keys typed here are not offered to a password manager or another autofill service.
        window.decorView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        AppGraph.attach(this)
        parts = AppGraph.parts(this)
        setContent {
            App(
                parts.model,
                parts.messages,
                parts.writes,
                parts.sessions,
                parts.places,
                parts.exam,
                parts.update,
                parts.notifications,
            )
        }
        // Not again after turning the phone, and not from the list of recent apps: the tap was long ago.
        val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (savedInstanceState == null && !fromHistory) tapped(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        tapped(intent)
    }

    private fun tapped(intent: Intent) {
        if (intent.action != AndroidNotices.ACTION_OPEN) return
        // Extras of another app's making may not even be readable.
        val ids = runCatching {
            intent.getStringExtra(AndroidNotices.EXTRA_PC) to intent.getStringExtra(AndroidNotices.EXTRA_MESSAGE)
        }.getOrDefault(null to null)
        if (parts.model.state.value.editor != null) parts.model.close()
        parts.messages.openFromNotification(ids.first, ids.second)
    }

    /** The messages are read while the app is visible, or while the notification service runs. */
    override fun onStart() {
        super.onStart()
        parts.messages.show()
        // Android gets a downloaded update only while the app is visible.
        parts.update.show()
    }

    override fun onStop() {
        // A write that still waits for the fingerprint is given up. Turning the phone does not come
        // here (the manifest keeps the activity), so it gives up nothing.
        parts.writes.leave()
        parts.sessions.leave()
        // Turning the phone does not stop the reading.
        if (!isChangingConfigurations) {
            parts.messages.hide()
            parts.update.hide()
        }
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        AppGraph.attach(this)
        // Also after a change in Android's settings, and after a start of the service that was refused.
        parts.notifications.look()
    }

    /** Back from the background: the list of PCs, when shown, checks its PCs again. */
    override fun onRestart() {
        super.onRestart()
        if (parts.messages.state.value.screen == Screen.Pcs) parts.model.open()
    }

    override fun onDestroy() {
        AppGraph.detach(this)
        super.onDestroy()
    }
}
