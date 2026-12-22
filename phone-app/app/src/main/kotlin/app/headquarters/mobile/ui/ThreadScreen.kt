package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.Sender
import app.headquarters.mobile.core.ThreadItem
import app.headquarters.mobile.core.ThreadView

/** One thread: the oldest message at the top, the newest at the bottom. Read only. */
@Composable
fun ThreadScreen(view: ThreadView, place: ThreadPlace, messages: MessagesModel) {
    BackHandler(onBack = messages::back)
    val senders = remember(view.items) {
        view.items.filterIsInstance<ThreadItem.Head>().associate { it.message to it.sender }
    }
    val keys = remember(view.items) { keysOf(view.items) }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)) {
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
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = place.list) {
            items(view.items.size, key = { keys[it] }) { at ->
                val item = view.items[at]
                Line(
                    item = item,
                    sender = senders[item.message] ?: Sender.Session,
                    // A long answer is split: who answered is said once.
                    continued = item is ThreadItem.Answered && view.items.getOrNull(at - 1) is ThreadItem.Answered,
                    onShowAll = { messages.showAll(item.message) },
                )
            }
        }
    }
    // A new message is followed only by someone who was at the end.
    SideEffect {
        val newest = view.items.lastOrNull()?.message
        if (place.newest != newest) {
            if (place.newest != null && !place.list.canScrollForward) {
                place.list.requestScrollToItem(view.items.lastIndex)
            }
            place.newest = newest
        }
    }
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

/** One item; the owner's messages are on the right, the others on the left, in other colours. */
@Composable
private fun Line(item: ThreadItem, sender: Sender, continued: Boolean, onShowAll: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val color = when (sender) {
        Sender.Owner -> colors.primaryContainer
        Sender.Session -> colors.surfaceVariant
        Sender.Automated -> colors.tertiaryContainer
    }
    val own = sender == Sender.Owner
    Column(
        Modifier.fillMaxWidth()
            .padding(
                start = if (own) 40.dp else 0.dp,
                end = if (own) 0.dp else 40.dp,
                top = if (item is ThreadItem.Head) 12.dp else 0.dp,
            )
            .background(color)
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        when (item) {
            is ThreadItem.Head -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    val who = item.label ?: if (own) "You" else "Session"
                    Text(who, style = MaterialTheme.typography.labelLarge)
                    Text(item.time, style = MaterialTheme.typography.labelSmall)
                    item.status?.let { Text(it, style = MaterialTheme.typography.labelSmall) }
                }
                if (item.question) {
                    Text("Question", style = MaterialTheme.typography.labelLarge, color = colors.primary)
                }
            }

            is ThreadItem.Text -> {
                Text(item.text.value)
                if (item.showAll) TextButton(onClick = onShowAll) { Text("Show all") }
            }

            is ThreadItem.Choice -> Text("• ${item.text.value}")

            is ThreadItem.Answered -> {
                if (!continued) Text(item.label, style = MaterialTheme.typography.labelLarge)
                Text(item.text.value)
            }
        }
    }
}
