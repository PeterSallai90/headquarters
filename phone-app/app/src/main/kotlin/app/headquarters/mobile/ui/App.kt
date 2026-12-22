package app.headquarters.mobile.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.Screen
import kotlinx.coroutines.Dispatchers

/** Messages, one thread, the list of PCs or one PC's screen. Every text is shown as plain text. */
@Composable
fun App(model: AppModel, messages: MessagesModel, places: Places) {
    // Immediate: a text field must see what was typed without a frame's delay.
    val state by model.state.collectAsState(Dispatchers.Main.immediate)
    val shown by messages.state.collectAsState(Dispatchers.Main.immediate)
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
        Surface(Modifier.fillMaxSize()) {
            val editor = state.editor
            val screen = shown.screen
            val thread = shown.thread
            // A thread opened again starts at its newest message.
            SideEffect { if (screen !is Screen.OpenThread) places.closeThreads() }
            when {
                editor != null -> PcScreen(editor, state.pcs.find { it.id == editor.id }, model)
                screen == Screen.Pcs -> PcList(state, model, onBack = messages::back)
                screen is Screen.OpenThread && thread != null -> ThreadScreen(thread, places.thread(thread), messages)
                else -> ThreadList(shown, places.threadList, messages) {
                    messages.openPcs()
                    model.addPc()
                }
            }
        }
    }
}
