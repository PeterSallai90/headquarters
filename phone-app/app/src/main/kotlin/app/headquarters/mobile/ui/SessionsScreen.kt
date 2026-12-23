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
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.PcId
import app.headquarters.mobile.core.SessionRow
import app.headquarters.mobile.core.SessionsModel
import app.headquarters.mobile.core.SessionsPc
import app.headquarters.mobile.core.SessionsState

/** "Sessions": per PC the started sessions with "Stop" and "Start fresh", and "Start a session". */
@Composable
fun SessionsScreen(state: SessionsState, messages: MessagesModel, sessions: SessionsModel) {
    BackHandler(onBack = messages::back)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = messages::back) { Text("Back") }
            Text("Sessions", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            TextButton(onClick = sessions::refresh) { Text("Refresh") }
        }
        SessionNotes(state)
        if (state.startAgain) {
            OutlinedButton(onClick = sessions::startAgain, enabled = state.busy == null) { Text("Start again") }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            state.pcs.forEach { pc ->
                item(key = "pc:" + pc.id.value) { PcHead(pc) }
                items(pc.rows, key = { "session:${pc.id.value.length}:${pc.id.value}${it.id}" }) {
                    Session(pc.id, it, sessions)
                }
            }
        }
        Button(onClick = messages::openStartSession, modifier = Modifier.fillMaxWidth()) {
            Text("Start a session")
        }
    }
    val question = state.confirm
    val yes = state.confirmButton
    if (question != null && yes != null) {
        AlertDialog(
            onDismissRequest = sessions::cancel,
            text = { Text(question.value) },
            confirmButton = { TextButton(onClick = sessions::confirm) { Text(yes) } },
            dismissButton = { TextButton(onClick = sessions::cancel) { Text("Cancel") } },
        )
    }
}

/** What a write is doing now, or what the last one said. */
@Composable
internal fun SessionNotes(state: SessionsState) {
    (state.busy ?: state.result)?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
}

@Composable
private fun PcHead(pc: SessionsPc) {
    Column(Modifier.fillMaxWidth()) {
        HorizontalDivider()
        Heading(pc.name.value)
        if (pc.old) Text("old", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.error)
        pc.notice?.let { Text(it) }
        pc.blocked?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        pc.empty?.let { Text(it) }
    }
}

@Composable
private fun Session(pc: PcId, row: SessionRow, sessions: SessionsModel) {
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(row.project, style = MaterialTheme.typography.titleMedium)
        Text(
            listOfNotNull(row.accountLabel, row.started.ifEmpty { null }?.let { "started $it" }).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
        )
        Text(row.state)
        row.freshNote?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        if (row.canOpenThread) {
            TextButton(onClick = { sessions.openThread(pc, row.id) }) { Text("Open thread") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { sessions.askStop(pc, row.id) }, enabled = row.canStop) { Text("Stop") }
            OutlinedButton(onClick = { sessions.askStartFresh(pc, row.id) }, enabled = row.canStartFresh) {
                Text("Start fresh")
            }
        }
    }
}
