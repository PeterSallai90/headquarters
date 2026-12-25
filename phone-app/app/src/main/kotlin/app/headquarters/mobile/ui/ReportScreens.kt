package app.headquarters.mobile.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import app.headquarters.mobile.core.exam.ReportDialog
import app.headquarters.mobile.core.exam.ReportRow

/** "Report", or "Reported" for an item with a report; both open its note. */
@Composable
internal fun ReportButton(itemId: String, reported: Boolean, exam: ExamModel) {
    TextButton(onClick = { exam.report(itemId) }) { Text(if (reported) "Reported" else "Report") }
}

/**
 * The note of one report, over the screen it was opened from. It is a page and no dialog: "Cancel" and
 * "Save" are at the top, where no keyboard reaches them, and all below them scrolls.
 */
@Composable
internal fun ReportNote(note: ReportDialog, exam: ExamModel) {
    BackHandler(onBack = exam::cancelReport)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Report", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            TextButton(onClick = exam::cancelReport) { Text("Cancel") }
            Button(onClick = exam::saveReport) { Text("Save") }
        }
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Notice(note.error)
            OutlinedTextField(
                value = note.note,
                onValueChange = exam::setReportNote,
                label = { Text("Note (optional)") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier.fillMaxWidth(),
            )
            Text("At most 500 characters. Write nothing private.", style = MaterialTheme.typography.bodySmall)
            if (note.saved) OutlinedButton(onClick = exam::removeReport) { Text("Remove") }
        }
    }
}

/** "Reported items": ids, dates and notes, never the text of an item. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ReportsPage(screen: ExamScreen.Reports, notice: String?, exam: ExamModel) {
    val context = LocalContext.current
    // The next row moves up under the finger, so the second tap of a double tap removes nothing.
    val doubleTap = LocalViewConfiguration.current.doubleTapTimeoutMillis
    var removedAt by remember { mutableLongStateOf(0L) }
    val remove = { row: ReportRow ->
        val now = SystemClock.uptimeMillis()
        if (now - removedAt > doubleTap) {
            removedAt = now
            exam.removeFromList(row.examId, row.id)
        }
    }
    ListPage("Reported items", exam::back) {
        item { Notice(notice) }
        if (screen.rows.isEmpty()) {
            item { Text("Nothing is reported.") }
        } else {
            item {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { exam.reportText(versionOf(context))?.let { copy(context, it) } }) {
                        Text("Copy all")
                    }
                    Button(onClick = { exam.reportText(versionOf(context))?.let { share(context, it) } }) {
                        Text("Share")
                    }
                }
            }
        }
        items(screen.rows, key = { "${it.examId}/${it.id}" }) { row ->
            Column(Modifier.fillMaxWidth()) {
                Text(row.exam, style = MaterialTheme.typography.titleSmall)
                Text("${row.kind} ${row.id}")
                Text(row.date, style = MaterialTheme.typography.bodySmall)
                if (row.note.isNotEmpty()) Text(row.note)
                TextButton(onClick = { remove(row) }) { Text("Remove") }
                HorizontalDivider()
            }
        }
    }
}

private fun versionOf(context: Context): String =
    context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()

private fun copy(context: Context, text: String) = handOver(context) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    clipboard.setPrimaryClip(ClipData.newPlainText("Reported items", text))
    // From Android 13 on the system says so itself.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
        Toast.makeText(context, "Copied", Toast.LENGTH_SHORT).show()
    }
}

/** Android's own share sheet, with the text and nothing else. */
private fun share(context: Context, text: String) = handOver(context) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    context.startActivity(Intent.createChooser(send, null))
}

/** Android refuses a very long text, and a phone may have nothing to share with: say so, do not close. */
private fun handOver(context: Context, action: () -> Unit) {
    if (runCatching(action).isFailure) {
        Toast.makeText(context, "The phone did not take this text.", Toast.LENGTH_LONG).show()
    }
}
