package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import app.headquarters.mobile.core.exam.HistoryRow

/** The rounds of each domain, with "All rounds" below, always in reach. */
@Composable
internal fun HistoryPage(history: ExamScreen.History, notice: String?, exam: ExamModel) {
    ListPage(
        "History",
        exam::back,
        below = {
            // There is no list before the first round.
            if (history.note == null) {
                Button(onClick = exam::allRounds, modifier = Modifier.fillMaxWidth()) { Text("All rounds") }
            }
        },
    ) {
        item { Notice(notice) }
        history.note?.let { note -> item { Text(note) } }
        history.domains.forEach { domain ->
            item { Heading(domain.name) }
            domain.note?.let { note -> item { Text(note) } }
            items(domain.rounds) { RoundRow(it) }
        }
    }
}

/** Every round, newest first. */
@Composable
internal fun HistoryRoundsPage(screen: ExamScreen.HistoryRounds, notice: String?, exam: ExamModel) {
    ListPage("All rounds", exam::back) {
        item { Notice(notice) }
        items(screen.rounds) { RoundRow(it) }
    }
}

@Composable
private fun RoundRow(row: HistoryRow) {
    Column(Modifier.fillMaxWidth()) {
        Text("${row.date}, ${row.kind}")
        Text(row.score, style = MaterialTheme.typography.titleMedium)
        HorizontalDivider(Modifier.padding(top = 8.dp))
    }
}

/** Like [Page], but only what is visible is built, so a long list scrolls smoothly. */
@Composable
internal fun ListPage(
    title: String,
    onBack: () -> Unit,
    below: @Composable () -> Unit = {},
    above: @Composable () -> Unit = {},
    content: LazyListScope.() -> Unit,
) {
    BackHandler(onBack = onBack)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            TextButton(onClick = onBack) { Text("Back") }
        }
        above()
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            content = content,
        )
        below()
    }
}
