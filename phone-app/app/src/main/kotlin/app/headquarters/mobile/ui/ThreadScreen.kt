package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.Compose
import app.headquarters.mobile.core.DeleteQuestion
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.Sender
import app.headquarters.mobile.core.ThreadItem
import app.headquarters.mobile.core.ThreadView
import app.headquarters.mobile.core.WriteModel
import app.headquarters.mobile.core.WriteState

/** Less than this is left, as with the keyboard open on a phone held sideways. */
private val LITTLE_ROOM = 360.dp

/** An offset beyond the end of any item: the list then stops at its own end. */
private const val PAST_END = 1 shl 24

/**
 * One thread: the oldest message at the top, the newest at the bottom, and below them the field for an
 * answer or a new message.
 */
@Composable
fun ThreadScreen(view: ThreadView, place: ThreadPlace, write: WriteState, messages: MessagesModel, writes: WriteModel) {
    BackHandler(onBack = messages::back)
    val senders = remember(view.items) {
        view.items.filterIsInstance<ThreadItem.Head>().associate { it.message to it.sender }
    }
    val keys = remember(view.items) { keysOf(view.items) }
    val questions = remember(view.questions) { view.questions.map { it.id }.toSet() }
    val idle = write.busy == null
    val allowed = write.buttonsBlocked == null
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
        // The heading makes way, so that the field and "Send" stay in sight.
        val little = maxHeight < LITTLE_ROOM
        Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = if (little) 4.dp else 16.dp)) {
            if (!little) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = messages::back) { Text("Back") }
                    Column {
                        Text(
                            view.title,
                            style = MaterialTheme.typography.titleLarge,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(view.pcName, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                    }
                }
            }
            val list = Modifier.weight(1f).fillMaxWidth().keepEnd(place, view.items.lastIndex)
            LazyColumn(list, state = place.list) {
                items(view.items.size, key = { keys[it] }) { at ->
                    val item = view.items[at]
                    Line(
                        item = item,
                        sender = senders[item.message] ?: Sender.Session,
                        // A long answer is split: who answered is said once.
                        continued = item is ThreadItem.Answered && view.items.getOrNull(at - 1) is ThreadItem.Answered,
                        question = item.message in questions,
                        picked = item.message == write.compose?.question,
                        idle = idle,
                        allowed = allowed,
                        onShowAll = { messages.showAll(item.message) },
                        writes = writes,
                    )
                }
            }
            write.compose?.let { BottomField(it, idle, little, writes) }
        }
    }
    write.delete?.let { DeleteDialog(it, writes) }
    // A new message is followed only by someone who was at the end.
    SideEffect {
        val newest = view.items.lastOrNull()?.message
        if (place.newest != newest) {
            if (place.newest != null && newest != null && !place.list.canScrollForward) {
                place.list.requestScrollToItem(view.items.lastIndex)
            }
            place.newest = newest
        }
    }
}

/**
 * When the list gets shorter or changes its width while it shows its end, the end stays in view: the
 * keyboard opens, the field grows, a line appears under it or the phone is turned. Done while
 * measuring, so that no frame shows the end cut off.
 */
private fun Modifier.keepEnd(place: ThreadPlace, last: Int): Modifier = layout { measurable, constraints ->
    val width = constraints.maxWidth
    val height = constraints.maxHeight
    val changed = place.width != 0 && (height < place.height || width != place.width)
    // Read without observing: scrolling alone must not measure the list again.
    Snapshot.withoutReadObservation {
        if (changed && last >= 0 && !place.list.canScrollForward) place.list.requestScrollToItem(last, PAST_END)
    }
    place.width = width
    place.height = height
    val placeable = measurable.measure(constraints)
    layout(placeable.width, placeable.height) { placeable.place(0, 0) }
}

/** Where the text goes, the field with "Send", and what is to be said about it. */
@Composable
private fun BottomField(field: Compose, idle: Boolean, little: Boolean, writes: WriteModel) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                field.target.value,
                style = MaterialTheme.typography.labelLarge,
                maxLines = if (little) 1 else 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (field.question != null) {
                TextButton(onClick = writes::sendAsNew, enabled = idle) { Text("Send as new message") }
            }
        }
        MessageField(
            field.text,
            idle,
            field.canSend,
            lines = if (little) 2 else 5,
            onChange = writes::type,
            onSend = writes::send,
        )
        WriteNotes(field.result, field.blocked)
    }
}

@Composable
private fun DeleteDialog(ask: DeleteQuestion, writes: WriteModel) {
    AlertDialog(
        onDismissRequest = writes::cancelDelete,
        title = { Text("Delete message") },
        text = { Text(listOfNotNull("Delete this message on the PC?", ask.warning).joinToString(" ")) },
        confirmButton = { TextButton(onClick = writes::confirmDelete) { Text("Delete") } },
        dismissButton = { TextButton(onClick = writes::cancelDelete) { Text("Cancel") } },
    )
}

/** Stays the same for an item when newer messages arrive or a text is opened. */
private fun keysOf(items: List<ThreadItem>): List<String> {
    val count = HashMap<String, Int>()
    return items.map {
        val number = count[it.message] ?: 0
        count[it.message] = number + 1
        "$number:${it.message}"
    }
}

/**
 * One item; the owner's messages are on the right, the others on the left, in other colours.
 *
 * @param question it belongs to an open question, so a tap picks that question for the field
 * @param picked the field answers this question
 * @param idle no write is under way
 * @param allowed the choice and "Delete" buttons can be used
 */
@Composable
private fun Line(
    item: ThreadItem,
    sender: Sender,
    continued: Boolean,
    question: Boolean,
    picked: Boolean,
    idle: Boolean,
    allowed: Boolean,
    onShowAll: () -> Unit,
    writes: WriteModel,
) {
    val colors = MaterialTheme.colorScheme
    val color = when (sender) {
        Sender.Owner -> colors.primaryContainer
        Sender.Session -> colors.surfaceVariant
        Sender.Automated -> colors.tertiaryContainer
    }
    val own = sender == Sender.Owner
    val tap = if (question) {
        Modifier.clickable(enabled = idle, onClickLabel = "Answer this question") {
            writes.selectQuestion(item.message)
        }
    } else {
        Modifier
    }
    Column(
        Modifier.fillMaxWidth()
            .padding(
                start = if (own) 40.dp else 0.dp,
                end = if (own) 0.dp else 40.dp,
                top = if (item is ThreadItem.Head) 12.dp else 0.dp,
            )
            .background(color)
            .then(tap)
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        when (item) {
            is ThreadItem.Head -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        val who = item.label ?: if (own) "You" else "Session"
                        Text(who, style = MaterialTheme.typography.labelLarge)
                        Text(
                            listOfNotNull(item.time, item.status).joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                    TextButton(onClick = { writes.askDelete(item.message) }, enabled = allowed) { Text("Delete") }
                }
                if (item.question) {
                    Text("Question", style = MaterialTheme.typography.labelLarge, color = colors.primary)
                    if (!picked) {
                        Text("Tap to answer in your own words", style = MaterialTheme.typography.labelSmall)
                    }
                }
            }

            is ThreadItem.Text -> {
                Text(item.text.value)
                if (item.showAll) TextButton(onClick = onShowAll) { Text("Show all") }
            }

            is ThreadItem.Choice -> if (item.open) {
                OutlinedButton(onClick = { writes.choose(item.message, item.text) }, enabled = allowed) {
                    Text(item.text.value)
                }
            } else {
                Text("• ${item.text.value}")
            }

            is ThreadItem.Answered -> {
                if (!continued) Text(item.label, style = MaterialTheme.typography.labelLarge)
                Text(item.text.value)
            }
        }
    }
}
