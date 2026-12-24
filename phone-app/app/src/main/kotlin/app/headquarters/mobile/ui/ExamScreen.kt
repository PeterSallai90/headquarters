package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import kotlinx.coroutines.Dispatchers

/** "Exam practice". [onBack] leaves the section. */
@Composable
fun ExamScreen(exam: ExamModel, onBack: () -> Unit) {
    // Immediate: the number field must see what was typed without a frame's delay.
    val state by exam.state.collectAsState(Dispatchers.Main.immediate)
    when (val screen = state.screen) {
        ExamScreen.Loading -> Page("Exam practice", onBack) { Text("Loading...") }
        is ExamScreen.Failed -> Page("Exam practice", onBack) {
            Text(screen.text, color = MaterialTheme.colorScheme.error)
        }
        is ExamScreen.Home -> Page("Exam practice", onBack) {
            Notice(state.notice)
            screen.exams.forEach { entry ->
                Heading(entry.name)
                Button(onClick = { exam.openCards(entry.id) }, modifier = Modifier.fillMaxWidth()) { Text("Cards") }
                Button(onClick = { exam.openQuiz(entry.id) }, modifier = Modifier.fillMaxWidth()) { Text("Quiz") }
                Button(onClick = { exam.openMock(entry.id) }, modifier = Modifier.fillMaxWidth()) {
                    Text("Mock exam")
                }
                Button(onClick = { exam.openRepeat(entry.id) }, modifier = Modifier.fillMaxWidth()) {
                    Text("Repeat my mistakes")
                }
                Text(
                    "These are practice items written by the team, not real exam questions.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        is ExamScreen.MockSetup -> MockSetupPage(screen, state.notice, exam)
        is ExamScreen.RepeatChoice -> RepeatPage(screen, state.notice, exam)
        is ExamScreen.Setup -> CardSetup(screen, state.notice, exam)
        is ExamScreen.Card -> CardPage(screen, state.notice, state.confirmLeave, exam)
        is ExamScreen.Result -> CardResultPage(screen, state.notice, exam)
        is ExamScreen.QuizSetup -> QuizSetupPage(screen, state.notice, exam)
        is ExamScreen.Question ->
            QuestionPage(screen, state.notice, state.confirmLeave, state.confirmFinish, exam)
        is ExamScreen.Overview -> OverviewPage(screen, state.notice, state.confirmFinish, exam)
        is ExamScreen.QuizResult -> QuizResultPage(screen, state.notice, exam)
        is ExamScreen.Review -> ReviewPage(screen, state.notice, exam)
    }
}

/** A title with "Back" above scrolling content. */
@Composable
internal fun Page(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    BackHandler(onBack = onBack)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            TextButton(onClick = onBack) { Text("Back") }
        }
        content()
    }
}

@Composable
internal fun Notice(text: String?) {
    text?.let { Text(it, color = MaterialTheme.colorScheme.error) }
}
