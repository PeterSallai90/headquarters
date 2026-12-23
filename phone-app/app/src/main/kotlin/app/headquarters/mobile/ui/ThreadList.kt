package app.headquarters.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.CHECKING
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.MessagesState
import app.headquarters.mobile.core.ThreadKey
import app.headquarters.mobile.core.ThreadRow

private val LISTENING = Color(0xFF43A047)

/** The green dot: somebody listens. */
@Composable
internal fun ListeningDot() {
    Box(Modifier.size(10.dp).background(LISTENING, CircleShape).semantics { contentDescription = "Listening" })
}

/** The start screen: one row per thread. */
@Composable
fun ThreadList(
    state: MessagesState,
    place: LazyListState,
    messages: MessagesModel,
    onExam: () -> Unit,
    onAddPc: () -> Unit,
) {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Messages", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            TextButton(onClick = messages::refresh) { Text("Refresh") }
            TextButton(onClick = messages::openPcs) { Text("PCs") }
        }
        state.notices.forEach {
            val color = if (it.endsWith(CHECKING)) Color.Unspecified else MaterialTheme.colorScheme.error
            Text(it, color = color)
        }
        state.emptyText?.let { Text(it) }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = place) {
            items(state.threads, key = { keyText(it.key) }) { row ->
                Thread(row) { messages.openThread(row.key) }
                HorizontalDivider()
            }
        }
        // Needs no PC and no network, so it is always there.
        OutlinedButton(onClick = onExam, modifier = Modifier.fillMaxWidth()) {
            Text("Exam practice")
        }
        if (state.noPcs) {
            Button(onClick = onAddPc, modifier = Modifier.fillMaxWidth()) {
                Text("Add PC")
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = messages::openSessions, modifier = Modifier.weight(1f)) {
                    Text("Sessions")
                }
                Button(onClick = messages::openNewMessage, modifier = Modifier.weight(1f)) {
                    Text("New message")
                }
            }
        }
    }
}

/** A list key must be a text; the lengths keep two keys from reading the same. */
private fun keyText(key: ThreadKey): String =
    "${key.pc.value.length}:${key.pc.value}${key.account?.length ?: -1}:${key.account.orEmpty()}${key.session}"

@Composable
private fun Thread(row: ThreadRow, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                row.title,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (row.listening) ListeningDot()
        }
        Text(
            listOfNotNull(row.pcName, row.time.ifEmpty { null }, "old".takeIf { row.old }).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (row.question) {
            Text("Question", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        }
        Text(row.preview.value, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
