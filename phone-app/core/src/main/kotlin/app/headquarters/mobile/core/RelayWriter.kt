package app.headquarters.mobile.core

import java.net.URI
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/** Everything that changes something on a PC. */
sealed interface WriteRequest {
    /** A delete of an id that no message can have: it only tells whether the write code is right. */
    data object CheckWriteCode : WriteRequest

    data class Answer(val id: String, val text: PrivateText) : WriteRequest

    /** [session] and [account] are left out of the request when null. */
    data class NewMessage(val session: String?, val account: String?, val text: PrivateText) : WriteRequest

    data class Delete(val id: String) : WriteRequest
}

sealed interface WriteResult {
    data object Accepted : WriteResult
    data object CodeRejected : WriteResult

    /** A new message was stored. */
    data class Created(val id: String) : WriteResult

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

/** The name and host of a PC, as the fingerprint prompt shows them. */
internal fun promptSubtitle(name: String, address: String): String =
    "$name (${runCatching { URI(address).host }.getOrNull() ?: address})"

/**
 * The only write path. It asks for the fingerprint on every call and keeps nothing.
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

    /** One write at a time: never two prompts on top of each other. */
    private val oneAtATime = Mutex()

    suspend fun send(pc: PcId, request: WriteRequest, lastLook: () -> Boolean = { true }): WriteResult =
        oneAtATime.withLock { write(pc, request) }

    private suspend fun write(id: PcId, request: WriteRequest): WriteResult {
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
            return when (opened) {
                is OpenResult.Ok -> withCode(pc, request, readKey, opened.secret)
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

    private fun title(request: WriteRequest): String = when (request) {
        WriteRequest.CheckWriteCode -> "Check write code"
        else -> TODO("#138: prompt titles of the new writes")
    }

    private suspend fun withCode(pc: Pc, request: WriteRequest, readKey: Secret, code: Secret): WriteResult {
        try {
            // A write that was given up while the prompt was open is not sent.
            currentCoroutineContext().ensureActive()
            if (code.bytes.contentEquals(readKey.bytes)) return WriteResult.SameAsReadKey
            val result = when (request) {
                WriteRequest.CheckWriteCode -> checked(
                    http.post(pc.address, readKey, code, "delete", """{"id":"check_write_code"}"""),
                )
                else -> TODO("#138: answer, new message and delete")
            }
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

    private fun isRelayNotFound(body: String?): Boolean = body != null && runCatching {
        val error = Json.parseToJsonElement(body).jsonObject["error"] as? JsonPrimitive
        error != null && error.isString && error.content == "not found"
    }.getOrDefault(false)

    private suspend fun record(pc: Pc, result: WriteResult) {
        val status = when (result) {
            WriteResult.Accepted -> RelayStatus.Connected
            is WriteResult.Failed -> result.status
            else -> return
        }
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
