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
import app.headquarters.mobile.core.PcRow

@Composable
fun PcList(state: AppState, model: AppModel, onBack: () -> Unit) {
    BackHandler(onBack = onBack)
    // Each time the list is shown.
    LaunchedEffect(Unit) { model.open() }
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
        state.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        state.emptyText?.let { Text(it) }
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            items(state.pcs, key = { it.id.value }) { row ->
                Entry(row) { model.editPc(row.id) }
                HorizontalDivider()
            }
        }
        if (state.pcs.isNotEmpty()) {
            OutlinedButton(onClick = model::checkConnection, modifier = Modifier.fillMaxWidth()) {
                Text("Check connection")
            }
        }
        Button(onClick = model::addPc, modifier = Modifier.fillMaxWidth()) {
            Text("Add PC")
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
