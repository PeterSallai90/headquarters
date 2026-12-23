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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
