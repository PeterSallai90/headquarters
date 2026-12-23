package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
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

/** One write as the fake saw it. [path] is "answer", "message", "delete", "start", "stop" or "start-fresh". */
internal data class Written(val path: String, val json: String, val writeCode: String, val time: WriteTime) {
    /** Not the short time limit of the write code check. */
    val slow: Boolean get() = time != WriteTime.Check

    private val body: JsonObject get() = Json.parseToJsonElement(json).jsonObject

    /** A field of the body; null when it is left out. */
    fun field(name: String): String? = body[name].string()

    val fields: Set<String> get() = body.keys
}

/** A made-up project of the starter (#139). */
internal val STORY = StarterProject("example-story", "Example Story")
internal val GAME = StarterProject("example-game", "Example Game")

/** A started session as GET /starter lists it. */
internal fun started(
    id: String,
    project: String = STORY.id,
    account: String = "C",
    model: String? = null,
    state: SessionState = SessionState.Listening,
    session: String? = (if (project == GAME.id) GAME.name else STORY.name) + " " + account,
) = StartedSession(
    id = id, project = project, session = session, account = account, model = model, state = state,
    started = created(0),
)

internal fun offer(
    sessions: List<StartedSession> = emptyList(),
    projects: List<StarterProject> = listOf(STORY, GAME),
    accounts: List<String> = listOf("C", "P"),
    models: List<String> = listOf("example-model"),
    configured: Boolean = true,
    startFresh: Boolean = true,
) = Starter(
    configured = configured, startFresh = startFresh, projects = projects, accounts = accounts, models = models,
    sessions = sessions,
)

private fun notFound() = PostAnswer.Http(404, """{"error":"not found"}""")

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

    /** The account of a listener whose account is not C. */
    val listenerAccounts = HashMap<String, String?>()

    /** Null: an account listens when a listener has it. */
    var accountStates: Map<String, Boolean>? = null

    var writeCode = WRITE_CODE

    /** What GET /starter answers (#139); null: the relay does not have the call. */
    var starter: Starter? = null

    private var sessionNumber = 0

    /** Changes the state of one started session, as the PC would. */
    fun sessionState(id: String, state: SessionState) = sessions { all ->
        all.map { if (it.id == id) started(it.id, it.project, it.account, it.model, state, it.session) else it }
    }

    fun endSession(id: String) = sessions { all -> all.filterNot { it.id == id } }

    private fun sessions(edit: (List<StartedSession>) -> List<StartedSession>) {
        val s = checkNotNull(starter)
        starter = offer(edit(s.sessions), s.projects, s.accounts, s.models, s.configured, s.startFresh)
    }

    /** The answer is what the PC knew when it was asked, also when it arrives late. */
    suspend fun readStarter(): ReadAnswer<Starter> {
        val now = starter
        return answer(Read("starter")) { now?.let { ReadAnswer.Ok(it) } ?: ReadAnswer.Missing }
    }

    val writes = mutableListOf<Written>()

    /** Answers this to a write without running it. */
    var failWrite: (Written) -> PostAnswer? = { null }

    /** Runs the write and then answers this: "applied, then no answer". */
    var lostReply: (Written) -> PostAnswer? = { null }

    /** A write for which this returns a deferred waits before it is run. */
    var holdWrite: (Written) -> CompletableDeferred<Unit>? = { null }

    /** As [holdWrite], but the write is run and only its answer waits. */
    var holdReply: (Written) -> CompletableDeferred<Unit>? = { null }

    private var sent = 0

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

    private fun accountOf(listener: String): String? =
        if (listener in listenerAccounts) listenerAccounts[listener] else "C"

    suspend fun presence(): ReadAnswer<Presence> = answer(Read("presence")) {
        listeners?.let { names ->
            val sessions = names.filter { it.isNotEmpty() }.map { Listener(it, sessionKey(it), accountOf(it)) }
            val accounts = accountStates
                ?: listOf("C", "P", "L").associateWith { code -> names.any { accountOf(it) == code } }
            ReadAnswer.Ok(Presence(sessions, accounts))
        } ?: ReadAnswer.Missing
    }

    /** The request of the status check; recorded with the path "check". */
    suspend fun check(): RelayStatus {
        val answer = answer<RelayStatus>(Read("check")) { ReadAnswer.Ok(RelayStatus.Connected) }
        return when (answer) {
            is ReadAnswer.Ok -> answer.value
            is ReadAnswer.Failed -> answer.status
            else -> RelayStatus.NotARelay
        }
    }

    suspend fun write(path: String, code: String, json: String, time: WriteTime): PostAnswer {
        val written = Written(path, json, code, time)
        writes.add(written)
        holdWrite(written)?.await()
        failWrite(written)?.let { return it }
        val reply = apply(written)
        holdReply(written)?.await()
        return lostReply(written) ?: reply
    }

    private fun begin(project: String, account: String, model: String?): String {
        val id = "new${++sessionNumber}"
        sessions { it + started(id, project, account, model, SessionState.Starting) }
        return id
    }

    /** The rules of the real relay for the writes. */
    private fun apply(written: Written): PostAnswer {
        if (written.writeCode != writeCode) return PostAnswer.Http(403, """{"error":"forbidden"}""")
        val id = written.field("id")
        val known = id?.let { messages[it] }
        return when (written.path) {
            "message" -> {
                val new = "sent${++sent}"
                put(
                    message(
                        new, written.field("session").orEmpty(), written.field("text")!!, minute = 1000 + sent,
                        kind = "task", from = "phone", account = written.field("account"),
                    ),
                )
                PostAnswer.Http(201, """{"id":"$new"}""")
            }
            "answer" -> when {
                known == null -> notFound()
                known.state == "closed" -> PostAnswer.Http(409, """{"error":"not a question"}""")
                known.state == "answered" || known.state == "deleted" ->
                    PostAnswer.Http(409, """{"error":"already answered"}""")
                else -> {
                    val answer = Answer(PrivateText(written.field("text")!!), "phone", created(999))
                    change(known.id) { it.with(state = "answered", answer = answer) }
                    PostAnswer.Http(200, """{"id":"$id"}""")
                }
            }
            "delete" -> if (known == null) {
                notFound()
            } else {
                delete(known.id)
                PostAnswer.Http(200, """{"id":"$id"}""")
            }
            "start" -> {
                val new = begin(written.field("project")!!, written.field("account")!!, written.field("model"))
                PostAnswer.Http(201, """{"id":"$new","state":"starting"}""")
            }
            "stop" -> if (starter?.sessions?.any { it.id == id } != true) {
                notFound()
            } else {
                endSession(id!!)
                PostAnswer.Http(200, """{"id":"$id"}""")
            }
            "start-fresh" -> {
                val old = starter?.sessions?.find { it.id == id }
                if (old == null) {
                    PostAnswer.Http(404, """{"error":"not found","stopped":false}""")
                } else {
                    endSession(old.id)
                    val new = begin(old.project, old.account, old.model)
                    PostAnswer.Http(201, """{"id":"$new","state":"starting","stopped":true}""")
                }
            }
            else -> notFound()
        }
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
internal class FakeNet(private val relays: Map<String, ChannelFake>) : RelayReads, RelayWrites, RelayCheck {
    override suspend fun post(
        address: String,
        readKey: Secret,
        writeCode: Secret,
        path: String,
        json: String,
        time: WriteTime,
    ) = relays.getValue(address).write(path, writeCode.bytes.decodeToString(), json, time)

    override suspend fun starter(address: String, key: Secret) = relays.getValue(address).readStarter()

    override suspend fun events(address: String, readKey: Secret) = relays.getValue(address).check()

    override suspend fun info(address: String, key: Secret) = relays.getValue(address).info()

    override suspend fun presence(address: String, key: Secret) = relays.getValue(address).presence()

    override suspend fun messages(address: String, key: Secret, limit: Int, offset: Int, open: Boolean) =
        relays.getValue(address).messages(limit, offset, open)

    override suspend fun changes(address: String, key: Secret, after: String, waitSeconds: Int) =
        relays.getValue(address).changes(after, waitSeconds)
}
