package app.headquarters.mobile

import android.os.Bundle
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import app.headquarters.mobile.core.Screen
import app.headquarters.mobile.ui.App

/** The only screen. It reads nothing from the intent that started it. */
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
            App(parts.model, parts.messages, parts.writes, parts.sessions, parts.places, parts.exam, parts.update)
        }
    }

    /** The messages are read while the app is visible, and only then. */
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
