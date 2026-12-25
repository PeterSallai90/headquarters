package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.exam.DomainChoice
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import app.headquarters.mobile.core.exam.Rating
import app.headquarters.mobile.core.exam.RatingRow

/** The domains and the number of cards of a round. */
@Composable
internal fun CardSetup(setup: ExamScreen.Setup, notice: String?, exam: ExamModel) {
    Page(if (setup.repeat) "Repeat mistakes: cards" else "Cards", exam::back) {
        Notice(notice)
        Heading("Domains")
        DomainTicks(setup.domains, exam::toggleDomain)
        Heading("Number of cards")
        Option("All (${setup.available})", selected = setup.allCards, enabled = true, onClick = exam::useAll)
        Option("Own number", selected = !setup.allCards, enabled = true, onClick = exam::useOwnNumber)
        if (!setup.allCards) {
            OutlinedTextField(
                value = setup.number,
                onValueChange = exam::setNumber,
                label = { Text("How many cards") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        setup.note?.let { Text(it) }
        Button(onClick = exam::start, enabled = setup.startEnabled, modifier = Modifier.fillMaxWidth()) {
            Text("Start")
        }
    }
}

/** One ticked row per domain. */
@Composable
internal fun DomainTicks(domains: List<DomainChoice>, onToggle: (String) -> Unit) {
    domains.forEach { domain ->
        Row(
            Modifier.fillMaxWidth()
                .toggleable(value = domain.ticked, role = Role.Checkbox) { onToggle(domain.id) }
                .heightIn(min = 48.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = domain.ticked, onCheckedChange = null)
            Text(domain.name)
        }
    }
}

/** One card: a tap turns it. The ratings are below its back. */
@Composable
internal fun CardPage(card: ExamScreen.Card, notice: String?, confirmLeave: Boolean, exam: ExamModel) {
    BackHandler(onBack = exam::back)
    val context = LocalContext.current
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Card ${card.position} of ${card.total}",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f),
            )
            // Up here, away from the rating buttons.
            if (card.turned) ReportButton(card.cardId, card.reported, exam)
            TextButton(onClick = exam::back) { Text("Leave") }
        }
        Notice(notice)
        // Each side of each card starts at its top.
        val scroll = remember(card.cardId, card.turned) { ScrollState(0) }
        Column(
            Modifier.weight(1f).fillMaxWidth()
                .clickable(onClickLabel = "Turn the card", onClick = exam::turn)
                .verticalScroll(scroll)
                .padding(vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (card.turned) {
                Text(card.back, style = MaterialTheme.typography.bodyLarge)
                HorizontalDivider()
                Text("Skill: ${card.skill}", style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = { openSource(context, card.source) }) { Text("Open the source") }
                Text(card.source.value, style = MaterialTheme.typography.bodySmall)
            } else {
                Text(card.front, style = MaterialTheme.typography.headlineSmall)
                Text("Answer in your head, then tap to turn.", style = MaterialTheme.typography.bodySmall)
            }
        }
        if (card.turned) {
            // Side by side, so the answer keeps its height in landscape. A long label wraps.
            Row(
                Modifier.fillMaxWidth().height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Rating.entries.forEach { rating ->
                    Button(
                        onClick = { exam.rate(card.cardId, rating) },
                        modifier = Modifier.weight(1f).fillMaxHeight().heightIn(min = 48.dp),
                        contentPadding = PaddingValues(8.dp),
                    ) {
                        Text(rating.label, textAlign = TextAlign.Center)
                    }
                }
            }
        }
    }
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = exam::keepGoing,
            title = { Text("Leave the round?") },
            text = { Text("The ratings you gave stay stored.") },
            confirmButton = { TextButton(onClick = exam::leave) { Text("Leave") } },
            dismissButton = { TextButton(onClick = exam::keepGoing) { Text("Keep going") } },
        )
    }
}

/** The result of a round: in total, per domain and the weak skills. */
@Composable
internal fun CardResultPage(result: ExamScreen.Result, notice: String?, exam: ExamModel) {
    Page("Result", exam::back) {
        Notice(notice)
        Text(if (result.total == 1) "1 card" else "${result.total} cards")
        Ratings(result.ratings)
        if (result.domains.isNotEmpty()) {
            Heading("By domain")
            result.domains.forEach { domain ->
                Text(domain.name, style = MaterialTheme.typography.titleSmall)
                Ratings(domain.ratings)
            }
        }
        if (result.weakSkills.isNotEmpty()) {
            Heading("Weak skills")
            Text("Less than 70 % \"Knew it\".", style = MaterialTheme.typography.bodySmall)
            result.weakSkills.forEach { Text("${it.name}: ${it.known} of ${it.total}") }
        }
        Button(onClick = exam::done, modifier = Modifier.fillMaxWidth()) { Text("Done") }
    }
}

@Composable
private fun Ratings(rows: List<RatingRow>) {
    Column {
        rows.forEach { Text("${it.rating.label}: ${it.count} (${it.percent} %)") }
    }
}
