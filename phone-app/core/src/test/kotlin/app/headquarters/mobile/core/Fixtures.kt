package app.headquarters.mobile.core

import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsExchange
import com.sun.net.httpserver.HttpsServer
import java.io.Closeable
import java.io.File
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertTrue

const val READ_KEY = "read-key-Qm7xZp2LwT9vKd4R"
const val WRITE_CODE = "write-code-Hn5cBf8JsY3gVa6E"

/** Runs a test body in real time, with an overall limit so that a hang fails instead of blocking. */
fun test(block: suspend CoroutineScope.() -> Unit): Unit = runBlocking { withTimeout(60_000) { block() } }

/** Waits (at most 5 seconds) until [condition] holds. */
suspend fun until(what: String, condition: () -> Boolean) {
    val done = withTimeoutOrNull(5_000) {
        while (!condition()) delay(10)
        true
    }
    assertTrue("timed out waiting for $what", done == true)
}

/** Certificates made once per test run with the JDK's keytool. None is committed. */
object TestCerts {
    private const val PASSWORD = "changeit"
    private val folder: File = Files.createTempDirectory("hq-certs").toFile().also { dir ->
        Runtime.getRuntime().addShutdownHook(Thread { dir.deleteRecursively() })
    }

    private fun keytool(vararg args: String) {
        val exe = File(File(System.getProperty("java.home"), "bin"), "keytool").path
        val process = ProcessBuilder(listOf(exe) + args).directory(folder).redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        check(process.waitFor(60, TimeUnit.SECONDS) && process.exitValue() == 0) { "keytool failed: $output" }
    }

    private fun store(name: String) =
        arrayOf("-keystore", "$name.p12", "-storetype", "PKCS12", "-storepass", PASSWORD)

    private fun keyPair(name: String, alias: String, vararg extra: String) = keytool(
        "-genkeypair", "-alias", alias, "-keyalg", "EC", "-groupname", "secp256r1",
        "-dname", "CN=$name", *extra, *store(name),
    )

    private fun load(name: String): KeyStore =
        KeyStore.getInstance("PKCS12").apply {
            File(folder, "$name.p12").inputStream().use { load(it, PASSWORD.toCharArray()) }
        }

    private val authority: Unit by lazy {
        keyPair("ca", "ca", "-ext", "bc:critical=ca:true", "-validity", "3650")
        keytool("-exportcert", "-alias", "ca", "-rfc", "-file", "ca.crt", *store("ca"))
    }

    private fun signed(name: String, san: String, vararg dates: String): KeyStore {
        authority
        keyPair(name, "leaf")
        keytool("-certreq", "-alias", "leaf", "-file", "$name.csr", *store(name))
        keytool(
            "-gencert", "-alias", "ca", "-rfc", "-infile", "$name.csr", "-outfile", "$name.crt",
            "-ext", "SAN=$san", *dates, *store("ca"),
        )
        keytool("-importcert", "-noprompt", "-alias", "ca", "-file", "ca.crt", *store(name))
        keytool("-importcert", "-noprompt", "-alias", "leaf", "-file", "$name.crt", *store(name))
        return load(name)
    }

    val valid: KeyStore by lazy { signed("valid", "ip:127.0.0.1", "-validity", "365") }
    val expired: KeyStore by lazy { signed("expired", "ip:127.0.0.1", "-startdate", "-400d", "-validity", "30") }
    val wrongName: KeyStore by lazy { signed("wrongname", "dns:other.invalid", "-validity", "365") }
    val selfSigned: KeyStore by lazy {
        keyPair("selfsigned", "leaf", "-ext", "SAN=ip:127.0.0.1", "-validity", "365")
        load("selfsigned")
    }

    /** Trusts the test authority only. */
    val trust: X509TrustManager by lazy {
        authority
        val anchors = KeyStore.getInstance("PKCS12").apply {
            load(null, null)
            setCertificateEntry("ca", load("ca").getCertificate("ca"))
        }
        TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            .apply { init(anchors) }
            .trustManagers.filterIsInstance<X509TrustManager>().first()
    }

    fun serverContext(keys: KeyStore): SSLContext {
        val managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        managers.init(keys, PASSWORD.toCharArray())
        return SSLContext.getInstance("TLS").apply { init(managers.keyManagers, null, null) }
    }
}

/** One request as the fake relay saw it. Header names are lower case. */
class Received(
    val method: String,
    val path: String,
    val query: String?,
    val headers: Map<String, String>,
    val body: String,
)

/**
 * @param drop close the connection without an answer
 * @param bytes a binary body instead of [body]
 * @param declared the announced Content-Length when it is not the length of the body
 * @param chunked send without a Content-Length
 * @param stream writes the body itself, for a download that stops in the middle
 */
class Reply(
    val status: Int,
    val body: String = "",
    val headers: Map<String, String> = emptyMap(),
    val drop: Boolean = false,
    val bytes: ByteArray? = null,
    val declared: Long? = null,
    val chunked: Boolean = false,
    val stream: ((OutputStream) -> Unit)? = null,
)

fun connectedReply() = Reply(200, """{"cursor":"v1.0.","messages":[]}""")

/** What the real relay answers to a delete of an id that it does not have. */
fun acceptedReply() = Reply(404, """{"error":"not found"}""")

/** An HTTPS server on the loopback address that stands in for the channel relay. */
class FakeRelay(keys: KeyStore = TestCerts.valid, @Volatile var handler: (Received) -> Reply) : Closeable {
    val requests = CopyOnWriteArrayList<Received>()
    private val threads = Executors.newCachedThreadPool { r -> Thread(r).apply { isDaemon = true } }
    private val server = HttpsServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 200)
    val address: String

    init {
        server.httpsConfigurator = HttpsConfigurator(TestCerts.serverContext(keys))
        server.executor = threads
        server.createContext("/") { exchange ->
            val received = Received(
                exchange.requestMethod,
                exchange.requestURI.path,
                exchange.requestURI.rawQuery,
                exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value.joinToString(",") },
                exchange.requestBody.readBytes().decodeToString(),
            )
            requests.add(received)
            val reply = handler(received)
            if (!reply.drop) {
                val bytes = reply.bytes ?: reply.body.encodeToByteArray()
                reply.headers.forEach { (name, value) -> exchange.responseHeaders.add(name, value) }
                val length = when {
                    reply.chunked -> 0L
                    reply.declared != null -> reply.declared
                    bytes.isEmpty() && reply.stream == null -> -1L
                    else -> bytes.size.toLong()
                }
                exchange.sendResponseHeaders(reply.status, length)
                val write = reply.stream
                when {
                    write != null -> runCatching { write(exchange.responseBody) }
                    bytes.isNotEmpty() -> runCatching { exchange.responseBody.write(bytes) }
                }
            }
            (exchange as HttpsExchange).close()
        }
        server.start()
        address = "https://127.0.0.1:${server.address.port}"
    }

    override fun close() {
        server.stop(0)
        threads.shutdownNow()
    }
}

/** A plain socket server for what an HTTP server cannot do: silence, garbage, reset. */
class RawServer(private val behaviour: (Socket) -> Unit = {}) : Closeable {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val sockets = CopyOnWriteArrayList<Socket>()
    val connections: Int get() = sockets.size
    val address = "https://127.0.0.1:${server.localPort}"

    init {
        Thread {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                sockets.add(socket)
                Thread { runCatching { behaviour(socket) } }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
    }

    override fun close() {
        runCatching { server.close() }
        sockets.forEach { runCatching { it.close() } }
    }
}

private fun scramble(bytes: ByteArray, with: Int) = ByteArray(bytes.size) { (bytes[it].toInt() xor with).toByte() }

/** Stand-in for the Keystore key of the read keys. Bound to the PC like the real one. */
class StubBox : SecretBox {
    @Volatile var broken = false

    override fun seal(pc: PcId, plain: ByteArray) = Sealed(iv(pc), scramble(plain, 0x5A))

    override fun open(pc: PcId, s: Sealed): Secret? =
        if (broken || !s.iv.contentEquals(iv(pc))) null else Secret(scramble(s.ct, 0x5A))

    /** 12 bytes that do not show the PC id: the IV is stored in clear (ADR 0017). */
    private fun iv(pc: PcId) = MessageDigest.getInstance("SHA-256").digest(pc.value.encodeToByteArray()).copyOf(12)
}

/** Stand-in for the fingerprint prompt and the Keystore keys of the write codes. */
class FakeVault : WriteCodeVault {
    @Volatile var availability = FingerprintAvailability.Ready

    /** Set to answer something else than success. */
    @Volatile var sealAnswer: SealResult? = null
    @Volatile var openAnswer: OpenResult? = null

    /** While set and not completed, the prompt stays open. */
    @Volatile var gate: CompletableDeferred<Unit>? = null

    val seals = CopyOnWriteArrayList<PromptText>()
    val opens = CopyOnWriteArrayList<PromptText>()
    val deleted = CopyOnWriteArrayList<PcId>()

    /** The arrays handed to the caller, to see that they are wiped. */
    val handedOut = CopyOnWriteArrayList<ByteArray>()

    fun sealed(pc: PcId, plain: String) = Sealed(pc.value.encodeToByteArray(), scramble(plain.encodeToByteArray(), 0x33))

    override fun availability() = availability

    override suspend fun seal(pc: PcId, plain: ByteArray, prompt: PromptText): SealResult {
        seals.add(prompt)
        gate?.await()
        return sealAnswer ?: SealResult.Ok(sealed(pc, plain.decodeToString()))
    }

    override suspend fun open(pc: PcId, s: Sealed, prompt: PromptText): OpenResult {
        opens.add(prompt)
        gate?.await()
        openAnswer?.let { return it }
        val bytes = scramble(s.ct, 0x33)
        handedOut.add(bytes)
        return OpenResult.Ok(Secret(bytes))
    }

    override fun delete(pc: PcId) {
        deleted.add(pc)
    }
}

/** Everything of :core, wired to a temporary folder, the stand-ins and the test authority. */
class Rig(
    trust: X509TrustManager? = TestCerts.trust,
    timeoutMillis: Long = 5_000,
) : Closeable {
    val folder: File = Files.createTempDirectory("hq-core").toFile()
    val file = File(folder, "pcs.json")
    val box = StubBox()
    val vault = FakeVault()

    @Volatile var time = 1_800_000_000_000L
    private val http = RelayHttp(trust, timeoutMillis)
    val store = PcStore(file)
    val checker = newChecker()
    val writer = RelayWriter(store, box, vault, http) { time }

    /** Exceptions that escaped from work of the screen model. */
    val crashes = CopyOnWriteArrayList<Throwable>()
    private val scopes = mutableListOf<CoroutineScope>()

    val cache = MessageCache(folder, box)

    /** The file in which the messages of one PC are kept. */
    fun cacheFile(id: PcId) = File(folder, "messages/${id.value}.bin")

    /** As after a restart of the app: nothing is kept but the file. */
    fun newChecker() = StatusChecker(PcStore(file), box, http) { time }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun model(): AppModel {
        val scope = CoroutineScope(
            SupervisorJob() + Dispatchers.Default.limitedParallelism(1) +
                CoroutineExceptionHandler { _, e -> crashes.add(e) },
        )
        scopes.add(scope)
        val checker = newChecker()
        // Never shown here, so it sends nothing.
        val sync = MessageSync(store, box, checker, cache, http, scope, Dispatchers.IO) { time }
        return AppModel(store, box, vault, checker, writer, scope, sync)
    }

    /** Puts a PC into the stored list. */
    fun add(
        id: String,
        address: String,
        name: String = "PC $id",
        readKey: String = READ_KEY,
        writeCode: String? = WRITE_CODE,
    ): PcId {
        val pc = PcId(id)
        store.save(
            Pc(pc, name, address, box.seal(pc, readKey.encodeToByteArray()), writeCode?.let { vault.sealed(pc, it) }),
        )
        return pc
    }

    fun stored(id: PcId): Pc = PcStore(file).load().pcs.single { it.id == id }

    override fun close() {
        scopes.forEach { it.cancel() }
        folder.deleteRecursively()
    }
}

suspend fun AppModel.await(what: String, condition: (AppState) -> Boolean): AppState =
    withTimeoutOrNull(5_000) { state.first(condition) }
        ?: throw AssertionError("timed out waiting for $what; state is ${state.value}")

suspend fun AppModel.awaitStatus(name: String, status: String) =
    await("$name to be $status") { s -> s.pcs.any { it.name == name && it.status == status } }

/** Fills the open editor and saves. */
fun AppModel.fill(name: String, address: String, readKey: String = READ_KEY, writeCode: String = "") {
    input(Field.Name, name)
    input(Field.Address, address)
    input(Field.ReadKey, readKey)
    input(Field.WriteCode, writeCode)
    save()
}
