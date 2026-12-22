package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.NewMessageForm
import app.headquarters.mobile.core.WriteModel

/** "New message": PC, account, optionally one of its listening sessions, and the text. */
@Composable
fun NewMessageScreen(form: NewMessageForm, busy: String?, messages: MessagesModel, writes: WriteModel) {
    BackHandler(onBack = messages::back)
    val idle = busy == null
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = messages::back) { Text("Back") }
            Text("New message", style = MaterialTheme.typography.titleLarge)
        }
        Heading("PC")
        form.pcs.forEach { pc ->
            Option(pc.name, pc.id == form.pc, idle) { writes.selectPc(pc.id) }
        }
        Heading("Account")
        form.accounts.forEach { account ->
            Option(account.label, account.code == form.account, idle, account.listening) {
                writes.selectAccount(account.code)
            }
        }
        if (form.account != null) {
            Heading("Session")
            Option("Any session", form.session == null, idle) { writes.selectSession(null) }
            // A chosen session that stopped listening stays chosen.
            (form.sessions + listOfNotNull(form.session)).distinct().forEach { name ->
                Option(name, name == form.session, idle) { writes.selectSession(name) }
            }
        }
        MessageField(form.text, idle, form.canSend, lines = 6, onChange = writes::type, onSend = writes::send)
        WriteNotes(form.result, form.blocked)
    }
}

@Composable
private fun Heading(text: String) {
    Text(text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 8.dp))
}

/** One choice of a list; [listening] adds the dot or "nobody listening", null neither. */
@Composable
private fun Option(label: String, selected: Boolean, enabled: Boolean, listening: Boolean? = null, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 48.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Text(label)
        when (listening) {
            true -> ListeningDot()
            false -> Text("nobody listening", style = MaterialTheme.typography.bodySmall)
            null -> {}
        }
    }
}
