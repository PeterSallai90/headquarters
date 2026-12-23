package app.headquarters.mobile.core

import java.net.URI
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** Everything that changes something on a PC. */
sealed interface WriteRequest {
    /** A delete of an id that no message can have: it only tells whether the write code is right. */
    data object CheckWriteCode : WriteRequest

    data class Answer(val id: String, val text: PrivateText) : WriteRequest

    /** [session] and [account] are left out of the request when null. */
    data class NewMessage(val session: String?, val account: String?, val text: PrivateText) : WriteRequest

    data class Delete(val id: String) : WriteRequest

    /** Starts a session on the PC (#139). A null [model] is "Default" and is left out. */
    data class StartSession(val project: String, val account: String, val model: String?) : WriteRequest

    /** Ends a session the PC started. */
    data class StopSession(val id: String) : WriteRequest

    /** Ends a started session and starts one with the same project, account and model, in one request. */
    data class StartFresh(val id: String) : WriteRequest
}

/** Why the PC does not start a session. */
sealed interface StartRefusal {
    data object NotSetUp : StartRefusal
    data object NotOffered : StartRefusal
    data object AlreadyListening : StartRefusal
    data object AlreadyStarting : StartRefusal

    /** After wrap-up time; [time] is when the PC shuts down, as "HH:MM". */
    data class TooLate(val time: String) : StartRefusal
    data object FolderMissing : StartRefusal
    data object LauncherFailed : StartRefusal
}

sealed interface WriteResult {
    data object Accepted : WriteResult
    data object CodeRejected : WriteResult

    /** A new message was stored, or a session was started. */
    data class Created(val id: String) : WriteResult

    /**
     * No session was started. [oldStopped] is for "Start fresh": whether the old session was ended all the
     * same; null for a plain start.
     */
    data class StartRefused(val why: StartRefusal, val oldStopped: Boolean?) : WriteResult

    /** "Start fresh": the session could not be ended, so nothing was started. */
    data object StopFailed : WriteResult

    /** 409: the message takes no answer; [notice] when it never did. */
    data class NotOpen(val notice: Boolean) : WriteResult

    /** 404: the PC does not have the message. */
    data object Gone : WriteResult
    data object Busy : WriteResult
    data object Refused : WriteResult

    /** The request was started and nothing says whether it arrived. */
    data object Unsure : WriteResult

    /** The last look before sending said no. Nothing was sent. */
    data object Withdrawn : WriteResult

    /** The relay could not be asked, or answered something else. */
    data class Failed(val status: RelayStatus) : WriteResult

    // Nothing was sent in the cases below.
    data object Cancelled : WriteResult
    data object TooManyAttempts : WriteResult
    data object NoneEnrolled : WriteResult
    data object Unavailable : WriteResult
    data object MustReenter : WriteResult
    data object NoWriteCode : WriteResult
    data object SameAsReadKey : WriteResult
}

private const val ID_LIMIT = 64

private val CLOCK = Regex("([01][0-9]|2[0-3]):[0-5][0-9]")

/** The call of a write. */
private fun pathOf(request: WriteRequest): String = when (request) {
    is WriteRequest.Answer -> "answer"
    is WriteRequest.NewMessage -> "message"
    is WriteRequest.Delete, WriteRequest.CheckWriteCode -> "delete"
    is WriteRequest.StartSession -> "start"
    is WriteRequest.StopSession -> "stop"
    is WriteRequest.StartFresh -> "start-fresh"
}

private fun timeOf(request: WriteRequest): WriteTime = when (request) {
    WriteRequest.CheckWriteCode -> WriteTime.Check
    is WriteRequest.Answer, is WriteRequest.NewMessage, is WriteRequest.Delete, is WriteRequest.StopSession ->
        WriteTime.Message

    is WriteRequest.StartSession -> WriteTime.Start
    is WriteRequest.StartFresh -> WriteTime.StartFresh
}

/** The body as it is sent: the text goes unchanged, as UTF-8. Also what the size limit counts. */
internal fun bodyOf(request: WriteRequest): String = buildJsonObject {
    when (request) {
        is WriteRequest.Answer -> {
            put("id", request.id)
            put("text", request.text.value)
        }

        is WriteRequest.NewMessage -> {
            put("text", request.text.value)
            request.session?.let { put("session", it) }
            request.account?.let { put("account", it) }
        }

        is WriteRequest.Delete -> put("id", request.id)
        WriteRequest.CheckWriteCode -> put("id", "check_write_code")
        is WriteRequest.StartSession -> {
            put("project", request.project)
            put("account", request.account)
            request.model?.let { put("model", it) }
        }

        is WriteRequest.StopSession -> put("id", request.id)
        is WriteRequest.StartFresh -> put("id", request.id)
    }
}.toString()

/** What a result says about the PC; null when it says nothing. */
internal fun statusAfter(result: WriteResult): RelayStatus? = when (result) {
    // The relay let the request in and answered it.
    WriteResult.Accepted, is WriteResult.Created, is WriteResult.NotOpen, WriteResult.Gone, WriteResult.Busy,
    WriteResult.Refused, is WriteResult.StartRefused, WriteResult.StopFailed,
    -> RelayStatus.Connected

    is WriteResult.Failed -> result.status
    else -> null
}

/** The name and host of a PC, as the fingerprint prompt shows them. */
internal fun promptSubtitle(name: String, address: String): String =
    "$name (${runCatching { URI(address).host }.getOrNull() ?: address})"

/**
 * The only write path. It asks for the fingerprint on every call, sends once and keeps nothing.
 *
 * What it records for the PC: a 401 sets [Pc.readKeyRejected]; a 429 sets [Pc.lockedUntil];
 * [WriteResult.MustReenter] deletes the vault key and the stored code and sets [Pc.writeCodeLost].
 */
class RelayWriter internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val vault: WriteCodeVault,
    private val http: RelayWrites,
    private val work: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
) {
    constructor(store: PcStore, box: SecretBox, vault: WriteCodeVault) : this(store, box, vault, RelayHttp())

    /**
     * One fingerprint window at a time: never two prompts on top of each other. It is held up to the end of the
     * window, not during the request, so that a long start does not keep a message from being sent.
     */
    private val oneAtATime = Mutex()

    /**
     * @param lastLook runs after the fingerprint, directly before the request, on the caller's thread and
     *   without suspending; false gives [WriteResult.Withdrawn] and nothing is sent
     */
    suspend fun send(pc: PcId, request: WriteRequest, lastLook: () -> Boolean = { true }): WriteResult {
        oneAtATime.lock()
        var locked = true
        val windowClosed = {
            if (locked) {
                locked = false
                oneAtATime.unlock()
            }
        }
        try {
            return write(pc, request, lastLook, windowClosed)
        } finally {
            windowClosed()
        }
    }

    private suspend fun write(
        id: PcId,
        request: WriteRequest,
        lastLook: () -> Boolean,
        windowClosed: () -> Unit,
    ): WriteResult {
        val pc = withContext(work) { store.load().pcs.find { it.id == id } }
            ?: return WriteResult.NoWriteCode
        val sealed = pc.writeCode
            ?: return if (pc.writeCodeLost) WriteResult.MustReenter else WriteResult.NoWriteCode
        when (runCatching { vault.availability() }.getOrDefault(FingerprintAvailability.Unavailable)) {
            FingerprintAvailability.NoneEnrolled -> return WriteResult.NoneEnrolled
            FingerprintAvailability.Unavailable -> return WriteResult.Unavailable
            FingerprintAvailability.Ready -> {}
        }
        val readKey = withContext(work) { runCatching { box.open(pc.id, pc.readKey) }.getOrNull() }
            ?: return WriteResult.Failed(RelayStatus.KeyRejected)
        try {
            val prompt = PromptText(title(request), promptSubtitle(pc.name, pc.address))
            val opened = try {
                vault.open(pc.id, sealed, prompt)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                OpenResult.Unavailable
            }
            windowClosed()
            return when (opened) {
                is OpenResult.Ok -> withCode(pc, request, readKey, opened.secret, lastLook)
                OpenResult.Cancelled -> WriteResult.Cancelled
                OpenResult.TooManyAttempts -> WriteResult.TooManyAttempts
                OpenResult.NoneEnrolled -> WriteResult.NoneEnrolled
                OpenResult.Unavailable -> WriteResult.Unavailable
                OpenResult.MustReenter -> dropCode(pc, sealed)
            }
        } finally {
            readKey.bytes.fill(0)
        }
    }

    /** The title of the fingerprint prompt: never anything of a message. */
    private fun title(request: WriteRequest): String = when (request) {
        WriteRequest.CheckWriteCode -> "Check write code"
        is WriteRequest.Answer -> "Answer question"
        is WriteRequest.NewMessage -> "Send message"
        is WriteRequest.Delete -> "Delete message"
        is WriteRequest.StartSession -> "Start session"
        is WriteRequest.StopSession -> "Stop session"
        is WriteRequest.StartFresh -> "Start fresh"
    }

    private suspend fun withCode(
        pc: Pc,
        request: WriteRequest,
        readKey: Secret,
        code: Secret,
        lastLook: () -> Boolean,
    ): WriteResult {
        try {
            // A write that was given up while the prompt was open is not sent.
            currentCoroutineContext().ensureActive()
            if (code.bytes.contentEquals(readKey.bytes)) return WriteResult.SameAsReadKey
            val body = bodyOf(request)
            // Nothing may wait between the last look and the request.
            if (!lastLook()) return WriteResult.Withdrawn
            val time = timeOf(request)
            val answer = http.post(pc.address, readKey, code, pathOf(request), body, time)
            val result = if (time == WriteTime.Check) checked(answer) else written(request, answer)
            record(pc, result)
            return result
        } finally {
            code.bytes.fill(0)
        }
    }

    /** "Not found" from the relay itself means that it accepted the code and looked for the id. */
    private fun checked(answer: PostAnswer): WriteResult = when (answer) {
        is PostAnswer.Failed -> WriteResult.Failed(answer.status)
        is PostAnswer.Http -> when {
            answer.code == 403 -> WriteResult.CodeRejected
            answer.code == 404 && isRelayNotFound(answer.body) -> WriteResult.Accepted
            else -> WriteResult.Failed(RelayStatus.NotARelay)
        }
    }

    /**
     * What a write came to. "Nothing was sent" holds only when the body was not
     * started or the relay itself refused; everything else that is unclear may have arrived.
     */
    private fun written(request: WriteRequest, answer: PostAnswer): WriteResult = when (answer) {
        is PostAnswer.Failed -> {
            val refused = answer.status == RelayStatus.KeyRejected || answer.status is RelayStatus.Locked
            if (answer.sent && !refused) WriteResult.Unsure else WriteResult.Failed(answer.status)
        }

        is PostAnswer.Http -> when {
            answer.code == 403 -> WriteResult.CodeRejected
            answer.code == 503 -> WriteResult.Busy
            else -> when (request) {
                is WriteRequest.StartSession -> started(answer)
                is WriteRequest.StopSession -> stopped(request, answer)
                is WriteRequest.StartFresh -> startedFresh(request, answer)
                else -> messageWritten(request, answer)
            }
        }
    }

    /** An answer, new message or delete. */
    private fun messageWritten(request: WriteRequest, answer: PostAnswer.Http): WriteResult {
        val id = (request as? WriteRequest.Answer)?.id ?: (request as? WriteRequest.Delete)?.id
        return when (answer.code) {
            200 -> if (id != null && field(answer.body, "id") == id) WriteResult.Accepted else WriteResult.Unsure
            201 -> newId(answer.body)?.takeIf { request is WriteRequest.NewMessage }?.let(WriteResult::Created)
                ?: WriteResult.Unsure

            400, 413 -> WriteResult.Refused
            404 -> if (id != null && isRelayNotFound(answer.body)) WriteResult.Gone else WriteResult.Unsure
            409 -> if (request is WriteRequest.Answer) {
                WriteResult.NotOpen(notice = field(answer.body, "error") == "not a question")
            } else {
                WriteResult.Unsure
            }

            else -> WriteResult.Unsure
        }
    }

    private fun started(answer: PostAnswer.Http): WriteResult = when (answer.code) {
        201 -> newId(answer.body)?.let(WriteResult::Created) ?: WriteResult.Unsure
        400 -> WriteResult.StartRefused(StartRefusal.NotOffered, oldStopped = null)
        409, 502 -> refusalOf(answer)?.let { WriteResult.StartRefused(it, oldStopped = null) } ?: WriteResult.Unsure
        else -> WriteResult.Unsure
    }

    private fun stopped(request: WriteRequest.StopSession, answer: PostAnswer.Http): WriteResult = when (answer.code) {
        200 -> if (field(answer.body, "id") == request.id) WriteResult.Accepted else WriteResult.Unsure
        400 -> WriteResult.Refused
        404 -> if (isRelayNotFound(answer.body)) WriteResult.Gone else WriteResult.Unsure
        else -> WriteResult.Unsure
    }

    /** Without the relay's word on whether the old session was ended, nothing is known. */
    private fun startedFresh(request: WriteRequest.StartFresh, answer: PostAnswer.Http): WriteResult {
        val stopped = flag(answer.body, "stopped")
        return when (answer.code) {
            201 -> newId(answer.body)?.takeIf { it != request.id }?.let(WriteResult::Created) ?: WriteResult.Unsure
            400 -> stopped?.let { WriteResult.StartRefused(StartRefusal.NotOffered, it) } ?: WriteResult.Unsure
            404 -> if (isRelayNotFound(answer.body)) WriteResult.Gone else WriteResult.Unsure
            409, 502 -> {
                val why = refusalOf(answer)
                if (why != null && stopped != null) WriteResult.StartRefused(why, stopped) else WriteResult.Unsure
            }

            500 -> when (stopped) {
                false -> WriteResult.StopFailed
                true -> WriteResult.StartRefused(StartRefusal.LauncherFailed, oldStopped = true)
                null -> WriteResult.Unsure
            }

            else -> WriteResult.Unsure
        }
    }

    /**
     * The reason of a 409 or 502 as the relay words it; null for anything else. "tailscale serve" answers 502
     * by itself when the relay is stopped.
     */
    private fun refusalOf(answer: PostAnswer.Http): StartRefusal? {
        val error = field(answer.body, "error")
        return if (answer.code == 409) {
            when (error) {
                "already listening" -> StartRefusal.AlreadyListening
                "already starting" -> StartRefusal.AlreadyStarting
                "after wrap-up time" ->
                    field(answer.body, "shutdown")?.takeIf(CLOCK::matches)?.let(StartRefusal::TooLate)

                else -> null
            }
        } else {
            when (error) {
                "starter not set up" -> StartRefusal.NotSetUp
                "project folder missing" -> StartRefusal.FolderMissing
                "launcher failed" -> StartRefusal.LauncherFailed
                else -> null
            }
        }
    }

    private fun newId(body: String?): String? = field(body, "id")?.takeIf { it.length in 1..ID_LIMIT }

    /** One string field of an answer, or null. */
    private fun field(body: String?, name: String): String? = body?.let {
        runCatching { Json.parseToJsonElement(it).jsonObject[name].string() }.getOrNull()
    }

    /** One true or false field of an answer, or null. */
    private fun flag(body: String?, name: String): Boolean? = body?.let {
        runCatching {
            (Json.parseToJsonElement(it).jsonObject[name] as? JsonPrimitive)?.takeUnless { v -> v.isString }
                ?.booleanOrNull
        }.getOrNull()
    }

    private fun isRelayNotFound(body: String?): Boolean = field(body, "error") == "not found"

    private suspend fun record(pc: Pc, result: WriteResult) {
        val status = statusAfter(result) ?: return
        withContext(work) {
            runCatching {
                store.update(pc.id) { if (it.sameAccess(pc)) it.after(status, now()) else it }
            }
        }
    }

    /** The stored code can never be read again. The read key and the PC stay. */
    private suspend fun dropCode(pc: Pc, sealed: Sealed): WriteResult {
        runCatching { vault.delete(pc.id) }
        withContext(work) {
            runCatching {
                store.update(pc.id) {
                    if (it.writeCode?.ct?.contentEquals(sealed.ct) == true) {
                        it.copy(writeCode = null, writeCodeLost = true)
                    } else {
                        it
                    }
                }
            }
        }
        return WriteResult.MustReenter
    }
}
