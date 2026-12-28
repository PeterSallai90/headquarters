package app.headquarters.mobile.core

import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.Proxy
import java.net.SocketException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.X509TrustManager
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromStream
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.ConnectionSpec
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

/** What came back from a write. */
internal sealed interface PostAnswer {
    /** An HTTP answer other than 401 and 429; [body] is null when it is too long. */
    class Http(val code: Int, val body: String?) : PostAnswer

    /** [sent]: the body was started, so the relay may have run it. */
    class Failed(val status: RelayStatus, val sent: Boolean = false) : PostAnswer
}

/**
 * The only use of OkHttp.
 *
 * @param trust only for tests with their own certificate authority; null uses the system's authorities
 * @param timeoutMillis how long one request may take in total; only tests use another value
 * @param writeMillis the time limit of an answer, new message, delete or stop; only tests use another value
 * @param startMillis the time limit of a start; the PC may take 30 s
 * @param startFreshMillis the time limit of "Start fresh", which stops and starts
 */
internal class RelayHttp(
    private val trust: X509TrustManager? = null,
    val timeoutMillis: Long = 10_000,
    private val writeMillis: Long = 30_000,
    val startMillis: Long = 50_000,
    val startFreshMillis: Long = 75_000,
) : RelayReads, RelayWrites, RelayCheck, UpdateSource {
    private val client: OkHttpClient by lazy {
        val builder = OkHttpClient.Builder()
            // One request is one request: nothing is followed or repeated.
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            // TLS only: plain HTTP is impossible.
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            .protocols(listOf(Protocol.HTTP_1_1))
            // The PC is reached directly; a Wi-Fi proxy never learns its name.
            .proxy(Proxy.NO_PROXY)
            // No kept connections: an old, dead one would fail a request that may not be repeated.
            .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
            // No waiting queue: it would count against the time limit of the waiting PC.
            .dispatcher(
                Dispatcher().apply {
                    maxRequests = PARALLEL
                    maxRequestsPerHost = PARALLEL
                },
            )
            .callTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
            .connectTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
            .readTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
            .writeTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
            .addNetworkInterceptor { chain ->
                val response = chain.proceed(chain.request())
                // OkHttp repeats a request by itself after 503 with "Retry-After: 0".
                if (response.code == 503) response.newBuilder().removeHeader("Retry-After").build() else response
            }
        if (trust != null) {
            val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
            builder.sslSocketFactory(context.socketFactory, trust)
        }
        builder.build()
    }

    /** How long a request may take in total, and how long without any data. Connecting: [timeoutMillis]. */
    private data class Limit(val totalMillis: Long, val silenceMillis: Long)

    private val short = Limit(timeoutMillis, timeoutMillis)

    /** A write starts a process on the PC that may wait for the store. */
    private val write = Limit(writeMillis, writeMillis)

    /** The PC answers a start when its launcher has ended: nothing comes before that. */
    private val start = Limit(startMillis, startMillis)

    private val startFresh = Limit(startFreshMillis, startFreshMillis)

    /** Message pages can be large and slow to arrive. */
    private val page = Limit(LONG_MILLIS, timeoutMillis)

    /** The relay holds a waiting `/events` for up to 25 s. */
    private val poll = Limit(LONG_MILLIS, POLL_SILENCE_MILLIS)

    /** The file of an update: large, but it must keep moving. */
    private val file = Limit(DOWNLOAD_MILLIS, DOWNLOAD_SILENCE_MILLIS)

    private val longClients = ConcurrentHashMap<Limit, OkHttpClient>()

    /** A client with other limits shares everything else with [client]. */
    private fun clientFor(limit: Limit): OkHttpClient = if (limit == short) {
        client
    } else {
        longClients.computeIfAbsent(limit) {
            client.newBuilder()
                .callTimeout(it.totalMillis, TimeUnit.MILLISECONDS)
                .readTimeout(it.silenceMillis, TimeUnit.MILLISECONDS)
                .writeTimeout(it.silenceMillis, TimeUnit.MILLISECONDS)
                .build()
        }
    }

    /** The status check: the relay answers at once and moves no message text. */
    override suspend fun events(address: String, readKey: Secret): RelayStatus {
        val request = request(address, "events", readKey) ?: return RelayStatus.NotARelay
        return exchange(request.get().build(), { it }) { response ->
            when (response.code) {
                200 -> if (isRelayAnswer(text(response))) RelayStatus.Connected else RelayStatus.NotARelay
                401 -> RelayStatus.KeyRejected
                429 -> locked(response)
                else -> RelayStatus.NotARelay
            }
        }
    }

    override suspend fun info(address: String, key: Secret): ReadAnswer<String> =
        read(address, key, "info", emptyList(), short) { answer ->
            val id = (answer["machine"] as? JsonObject)?.get("id").string()
            if (id != null && UUID.matches(id)) ReadAnswer.Ok(id.lowercase()) else ReadAnswer.Missing
        }

    override suspend fun presence(address: String, key: Secret): ReadAnswer<Presence> =
        read(address, key, "presence", emptyList(), short) { answer ->
            val sessions = answer["sessions"] as? JsonArray ?: return@read notARelay()
            val listeners = sessions.mapNotNull { (it as? JsonObject)?.let(::listenerOf) }
            ReadAnswer.Ok(Presence(listeners, accountsOf(answer, listeners)))
        }

    override suspend fun starter(address: String, key: Secret): ReadAnswer<Starter> =
        read(address, key, "starter", emptyList(), short) { ReadAnswer.Ok(starterOf(it)) }

    override suspend fun app(address: String, key: Secret): ReadAnswer<PublishedApp> =
        read(address, key, "app", emptyList(), short) { answer ->
            publishedOf(answer["app"] as? JsonObject)?.let { ReadAnswer.Ok(it) } ?: notARelay()
        }

    /** The answer is data: every field is checked. */
    private fun publishedOf(app: JsonObject?): PublishedApp? {
        if (app == null) return null
        fun number(name: String, max: Long): Long? = (app[name] as? JsonPrimitive)
            ?.takeUnless { it.isString }?.content?.toLongOrNull()?.takeIf { it in 1..max }
        val id = app["applicationId"].string() ?: return null
        val code = number("versionCode", MAX_VERSION_CODE) ?: return null
        val name = app["versionName"].string()?.takeIf { VERSION_NAME.matches(it) } ?: return null
        val size = number("size", MAX_APP_BYTES) ?: return null
        val sha256 = app["sha256"].string()?.takeIf { SHA256.matches(it) } ?: return null
        return PublishedApp(id, code, name, size, sha256)
    }

    override suspend fun apk(
        address: String,
        key: Secret,
        size: Long,
        to: File,
        progress: (Long) -> Unit,
    ): Download {
        val request = request(address, "app/apk", key) ?: return Download.Failed(RelayStatus.NotARelay)
        // After a cancel the thread that writes deletes its own file: every download has its own name.
        return exchange<Download>(request.get().build(), { Download.Failed(it) }, file, { to.delete() }) { response ->
            when (response.code) {
                200 -> store(response, size, to, progress)
                401 -> Download.Failed(RelayStatus.KeyRejected)
                404, 500 -> Download.Gone
                429 -> Download.Failed(locked(response))
                503 -> Download.Busy
                else -> Download.Failed(RelayStatus.NotARelay)
            }
        }
    }

    /** Streams the body into [to] and hashes it on the way; at most [size] + 1 bytes are taken. */
    private fun store(response: Response, size: Long, to: File, progress: (Long) -> Unit): Download {
        val length = response.body.contentLength()
        if (length >= 0 && length != size) return Download.Done(length, "")
        val digest = MessageDigest.getInstance("SHA-256")
        var total = 0L
        val out = try {
            FileOutputStream(to)
        } catch (e: IOException) {
            return Download.NotStored
        }
        var complete = false
        try {
            val input = response.body.byteStream()
            val buffer = ByteArray(DOWNLOAD_BUFFER)
            while (total <= size) {
                val read = try {
                    input.read(buffer, 0, minOf(buffer.size.toLong(), size + 1 - total).toInt())
                } catch (e: IOException) {
                    return Download.Failed(RelayStatus.Offline)
                }
                if (read < 0) break
                try {
                    out.write(buffer, 0, read)
                } catch (e: IOException) {
                    return Download.NotStored
                }
                digest.update(buffer, 0, read)
                total += read
                progress(total)
            }
            try {
                out.close()
            } catch (e: IOException) {
                return Download.NotStored
            }
            complete = true
        } finally {
            if (!complete) {
                runCatching { out.close() }
                to.delete()
            }
        }
        return Download.Done(total, digest.digest().joinToString("") { "%02x".format(it) })
    }

    private fun listenerOf(json: JsonObject): Listener? {
        val name = json["session"].string() ?: return null
        return Listener(name, sessionKey(name), json["account"].string()?.takeIf { it.isNotEmpty() })
    }

    /** Whether each account listens; without the relay's word for it, what the listed sessions show. */
    private fun accountsOf(answer: JsonObject, listeners: List<Listener>): Map<String, Boolean> {
        val told = (answer["accounts"] as? JsonObject)?.mapNotNull { (account, state) ->
            state.string()?.let { account to (it == "listening") }
        }
        if (!told.isNullOrEmpty()) return told.toMap()
        return ACCOUNTS.associateWith { account -> listeners.any { it.account == account } }
    }

    override suspend fun messages(
        address: String,
        key: Secret,
        limit: Int,
        offset: Int,
        open: Boolean,
    ): ReadAnswer<Page> {
        val query = listOfNotNull("limit" to "$limit", "offset" to "$offset", ("open" to "1").takeIf { open })
        return read(address, key, "messages", query, page) { answer ->
            val cursor = cursorOf(answer)
            val list = messagesOf(answer)
            if (cursor == null || list == null) return@read notARelay()
            val next = (answer["nextOffset"] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull
            ReadAnswer.Ok(Page(list, cursor, next))
        }
    }

    override suspend fun changes(
        address: String,
        key: Secret,
        after: String,
        waitSeconds: Int,
    ): ReadAnswer<Changes> {
        val query = listOf("after" to after, "wait" to "$waitSeconds")
        return read(address, key, "events", query, if (waitSeconds > 0) poll else page) { answer ->
            val cursor = cursorOf(answer)
            val list = messagesOf(answer)
            if (cursor == null || list == null) return@read notARelay()
            val reset = (answer["reset"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull == true
            ReadAnswer.Ok(Changes(list, cursor, reset))
        }
    }

    /** A reading call: a GET with the read key, answered with one JSON object of at most 16 MB. */
    private suspend fun <T> read(
        address: String,
        key: Secret,
        path: String,
        query: List<Pair<String, String>>,
        limit: Limit,
        value: (JsonObject) -> ReadAnswer<T>,
    ): ReadAnswer<T> {
        val request = request(address, path, key, query) ?: return notARelay()
        return exchange<ReadAnswer<T>>(request.get().build(), { ReadAnswer.Failed(it) }, limit) { response ->
            when (response.code) {
                200 -> json(response, value)
                400 -> ReadAnswer.BadCursor
                401 -> ReadAnswer.Failed(RelayStatus.KeyRejected)
                404 -> ReadAnswer.Missing
                429 -> ReadAnswer.Failed(locked(response))
                else -> notARelay()
            }
        }
    }

    /** Parsed from the stream, so that a large answer is never held as one text. */
    @OptIn(ExperimentalSerializationApi::class)
    private fun <T> json(response: Response, value: (JsonObject) -> ReadAnswer<T>): ReadAnswer<T> {
        val stream = Bounded(response.body.byteStream(), ANSWER_LIMIT)
        if (response.body.contentLength() > ANSWER_LIMIT) return ReadAnswer.TooLarge
        val answer = try {
            Json.decodeFromStream(JsonElement.serializer(), stream)
        } catch (e: Exception) {
            if (stream.exceeded) return ReadAnswer.TooLarge
            throw e
        }
        return (answer as? JsonObject)?.let(value) ?: notARelay()
    }

    private fun notARelay() = ReadAnswer.Failed(RelayStatus.NotARelay)

    /** The cursor of an answer of a channel relay, or null. */
    private fun cursorOf(answer: JsonObject): String? = answer["cursor"].string()?.takeIf { it.startsWith("v1.") }

    private fun messagesOf(answer: JsonObject): List<Message>? =
        (answer["messages"] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.let(::messageOf) }

    /** A write: sent at most once. */
    override suspend fun post(
        address: String,
        readKey: Secret,
        writeCode: Secret,
        path: String,
        json: String,
        time: WriteTime,
    ): PostAnswer {
        val notARelay = PostAnswer.Failed(RelayStatus.NotARelay)
        val request = request(address, path, readKey) ?: return notARelay
        val body = OneShot(json)
        val built = runCatching {
            request.header("X-Write-Code", writeCode.bytes.decodeToString()).post(body).build()
        }.getOrNull() ?: return notARelay
        val limit = when (time) {
            WriteTime.Check -> short
            WriteTime.Message -> write
            WriteTime.Start -> start
            WriteTime.StartFresh -> startFresh
        }
        return exchange<PostAnswer>(built, { PostAnswer.Failed(it, body.started) }, limit) { response ->
            when (response.code) {
                401 -> PostAnswer.Failed(RelayStatus.KeyRejected)
                429 -> PostAnswer.Failed(locked(response))
                else -> PostAnswer.Http(response.code, text(response))
            }
        }
    }

    private fun request(
        address: String,
        path: String,
        readKey: Secret,
        query: List<Pair<String, String>> = emptyList(),
    ): Request.Builder? = runCatching {
        val url = address.toHttpUrl()
        require(url.isHttps)
        val target = url.newBuilder().addPathSegments(path)
        query.forEach { (name, value) -> target.addQueryParameter(name, value) }
        Request.Builder()
            .url(target.build())
            .header("Authorization", "Bearer " + readKey.bytes.decodeToString())
    }.getOrNull()

    /**
     * The time limit is also enforced here, because a hanging name lookup cannot be interrupted.
     * Errors end as a status; their messages are dropped, as they can hold the host name.
     */
    private suspend fun <T : Any> exchange(
        request: Request,
        failed: (RelayStatus) -> T,
        limit: Limit = short,
        discard: () -> Unit = {},
        answered: (Response) -> T,
    ): T = withTimeoutOrNull(limit.totalMillis) {
        suspendCancellableCoroutine { continuation ->
            val call = clientFor(limit).newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        continuation.resume(failed(statusOf(e)))
                    }

                    override fun onResponse(call: Call, response: Response) {
                        val result = try {
                            response.use(answered)
                        } catch (e: Exception) {
                            failed(statusOf(e))
                        }
                        // Given up meanwhile: nobody takes the result.
                        if (continuation.isActive) continuation.resume(result) else discard()
                    }
                },
            )
        }
    } ?: failed(RelayStatus.Offline)

    private fun statusOf(error: Throwable): RelayStatus {
        val chain = mutableSetOf<Throwable>()
        fun collect(e: Throwable) {
            if (chain.add(e)) {
                e.cause?.let(::collect)
                e.suppressed.forEach(::collect)
            }
        }
        collect(error)
        return when {
            chain.any { it is CertificateException || it is SSLPeerUnverifiedException } -> RelayStatus.CertificateError
            chain.any {
                it is UnknownHostException || it is SocketException || it is InterruptedIOException || it is EOFException
            } -> RelayStatus.Offline
            else -> RelayStatus.NotARelay
        }
    }

    /** At most 64 KB; null when the answer is longer. */
    private fun text(response: Response): String? {
        val source = response.body.source()
        return if (source.request(BODY_LIMIT + 1L)) null else source.readUtf8()
    }

    private fun isRelayAnswer(text: String?): Boolean = text != null && runCatching {
        val answer = Json.parseToJsonElement(text).jsonObject
        val cursor = answer["cursor"] as? JsonPrimitive
        cursor != null && cursor.isString && cursor.content.startsWith("v1.") && answer["messages"] is JsonArray
    }.getOrDefault(false)

    private fun locked(response: Response): RelayStatus.Locked {
        val seconds = response.header("Retry-After")?.trim()?.toLongOrNull()?.takeIf { it >= 0 }
        val minutes = if (seconds == null) UNKNOWN_LOCK_MINUTES else minutesFor(seconds, 60)
        return RelayStatus.Locked(minutes)
    }

    /** Counts the bytes while they are read and stops at [limit]. */
    private class Bounded(stream: InputStream, private val limit: Long) : FilterInputStream(stream) {
        private var count = 0L
        var exceeded = false
            private set

        override fun read(): Int = super.read().also { if (it >= 0) counted(1) }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
            super.read(buffer, offset, length).also { if (it > 0) counted(it) }

        private fun counted(bytes: Int) {
            count += bytes
            if (count > limit) {
                exceeded = true
                throw IOException("the answer is too large")
            }
        }
    }

    /** Sent once: without this, OkHttp may send a body again. */
    private class OneShot(json: String) : RequestBody() {
        private val bytes = json.encodeToByteArray()

        /** Set before the first byte of the body: until then the relay cannot run anything. */
        @Volatile var started = false
            private set

        override fun contentType() = "application/json".toMediaType()

        override fun contentLength() = bytes.size.toLong()

        override fun isOneShot() = true

        override fun writeTo(sink: BufferedSink) {
            started = true
            sink.write(bytes)
        }
    }

    private companion object {
        const val BODY_LIMIT = 65_536
        const val PARALLEL = 256
        const val UNKNOWN_LOCK_MINUTES = 10
        const val DOWNLOAD_MILLIS = 30 * 60_000L
        const val DOWNLOAD_SILENCE_MILLIS = 30_000L
        const val DOWNLOAD_BUFFER = 65_536
        const val MAX_APP_BYTES = 209_715_200L
        const val MAX_VERSION_CODE = 2_100_000_000L
        val VERSION_NAME = Regex("""[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}""")
        val SHA256 = Regex("[0-9a-f]{64}")
        const val ANSWER_LIMIT = 16L * 1024 * 1024
        const val LONG_MILLIS = 60_000L
        const val POLL_SILENCE_MILLIS = 35_000L
        val UUID = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
    }
}

/** [amount] in units of which [perMinute] make a minute, rounded up to 1..1440 minutes. */
internal fun minutesFor(amount: Long, perMinute: Long): Int =
    (amount / perMinute + if (amount % perMinute == 0L) 0 else 1).coerceIn(1L, 1440L).toInt()
