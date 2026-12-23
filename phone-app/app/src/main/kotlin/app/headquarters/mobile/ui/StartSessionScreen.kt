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
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.SessionsModel
import app.headquarters.mobile.core.SessionsState
import app.headquarters.mobile.core.StartForm

/** "Start a session": PC, project, account and model, each from a list, then "Start" and the fingerprint. */
@Composable
fun StartSessionScreen(form: StartForm, state: SessionsState, messages: MessagesModel, sessions: SessionsModel) {
    BackHandler(onBack = messages::openSessions)
    val idle = state.busy == null
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = messages::openSessions) { Text("Back") }
            Text("Start a session", style = MaterialTheme.typography.titleLarge)
        }
        // A PC may offer many projects: the lists scroll, "Start" stays in place.
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            item { Heading("PC") }
            items(form.pcs, key = { "pc:" + it.id.value }) { pc ->
                Option(pc.name.value, pc.id == form.pc, idle) { sessions.selectPc(pc.id) }
            }
            item { Heading("Project") }
            items(form.projects, key = { "project:" + it.id }) { project ->
                Option(project.name, project.id == form.project, idle) { sessions.selectProject(project.id) }
            }
            item { Heading("Account") }
            items(form.accounts, key = { "account:" + it.code }) { account ->
                Option(account.label, account.code == form.account, idle) { sessions.selectAccount(account.code) }
            }
            item { Heading("Model") }
            item(key = "default") {
                Option("Default", form.defaultModel, idle) { sessions.selectModel(null) }
            }
            items(form.models, key = { "model:" + it }) { model ->
                Option(model, model == form.model, idle) { sessions.selectModel(model) }
            }
        }
        SessionNotes(state)
        if (idle) form.blocked?.let { Text(it) }
        Button(onClick = sessions::start, enabled = form.canStart, modifier = Modifier.fillMaxWidth()) {
            Text("Start")
        }
    }
}
