package app.headquarters.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.UpdateModel
import kotlinx.coroutines.Dispatchers

/** The version of the app and its self-update (#117), below the list of PCs. */
@Composable
fun UpdateSection(update: UpdateModel, modifier: Modifier = Modifier) {
    val state by update.state.collectAsState(Dispatchers.Main.immediate)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        HorizontalDivider()
        Text(state.version)
        state.message?.let { Text(it) }
        state.note?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        if (state.canUpdate) {
            Button(onClick = update::update, modifier = Modifier.fillMaxWidth()) { Text("Update") }
        }
        if (state.canCancel) {
            OutlinedButton(onClick = update::cancel, modifier = Modifier.fillMaxWidth()) { Text("Cancel") }
        }
        if (state.canCheck) {
            OutlinedButton(onClick = update::check, modifier = Modifier.fillMaxWidth()) { Text("Check for update") }
        }
    }
}
