package app.headquarters.mobile.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.AndroidNotices
import app.headquarters.mobile.core.Missing
import app.headquarters.mobile.core.NotifyModel
import app.headquarters.mobile.core.Step
import kotlinx.coroutines.Dispatchers

/** Shows Android's question about notifications when the switch asks for it. */
@Composable
fun AskToNotify(notifications: NotifyModel) {
    val state by notifications.state.collectAsState(Dispatchers.Main.immediate)
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        notifications.permissionAnswered()
    }
    LaunchedEffect(state.step) {
        if (state.step != Step.AskPermission) return@LaunchedEffect
        // Before Android 13 there is nothing to ask; blocked notifications are said below the switch.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ask.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            notifications.permissionAnswered()
        }
    }
}

/** The switch "Notifications" (#116), how they are doing and what is missing. */
@Composable
fun NotifySection(notifications: NotifyModel, modifier: Modifier = Modifier) {
    val state by notifications.state.collectAsState(Dispatchers.Main.immediate)
    val context = LocalContext.current
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        HorizontalDivider()
        Setting("Notifications", state.on) { if (it) notifications.turnOn() else notifications.turnOff() }
        state.line?.let { Text(it.value) }
        if (state.step == Step.ExplainBattery) {
            Text("Allow the app to run without battery limits so questions arrive on time")
            Button(
                onClick = {
                    notifications.notNow()
                    open(context, AndroidNotices.batterySetting(context))
                },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Allow") }
            OutlinedButton(onClick = notifications::notNow, modifier = Modifier.fillMaxWidth()) { Text("Not now") }
        }
        if (Missing.Blocked in state.missing) {
            Text("Notifications are blocked", color = MaterialTheme.colorScheme.error)
            OutlinedButton(
                onClick = { open(context, AndroidNotices.notificationSettings(context)) },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Open notification settings") }
        }
        // While it is explained above, it is not said twice.
        if (Missing.Battery in state.missing && state.step != Step.ExplainBattery) {
            Text("Battery optimisation is on: notifications may be late")
            OutlinedButton(
                onClick = { open(context, AndroidNotices.batterySetting(context)) },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Open battery settings") }
        }
        Setting("Show message text on the lock screen", state.textOnLockScreen, notifications::setTextOnLockScreen)
    }
}

@Composable
private fun Setting(label: String, on: Boolean, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f))
        Switch(checked = on, onCheckedChange = change)
    }
}

/** A phone without that page of the settings must not end the app. */
private fun open(context: Context, setting: Intent) {
    runCatching { context.startActivity(setting) }
}
