package app.headquarters.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.PrivateText

/**
 * The field for a message with "Send" beside it, so that both stay above the keyboard. The model holds
 * the text; Android is not asked to keep it.
 */
@Composable
internal fun MessageField(
    text: PrivateText,
    enabled: Boolean,
    canSend: Boolean,
    lines: Int,
    onChange: (String) -> Unit,
    onSend: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        OutlinedTextField(
            value = text.value,
            onValueChange = onChange,
            enabled = enabled,
            label = { Text("Message") },
            maxLines = lines,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.weight(1f),
        )
        Button(onClick = onSend, enabled = canSend, modifier = Modifier.padding(bottom = 4.dp)) { Text("Send") }
    }
}

/** What the last write said, and why sending is not possible. */
@Composable
internal fun WriteNotes(result: PrivateText?, blocked: PrivateText?) {
    if (result != null && result != blocked) Text(result.value, style = MaterialTheme.typography.titleSmall)
    blocked?.let { Text(it.value, style = MaterialTheme.typography.bodySmall) }
}
