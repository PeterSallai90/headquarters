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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.core.Editor
import app.headquarters.mobile.core.Field
import app.headquarters.mobile.core.PcRow

/** "Add PC", or one stored PC: [row] is its line of the list. */
@Composable
fun PcScreen(editor: Editor, row: PcRow?, model: AppModel) {
    BackHandler { model.close() }
    val stored = editor.id != null
    val keep = if (stored) "Leave empty to keep the stored one." else null
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(if (stored) "Edit PC" else "Add PC", style = MaterialTheme.typography.headlineSmall)
        row?.let { Text(listOfNotNull(it.status, it.note).joinToString(" · ")) }
        Input("Name", editor, Field.Name, editor.name, model)
        Input("Address (https://...)", editor, Field.Address, editor.address, model, KeyboardType.Uri)
        Input("Read key", editor, Field.ReadKey, editor.readKey, model, KeyboardType.Password, keep)
        Input("Write code (optional)", editor, Field.WriteCode, editor.writeCode, model, KeyboardType.Password, keep)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button(onClick = model::save, enabled = !editor.checking) { Text("Save") }
            OutlinedButton(onClick = model::close) { Text("Cancel") }
        }
        if (stored) {
            OutlinedButton(
                onClick = model::checkWriteCode,
                enabled = !editor.checking && !editor.unsavedKeys,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Check write code")
            }
            if (editor.checking) {
                Text("Checking the write code...")
            } else if (editor.unsavedKeys) {
                Text("Save your changes first, then check the write code.")
            }
        }
        editor.result?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
        if (stored) {
            TextButton(onClick = model::remove) { Text("Remove PC", color = MaterialTheme.colorScheme.error) }
        }
    }
    if (editor.confirmRemove) {
        AlertDialog(
            onDismissRequest = model::cancelRemove,
            title = { Text("Remove PC") },
            text = { Text("Remove \"${row?.name ?: editor.name}\" and its stored keys and messages from this phone?") },
            confirmButton = { TextButton(onClick = model::confirmRemove) { Text("Remove") } },
            dismissButton = { TextButton(onClick = model::cancelRemove) { Text("Cancel") } },
        )
    }
}

/**
 * One field with its message. A key field is masked, and the keyboard does not learn from it.
 *
 * The newer secure field keeps the typed text itself; here the model holds it, so that it can drop a
 * very long paste. Hence the older, deprecated way of masking.
 */
@Suppress("DEPRECATION")
@Composable
private fun Input(
    label: String,
    editor: Editor,
    field: Field,
    value: String,
    model: AppModel,
    keyboard: KeyboardType = KeyboardType.Text,
    hint: String? = null,
) {
    val error = editor.errors[field]
    val message = error ?: hint
    OutlinedTextField(
        value = value,
        onValueChange = { model.input(field, it) },
        label = { Text(label) },
        isError = error != null,
        supportingText = message?.let { { Text(it) } },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboard, autoCorrectEnabled = keyboard == KeyboardType.Text),
        visualTransformation = if (keyboard == KeyboardType.Password) {
            PasswordVisualTransformation()
        } else {
            VisualTransformation.None
        },
        modifier = Modifier.fillMaxWidth(),
    )
}
