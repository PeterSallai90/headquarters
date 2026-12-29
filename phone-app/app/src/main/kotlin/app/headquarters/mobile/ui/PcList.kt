package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.R
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.core.AppState
import app.headquarters.mobile.core.NotifyModel
import app.headquarters.mobile.core.PcRow
import app.headquarters.mobile.core.UpdateModel

@Composable
fun PcList(
    state: AppState,
    model: AppModel,
    update: UpdateModel,
    notifications: NotifyModel,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    // Each time the list is shown.
    LaunchedEffect(Unit) { model.open() }
    // Outside the list, so that scrolling does not lose Android's answer.
    AskToNotify(notifications)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.app_name),
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onBack) { Text("Messages") }
        }
        // One list for everything below the title: with a large font or sideways all of it can be reached.
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            val gap = Modifier.padding(top = 12.dp)
            state.message?.let { item { Text(it, color = MaterialTheme.colorScheme.error, modifier = gap) } }
            state.emptyText?.let { item { Text(it, modifier = gap) } }
            items(state.pcs, key = { it.id.value }) { row ->
                Entry(row) { model.editPc(row.id) }
                HorizontalDivider()
            }
            if (state.pcs.isNotEmpty()) {
                item {
                    OutlinedButton(onClick = model::checkConnection, modifier = gap.fillMaxWidth()) {
                        Text("Check connection")
                    }
                }
            }
            item {
                Button(onClick = model::addPc, modifier = gap.fillMaxWidth()) {
                    Text("Add PC")
                }
            }
            item { NotifySection(notifications, gap) }
            item { UpdateSection(update, gap) }
        }
    }
}

@Composable
private fun Entry(row: PcRow, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 12.dp)) {
        Text(row.name, style = MaterialTheme.typography.titleMedium)
        Text(row.status)
        row.note?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    }
}
