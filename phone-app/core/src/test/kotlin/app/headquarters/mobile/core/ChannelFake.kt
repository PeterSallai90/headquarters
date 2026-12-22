package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** A made-up time, [minute] minutes after 2026-01-01 00:00 UTC. */
fun created(minute: Int): String = java.time.Instant.ofEpochSecond(1_767_225_600L + minute * 60L).toString()

internal fun message(
    id: String,
    session: String = "Project C",
    text: String = "text of $id",
    minute: Int = 0,
    kind: String? = "notice",
    state: String = if (kind == "notice") "closed" else "open",
    from: String = "machine",
    account: String? = "C",
    choices: List<String> = emptyList(),
    answer: Answer? = null,
) = Message(
    id, session, account, PrivateText(text), choices.map(::PrivateText), from, created(minute), state, kind, answer,
)

internal fun Message.with(state: String = this.state, answer: Answer? = this.answer, session: String = this.session) =
    Message(id, session, account, text, choices, from, created, state, kind, answer)

/** One request as the fake saw it. [path] is "info", "presence", "messages" or "events". */
data class Read(
    val path: String,
    val limit: Int = 0,
    val offset: Int = 0,
    val open: Boolean = false,
    val after: String? = null,
    val wait: Int = 0,
)

/**
 * One relay in memory, with the cursor, "reset", paging, "open=1", presence and info of the real
 * one. Every answer can be replaced, held back or failed.
 */
internal class ChannelFake(var machineId: String? = "11111111-2222-3333-4444-555555555555") {
    /** Oldest first. */
    private val messages = LinkedHashMap<String, Message>()
    private val changedAt = HashMap<String, Int>()
    private val version = MutableStateFlow(0)

    /** Cursors older than this get "reset": true. */
    private var resetBefore = 0

    /** Null: the relay has no /presence. */
    var listeners: List<String>? = emptyList()

    /** Every answer of /events says "reset". */
    var alwaysReset = false

    val requests = mutableListOf<Read>()

    /** Answers this instead of the normal answer when it returns a value. */
    var fail: (Read) -> ReadAnswer<Nothing>? = { null }

    /** A request for which this returns a deferred waits until it is completed. */
    var hold: (Read) -> CompletableDeferred<Unit>? = { null }

    /** A page with more messages than this is too large. */
    var maxPageSize = Int.MAX_VALUE

    /** A page that holds one of these is too large, however small. */
    val oversized = mutableSetOf<String>()

    var inFlight = 0
        private set
    var maxInFlight = 0
        private set

    val all: List<Message> get() = messages.values.toList()

    fun put(vararg added: Message) = putAll(added.toList())

    fun putAll(added: List<Message>) {
        val next = version.value + 1
        for (m in added) {
            messages[m.id] = m
            changedAt[m.id] = next
        }
        version.value = next
    }

    fun change(id: String, edit: (Message) -> Message) = put(edit(messages.getValue(id)))

    fun delete(id: String) = change(id) { it.with(state = "deleted") }

    /** Removes messages without telling anyone, as the relay does with old finished ones. */
    fun removeSilently(vararg ids: String) = ids.forEach { messages.remove(it); changedAt.remove(it) }

    /** Removes messages without a change record, then makes every earlier cursor unknown. */
    fun removeAndReset(vararg ids: String) {
        ids.forEach { messages.remove(it); changedAt.remove(it) }
        resetBefore = version.value + 1
        version.value = resetBefore
    }

    fun count(path: String) = requests.count { it.path == path }

    private val cursor get() = "v1.${version.value}."

    private suspend fun <T> answer(read: Read, value: suspend () -> ReadAnswer<T>): ReadAnswer<T> {
        requests.add(read)
        inFlight++
        maxInFlight = maxOf(maxInFlight, inFlight)
        try {
            hold(read)?.await()
            return fail(read) ?: value()
        } finally {
            inFlight--
        }
    }

    suspend fun info(): ReadAnswer<String> = answer(Read("info")) {
        machineId?.let { ReadAnswer.Ok(it) } ?: ReadAnswer.Missing
    }

    suspend fun presence(): ReadAnswer<Set<String>> = answer(Read("presence")) {
        listeners?.let { names -> ReadAnswer.Ok(names.map { sessionKey(it) }.toSet()) } ?: ReadAnswer.Missing
    }

    suspend fun messages(limit: Int, offset: Int, open: Boolean): ReadAnswer<Page> =
        answer(Read("messages", limit = limit, offset = offset, open = open)) {
            val list = messages.values.reversed().filter { !open || it.state == "open" }
            val page = list.drop(offset).take(limit)
            if (page.size > maxPageSize || page.any { it.id in oversized }) {
                ReadAnswer.TooLarge
            } else {
                ReadAnswer.Ok(Page(page, cursor, if (offset + limit < list.size) offset + limit else null))
            }
        }

    suspend fun changes(after: String, waitSeconds: Int): ReadAnswer<Changes> =
        answer(Read("events", after = after, wait = waitSeconds)) {
            val since = after.removePrefix("v1.").removeSuffix(".").toIntOrNull()
            if (since == null) return@answer ReadAnswer.BadCursor
            if (since >= version.value && waitSeconds > 0) {
                val changed = withTimeoutOrNull(waitSeconds * 1000L) { version.first { it > since } }
                // The real relay looks at its store every 250 ms (ADR 0014).
                if (changed != null) delay(250)
            }
            if (alwaysReset || since < resetBefore) return@answer ReadAnswer.Ok(Changes(emptyList(), cursor, reset = true))
            val changed = messages.values.filter { changedAt.getValue(it.id) > since }
            ReadAnswer.Ok(Changes(changed, cursor, reset = false))
        }

    // ---- the same relay behind the HTTPS FakeRelay ----

    private fun json(list: List<Message>, extra: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit): String =
        buildJsonObject {
            putJsonArray("messages") {
                for (m in list) {
                    addJsonObject {
                        put("id", m.id)
                        put("session", m.session)
                        put("account", m.account)
                        put("text", m.text.value)
                        putJsonArray("choices") { m.choices.forEach { add(kotlinx.serialization.json.JsonPrimitive(it.value)) } }
                        put("from", m.from)
                        put("created", m.created)
                        put("state", m.state)
                        m.kind?.let { put("kind", it) }
                        val a = m.answer
                        if (a == null) put("answer", JsonNull) else putJsonObject("answer") {
                            put("text", a.text.value)
                            put("from", a.from)
                            put("at", a.at)
                        }
                        put("seen", false)
                    }
                }
            }
            put("cursor", cursor)
            extra()
        }.toString()

    /** Answers one HTTPS request at once (a long poll is not held). */
    fun http(request: Received): Reply {
        val query = request.query.orEmpty().split('&').filter { it.isNotEmpty() }
            .associate { it.substringBefore('=') to it.substringAfter('=') }
        return when (request.path) {
            "/info" -> machineId?.let { Reply(200, """{"machine":{"id":"$it","label":"box"}}""") }
                ?: Reply(404, """{"error":"not found"}""")
            "/presence" -> listeners?.let { names ->
                val sessions = buildJsonObject {
                    putJsonArray("sessions") {
                        for (n in names) addJsonObject {
                            put("session", n)
                            put("account", "C")
                            put("state", "listening")
                        }
                    }
                }
                Reply(200, sessions.toString())
            } ?: Reply(404, """{"error":"not found"}""")
            "/messages" -> {
                val limit = query["limit"]?.toInt() ?: 200
                val offset = query["offset"]?.toInt() ?: 0
                val list = messages.values.reversed().filter { query["open"] != "1" || it.state == "open" }
                val next = if (offset + limit < list.size) offset + limit else null
                Reply(200, json(list.drop(offset).take(limit)) { put("nextOffset", next) })
            }
            "/events" -> {
                val since = query["after"]?.removePrefix("v1.")?.removeSuffix(".")?.toIntOrNull() ?: version.value
                Reply(200, json(messages.values.filter { changedAt.getValue(it.id) > since }) {})
            }
            else -> Reply(404, """{"error":"not found"}""")
        }
    }
}

/** Several fake relays, told apart by their address. */
internal class FakeNet(private val relays: Map<String, ChannelFake>) : RelayReads {
    override suspend fun info(address: String, key: Secret) = relays.getValue(address).info()

    override suspend fun presence(address: String, key: Secret) = relays.getValue(address).presence()

    override suspend fun messages(address: String, key: Secret, limit: Int, offset: Int, open: Boolean) =
        relays.getValue(address).messages(limit, offset, open)

    override suspend fun changes(address: String, key: Secret, after: String, waitSeconds: Int) =
        relays.getValue(address).changes(after, waitSeconds)
}
