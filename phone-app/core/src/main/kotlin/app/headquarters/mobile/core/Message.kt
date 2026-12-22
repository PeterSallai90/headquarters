package app.headquarters.mobile.core

import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Message text: never part of a text made from an object that holds it (ADR 0017, rule 16). */
@JvmInline
@Serializable
value class PrivateText(val value: String) {
    override fun toString(): String = "***"
}

@Serializable
data class Answer(val text: PrivateText, val from: String, val at: String)

/** One message as the relay sends it. */
@Serializable
data class Message(
    val id: String,
    val session: String,
    val account: String?,
    val text: PrivateText,
    val choices: List<PrivateText>,
    val from: String,
    val created: String,
    val state: String,
    val kind: String?,
    val answer: Answer?,
)

/** Kept per PC: every open question, plus this many of the newest messages (ADR 0017, rule 7). */
internal const val KEPT_MESSAGES = 2_000

/** Kept text per PC, to protect the phone's memory. */
internal const val KEPT_CHARACTERS = 16_000_000L

private const val ID_LENGTH = 64

internal val Message.isOpenQuestion: Boolean get() = kind == "question" && state == "open"

/** The characters of everything a sender wrote. */
internal val Message.size: Long
    get() = text.value.length.toLong() + choices.sumOf { it.value.length } + (answer?.text?.value?.length ?: 0)

/**
 * One message of a relay answer, read field by field: a wrong type gives the default. Null without
 * a usable id.
 */
internal fun messageOf(json: JsonObject): Message? {
    val id = json["id"].string()?.takeIf { it.length in 1..ID_LENGTH } ?: return null
    val answer = json["answer"] as? JsonObject
    val answerText = answer?.get("text").string()
    return Message(
        id = id,
        session = json["session"].string().orEmpty(),
        account = json["account"].string(),
        text = PrivateText(json["text"].string().orEmpty()),
        choices = (json["choices"] as? JsonArray).orEmpty().mapNotNull { it.string()?.let(::PrivateText) },
        from = json["from"].string().orEmpty(),
        created = json["created"].string().orEmpty(),
        state = json["state"].string().orEmpty(),
        kind = json["kind"].string(),
        answer = answerText?.let {
            Answer(PrivateText(it), answer?.get("from").string().orEmpty(), answer?.get("at").string().orEmpty())
        },
    )
}

/** The value of a JSON string, or null for anything else. */
internal fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** Milliseconds since 1970; an invalid time counts as the oldest. */
internal fun millisOf(time: String): Long? = runCatching { Instant.parse(time).toEpochMilli() }.getOrNull()

/** Oldest first; messages of the same time keep their order. */
internal fun byTime(messages: Collection<Message>): List<Message> =
    messages.map { it to (millisOf(it.created) ?: Long.MIN_VALUE) }.sortedBy { it.second }.map { it.first }

/**
 * [changes] (oldest first) applied to [known] (oldest first): by id, the later answer wins, and a
 * deleted message goes.
 */
internal fun merge(known: List<Message>, changes: List<Message>): List<Message> {
    if (changes.isEmpty()) return known
    val all = LinkedHashMap<String, Message>()
    known.forEach { all[it.id] = it }
    for (message in changes) {
        if (message.state == "deleted") all.remove(message.id) else all[message.id] = message
    }
    return byTime(all.values)
}

/**
 * What stays of [messages] (oldest first): every open question, plus the newest [KEPT_MESSAGES] of
 * all. Above the character limit the oldest go first, never an open question.
 */
internal fun keep(messages: List<Message>): List<Message> {
    var characters = messages.sumOf { if (it.isOpenQuestion) it.size else 0L }
    var full = false
    val kept = ArrayList<Message>()
    for (at in messages.indices.reversed()) {
        val message = messages[at]
        if (message.isOpenQuestion) {
            kept.add(message)
        } else if (!full && messages.size - at <= KEPT_MESSAGES) {
            if (characters + message.size > KEPT_CHARACTERS) {
                full = true
            } else {
                characters += message.size
                kept.add(message)
            }
        }
    }
    kept.reverse()
    return kept
}
