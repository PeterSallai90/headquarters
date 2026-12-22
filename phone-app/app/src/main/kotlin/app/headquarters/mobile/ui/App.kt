package app.headquarters.mobile.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import app.headquarters.mobile.core.AppModel
import kotlinx.coroutines.Dispatchers

/** The list, or one PC's screen. Every text from the model is shown as plain text. */
@Composable
fun App(model: AppModel) {
    // Immediate: a text field must see what was typed without a frame's delay.
    val state by model.state.collectAsState(Dispatchers.Main.immediate)
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
        Surface(Modifier.fillMaxSize()) {
            val editor = state.editor
            if (editor == null) {
                PcList(state, model)
            } else {
                PcScreen(editor, state.pcs.find { it.id == editor.id }, model)
            }
        }
    }
}
