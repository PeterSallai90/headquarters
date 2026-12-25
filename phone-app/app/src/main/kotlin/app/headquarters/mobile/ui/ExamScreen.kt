package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.headquarters.mobile.core.exam.DiscardDialog
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import app.headquarters.mobile.core.exam.ExamState
import app.headquarters.mobile.core.exam.SavedOffer
import kotlinx.coroutines.Dispatchers

/** "Exam practice". [onBack] leaves the section. */
@Composable
fun ExamScreen(exam: ExamModel, onBack: () -> Unit) {
    // Immediate: the number field must see what was typed without a frame's delay.
    val state by exam.state.collectAsState(Dispatchers.Main.immediate)
    val note = state.reportDialog
    // The screen stays beneath an open note: it keeps its place and its clock. A screen reader skips it.
    Box(if (note == null) Modifier else Modifier.clearAndSetSemantics {}) { Shown(state, exam, onBack) }
    note?.let { Surface(Modifier.fillMaxSize()) { ReportNote(it, exam) } }
}

@Composable
private fun Shown(state: ExamState, exam: ExamModel, onBack: () -> Unit) {
    when (val screen = state.screen) {
        ExamScreen.Loading -> Page("Exam practice", onBack) { Text("Loading...") }
        is ExamScreen.Failed -> Page("Exam practice", onBack) {
            Text(screen.text, color = MaterialTheme.colorScheme.error)
        }
        is ExamScreen.Home -> Page("Exam practice", onBack) {
            // The time left of a saved round is out of date when the app returns.
            LifecycleEventEffect(Lifecycle.Event.ON_START) { exam.refreshOffers() }
            Notice(state.notice)
            screen.exams.forEach { entry ->
                Heading(entry.name)
                entry.saved?.let { SavedRound(entry.id, it, exam) }
                Button(onClick = { exam.openCards(entry.id) }, modifier = Modifier.fillMaxWidth()) { Text("Cards") }
                Button(onClick = { exam.openQuiz(entry.id) }, modifier = Modifier.fillMaxWidth()) { Text("Quiz") }
                Button(onClick = { exam.openMock(entry.id) }, modifier = Modifier.fillMaxWidth()) {
                    Text("Mock exam")
                }
                Button(onClick = { exam.openRepeat(entry.id) }, modifier = Modifier.fillMaxWidth()) {
                    Text("Repeat my mistakes")
                }
                Button(onClick = { exam.openHistory(entry.id) }, modifier = Modifier.fillMaxWidth()) {
                    Text("History")
                }
                Text(
                    "These are practice items written by the team, not real exam questions.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (screen.reports > 0) {
                HorizontalDivider()
                OutlinedButton(onClick = exam::openReports, modifier = Modifier.fillMaxWidth()) {
                    Text("Reported items (${screen.reports})")
                }
            }
        }
        is ExamScreen.Reports -> ReportsPage(screen, state.notice, exam)
        is ExamScreen.History -> HistoryPage(screen, state.notice, exam)
        is ExamScreen.HistoryRounds -> HistoryRoundsPage(screen, state.notice, exam)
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
    // Asked on the first screen and on the setups of a quiz and a mock exam.
    state.confirmDiscard?.let { DiscardConfirm(it, exam) }
}

/** The saved round of one exam, above the exam's buttons. What does not fit side by side wraps. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SavedRound(examId: String, saved: SavedOffer, exam: ExamModel) {
    Text("Continue ${saved.label}", style = MaterialTheme.typography.titleMedium)
    val left = saved.timeLeft?.let { ", $it left" }.orEmpty()
    Text("Question ${saved.position} of ${saved.total}$left")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = { exam.continueRound(examId) }) { Text("Continue") }
        OutlinedButton(onClick = { exam.askDiscard(examId) }) { Text("Discard") }
    }
    HorizontalDivider()
}

@Composable
private fun DiscardConfirm(dialog: DiscardDialog, exam: ExamModel) {
    AlertDialog(
        onDismissRequest = exam::keepGoing,
        title = { Text(dialog.title) },
        // Scrolls, so the buttons stay reachable with the phone sideways and a large font.
        text = { Text(dialog.text, Modifier.verticalScroll(rememberScrollState())) },
        confirmButton = { TextButton(onClick = exam::discardNow) { Text(dialog.confirm) } },
        dismissButton = { TextButton(onClick = exam::keepGoing) { Text("Cancel") } },
    )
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
