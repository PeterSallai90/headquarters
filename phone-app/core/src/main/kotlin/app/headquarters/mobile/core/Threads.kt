package app.headquarters.mobile.core

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** [session] is the [sessionKey]; [account] is set only when [session] is empty. */
data class ThreadKey(val pc: PcId, val session: String, val account: String?)

data class ThreadRow(
    val key: ThreadKey,
    val title: String,
    val pcName: String,
    val preview: PrivateText,
    val time: String,
    val question: Boolean,
    val listening: Boolean,
    val old: Boolean,
)

enum class Sender { Session, Owner, Automated }

/** One line of the flat list of a thread; [message] is the message's id. */
sealed interface ThreadItem {
    val message: String

    /**
     * @param label "Automated message" for [Sender.Automated]
     * @param question an open question
     * @param status "waiting" or "picked up", for a task
     */
    data class Head(
        override val message: String,
        val sender: Sender,
        val label: String?,
        val time: String,
        val question: Boolean,
        val status: String?,
    ) : ThreadItem

    /** @param showAll this is the start of a long text, and "Show all" follows it */
    data class Text(override val message: String, val text: PrivateText, val showAll: Boolean) : ThreadItem

    /** @param open its question still waits for an answer */
    data class Choice(override val message: String, val text: PrivateText, val open: Boolean = false) : ThreadItem

    /**
     * A long answer is split over several of these, one after the other.
     *
     * @param label who answered, for example "Answered by voice"
     */
    data class Answered(override val message: String, val label: String, val text: PrivateText) : ThreadItem
}

/** An open question of a thread; [start] is its beginning on one line. */
data class OpenQuestion(val id: String, val start: PrivateText, val choices: List<PrivateText>)

/** Where a new message of a thread goes; a null is left out of the request. */
data class SendTo(val session: String?, val account: String?)

/** @param questions the open questions, the newest first */
data class ThreadView(
    val key: ThreadKey,
    val title: String,
    val pcName: String,
    val items: List<ThreadItem>,
    val questions: List<OpenQuestion> = emptyList(),
    val sendTo: SendTo = SendTo(null, null),
)

private const val PART_LENGTH = 2_000
private const val PREVIEW_LENGTH = 200
internal const val ANY_SESSION = "Any session"
private val TIME: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.ROOT)

/** Date and time in [zone]; empty when there is none. */
internal fun timeText(millis: Long?, zone: ZoneId): String =
    if (millis == null) "" else TIME.format(Instant.ofEpochMilli(millis).atZone(zone))

internal fun keyOf(pc: PcId, message: Message): ThreadKey {
    val session = sessionKey(message.session)
    return ThreadKey(pc, session, if (session.isEmpty()) message.account else null)
}

/** The messages of one PC by thread, each thread oldest first. */
private fun threadsOf(pc: PcMessages): Map<ThreadKey, List<Message>> = pc.messages.groupBy { keyOf(pc.id, it) }

/** The name as written in the newest message. */
internal fun titleOf(key: ThreadKey, newest: Message): String =
    if (key.session.isEmpty()) ANY_SESSION else newest.session

/** Two threads without a name on one PC differ by their account. */
internal fun pcNameOf(key: ThreadKey, pc: PcMessages): String =
    if (key.account == null) pc.name else "${pc.name} · account ${key.account}"

/** A session with the thread's name is listening. */
internal fun listensTo(pc: PcMessages, key: ThreadKey): Boolean =
    key.session.isNotEmpty() && pc.presence?.sessions?.any { it.key == key.session } == true

/** The rows of all PCs, the newest message first. */
internal fun rowsOf(pcs: List<PcMessages>, zone: ZoneId): List<ThreadRow> = pcs
    .flatMap { pc ->
        threadsOf(pc).map { (key, messages) ->
            val newest = messages.last()
            val millis = millisOf(newest.created)
            val row = ThreadRow(
                key = key,
                title = titleOf(key, newest),
                pcName = pcNameOf(key, pc),
                preview = PrivateText(preview(newest.text.value)),
                time = timeText(millis, zone),
                question = messages.any { it.isOpenQuestion },
                listening = listensTo(pc, key),
                old = pc.old,
            )
            row to (millis ?: Long.MIN_VALUE)
        }
    }
    .sortedByDescending { it.second }
    .map { it.first }

/** One thread, or null when it has no message. [expanded] holds the ids after "Show all". */
internal fun threadViewOf(
    pcs: List<PcMessages>,
    key: ThreadKey,
    expanded: Set<String>,
    zone: ZoneId,
): ThreadView? {
    val pc = pcs.find { it.id == key.pc } ?: return null
    val messages = pc.messages.filter { keyOf(pc.id, it) == key }
    if (messages.isEmpty()) return null
    return ThreadView(
        key = key,
        title = titleOf(key, messages.last()),
        pcName = pcNameOf(key, pc),
        items = messages.flatMap { itemsOf(it, it.id in expanded, zone) },
        questions = messages.asReversed().filter { it.isOpenQuestion }
            .map { OpenQuestion(it.id, PrivateText(preview(it.text.value)), it.choices) },
        sendTo = sendToOf(pc, key, messages),
    )
}

/**
 * The session of the thread's newest message, and the account of the listener with that name, else of
 * the newest message that has one. "Any session" keeps the account of its thread.
 */
private fun sendToOf(pc: PcMessages, key: ThreadKey, messages: List<Message>): SendTo {
    if (key.session.isEmpty()) return SendTo(null, key.account)
    val listening = pc.presence?.sessions?.firstNotNullOfOrNull { it.account.takeIf { _ -> it.key == key.session } }
    val account = listening ?: messages.asReversed().firstNotNullOfOrNull { it.account }
    return SendTo(collapsed(messages.last().session), account)
}

private fun itemsOf(message: Message, expanded: Boolean, zone: ZoneId): List<ThreadItem> {
    val id = message.id
    val task = message.kind == "task"
    val sender = when {
        !task -> Sender.Session
        message.from == "phone" || message.from == "voice" -> Sender.Owner
        else -> Sender.Automated
    }
    val items = mutableListOf<ThreadItem>(
        ThreadItem.Head(
            message = id,
            sender = sender,
            label = if (sender == Sender.Automated) "Automated message" else null,
            time = timeText(millisOf(message.created), zone),
            question = message.isOpenQuestion,
            status = when {
                task && message.state == "open" -> "waiting"
                task && message.state == "taken" -> "picked up"
                else -> null
            },
        ),
    )
    val text = message.text.value
    if (text.length <= PART_LENGTH) {
        items.add(ThreadItem.Text(id, message.text, showAll = false))
    } else {
        val parts = splitText(text, PART_LENGTH)
        if (expanded) {
            parts.forEach { items.add(ThreadItem.Text(id, PrivateText(it), showAll = false)) }
        } else {
            items.add(ThreadItem.Text(id, PrivateText(parts.first()), showAll = true))
        }
    }
    message.choices.forEach { items.add(ThreadItem.Choice(id, it, message.isOpenQuestion)) }
    message.answer?.let { answer ->
        val label = answerLabel(answer.from)
        splitText(answer.text.value, PART_LENGTH).forEach {
            items.add(ThreadItem.Answered(id, label, PrivateText(it)))
        }
    }
    return items
}

/** Who gave an answer, from its "from". */
internal fun answerLabel(from: String): String = when (from) {
    "phone" -> "Answered from the phone"
    "voice" -> "Answered by voice"
    else -> "Answered on the PC"
}

/**
 * Parts of at most [length] characters that joined give [text]: each ends at a line break, else at
 * a space, and never inside a surrogate pair. One long text in one piece does not scroll smoothly.
 * A break counts only in the second half of a part, so that a heading is not all that "Show all"
 * starts with.
 */
internal fun splitText(text: String, length: Int): List<String> {
    val parts = mutableListOf<String>()
    var start = 0
    while (text.length - start > length) {
        val full = start + length
        val within = full - 1 downTo start + length / 2
        val end = within.firstOrNull { text[it] == '\n' }?.plus(1)
            ?: within.firstOrNull { text[it] == ' ' }?.plus(1)
            ?: if (text[full - 1].isHighSurrogate()) full - 1 else full
        parts.add(text.substring(start, end))
        start = end
    }
    parts.add(text.substring(start))
    return parts
}

/** The start of a text on one line. */
internal fun preview(text: String): String {
    val line = StringBuilder()
    var space = false
    for (c in text) {
        if (line.length >= PREVIEW_LENGTH) break
        if (c.isWhitespace()) {
            space = line.isNotEmpty()
        } else {
            if (space) line.append(' ')
            space = false
            line.append(c)
        }
    }
    if (line.length > PREVIEW_LENGTH) line.setLength(PREVIEW_LENGTH)
    if (line.isNotEmpty() && line.last().isHighSurrogate()) line.setLength(line.length - 1)
    return line.toString()
}
