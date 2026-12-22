package app.headquarters.mobile.core

import java.io.EOFException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.Proxy
import java.net.SocketException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.X509TrustManager
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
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

    class Failed(val status: RelayStatus) : PostAnswer
}

/**
 * The only use of OkHttp.
 *
 * @param trust only for tests with their own certificate authority; null uses the system's authorities
 * @param timeoutMillis how long one request may take in total; only tests use another value
 */
internal class RelayHttp(private val trust: X509TrustManager? = null, val timeoutMillis: Long = 10_000) : RelayReads {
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

    /** The status check: the relay answers at once and moves no message text. */
    suspend fun events(address: String, readKey: Secret): RelayStatus {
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

    override suspend fun info(address: String, key: Secret): ReadAnswer<String> = TODO()

    override suspend fun presence(address: String, key: Secret): ReadAnswer<Set<String>> = TODO()

    override suspend fun messages(
        address: String,
        key: Secret,
        limit: Int,
        offset: Int,
        open: Boolean,
    ): ReadAnswer<Page> = TODO()

    override suspend fun changes(
        address: String,
        key: Secret,
        after: String,
        waitSeconds: Int,
    ): ReadAnswer<Changes> = TODO()

    /** A write: sent at most once. */
    suspend fun post(address: String, readKey: Secret, writeCode: Secret, path: String, json: String): PostAnswer {
        val notARelay = PostAnswer.Failed(RelayStatus.NotARelay)
        val request = request(address, path, readKey) ?: return notARelay
        val built = runCatching {
            request.header("X-Write-Code", writeCode.bytes.decodeToString()).post(OneShot(json)).build()
        }.getOrNull() ?: return notARelay
        return exchange<PostAnswer>(built, { PostAnswer.Failed(it) }) { response ->
            when (response.code) {
                401 -> PostAnswer.Failed(RelayStatus.KeyRejected)
                429 -> PostAnswer.Failed(locked(response))
                else -> PostAnswer.Http(response.code, text(response))
            }
        }
    }

    private fun request(address: String, path: String, readKey: Secret): Request.Builder? = runCatching {
        val url = address.toHttpUrl()
        require(url.isHttps)
        Request.Builder()
            .url(url.newBuilder().addPathSegment(path).build())
            .header("Authorization", "Bearer " + readKey.bytes.decodeToString())
    }.getOrNull()

    /**
     * The time limit is also enforced here, because a hanging name lookup cannot be interrupted.
     * Errors end as a status; their messages are dropped, as they can hold the host name.
     */
    private suspend fun <T : Any> exchange(
        request: Request,
        failed: (RelayStatus) -> T,
        answered: (Response) -> T,
    ): T = withTimeoutOrNull(timeoutMillis) {
        suspendCancellableCoroutine { continuation ->
            val call = client.newCall(request)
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
                        continuation.resume(result)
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

    /** Sent once: without this, OkHttp may send a body again. */
    private class OneShot(json: String) : RequestBody() {
        private val bytes = json.encodeToByteArray()

        override fun contentType() = "application/json".toMediaType()

        override fun contentLength() = bytes.size.toLong()

        override fun isOneShot() = true

        override fun writeTo(sink: BufferedSink) {
            sink.write(bytes)
        }
    }

    private companion object {
        const val BODY_LIMIT = 65_536
        const val PARALLEL = 256
        const val UNKNOWN_LOCK_MINUTES = 10
    }
}

/** [amount] in units of which [perMinute] make a minute, rounded up to 1..1440 minutes. */
internal fun minutesFor(amount: Long, perMinute: Long): Int =
    (amount / perMinute + if (amount % perMinute == 0L) 0 else 1).coerceIn(1L, 1440L).toInt()
