package app.headquarters.mobile

import android.os.Bundle
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.ui.App

/** The only screen. It reads nothing from the intent that started it. */
class MainActivity : ComponentActivity() {
    private lateinit var model: AppModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Keys typed here are not offered to a password manager or another autofill service.
        window.decorView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        AppGraph.attach(this)
        model = AppGraph.model(this)
        setContent { App(model) }
    }

    override fun onResume() {
        super.onResume()
        AppGraph.attach(this)
    }

    /** Back from the background: the list checks its PCs again. */
    override fun onRestart() {
        super.onRestart()
        model.open()
    }

    override fun onDestroy() {
        AppGraph.detach(this)
        super.onDestroy()
    }
}
