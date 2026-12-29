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
import app.headquarters.mobile.core.NotifyModel
import app.headquarters.mobile.core.Screen
import app.headquarters.mobile.core.SessionsModel
import app.headquarters.mobile.core.UpdateModel
import app.headquarters.mobile.core.WriteModel
import app.headquarters.mobile.core.exam.ExamModel
import kotlinx.coroutines.Dispatchers

/**
 * Messages, one thread, a new message, the sessions, the list of PCs, one PC's screen or "Exam
 * practice". Every text is shown as plain text.
 */
@Composable
fun App(
    model: AppModel,
    messages: MessagesModel,
    writes: WriteModel,
    sessions: SessionsModel,
    places: Places,
    exam: ExamModel,
    update: UpdateModel,
    notifications: NotifyModel,
) {
    // Immediate: a text field must see what was typed without a frame's delay.
    val state by model.state.collectAsState(Dispatchers.Main.immediate)
    val shown by messages.state.collectAsState(Dispatchers.Main.immediate)
    val write by writes.state.collectAsState(Dispatchers.Main.immediate)
    val session by sessions.state.collectAsState(Dispatchers.Main.immediate)
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
        Surface(Modifier.fillMaxSize()) {
            val editor = state.editor
            val screen = shown.screen
            val thread = shown.thread
            val form = write.form
            // A thread opened again starts at its newest message.
            SideEffect { if (screen !is Screen.OpenThread) places.closeThreads() }
            when {
                editor != null -> PcScreen(editor, state.pcs.find { it.id == editor.id }, model)
                screen == Screen.Exam -> ExamScreen(exam, onBack = messages::back)
                screen == Screen.Pcs ->
                    PcList(state, model, update, notifications, onBack = messages::back)
                screen == Screen.NewMessage && form != null -> NewMessageScreen(form, write.busy, messages, writes)
                screen == Screen.Sessions -> SessionsScreen(session, messages, sessions)
                // Its form follows the choice of the screen at once; until then nothing is shown.
                screen == Screen.StartSession ->
                    session.form?.let { StartSessionScreen(it, session, messages, sessions) }

                screen is Screen.OpenThread && thread != null ->
                    ThreadScreen(thread, places.thread(thread), write, messages, writes)
                else -> ThreadList(
                    shown,
                    places.threadList,
                    messages,
                    onExam = {
                        messages.openExam()
                        exam.open()
                    },
                ) {
                    messages.openPcs()
                    model.addPc()
                }
            }
        }
    }
}
