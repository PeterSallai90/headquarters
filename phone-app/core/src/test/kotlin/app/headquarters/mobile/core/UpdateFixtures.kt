package app.headquarters.mobile.core

import java.io.Closeable
import java.io.File
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlin.random.Random
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

const val APP_ID = "app.headquarters.mobile"

fun sha(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

/** A made-up APK: the content does not matter, the phone's view of it comes from [FakePackages]. */
fun apk(size: Int = 5_000, seed: Int = 1): ByteArray = Random(seed).nextBytes(size)

/** The body of GET /app. Each value is written as it is, so that a test can give a wrong one. */
fun appBody(
    bytes: ByteArray,
    code: Any? = 44,
    name: Any? = "0.0.44",
    id: Any? = APP_ID,
    size: Any? = bytes.size,
    sha256: Any? = sha(bytes),
): String {
    fun json(value: Any?) = if (value is String) "\"$value\"" else "$value"
    return """{"app":{"applicationId":${json(id)},"versionCode":${json(code)},"versionName":${json(name)},""" +
        """"size":${json(size)},"sha256":${json(sha256)}}}"""
}

/** An address on which nothing listens: the PC is off. */
fun offAddress(): String {
    val port = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
    return "https://127.0.0.1:$port"
}

/** One PC with a relay that offers [bytes]. */
class AppPc(
    var bytes: ByteArray = apk(),
    var code: Int = 44,
    var version: String = "0.0.44",
) : Closeable {
    /** Set to answer GET /app or GET /app/apk with something else. */
    @Volatile var app: Reply? = null
    @Volatile var download: Reply? = null

    val relay = FakeRelay { request ->
        when (request.path) {
            "/events" -> connectedReply()
            "/app" -> app ?: Reply(200, appBody(bytes, code, version))
            "/app/apk" -> download ?: Reply(200, bytes = bytes)
            else -> Reply(404, """{"error":"not found"}""")
        }
    }

    fun requests(path: String) = relay.requests.filter { it.path == path }

    override fun close() = relay.close()
}

/** A download that sends [first] bytes, then waits until [release]. */
class Stalled(private val bytes: ByteArray, private val first: Int) {
    private val latch = CountDownLatch(1)

    val reply = Reply(
        200,
        declared = bytes.size.toLong(),
        stream = { out: OutputStream ->
            out.write(bytes, 0, first)
            out.flush()
            latch.await(20, TimeUnit.SECONDS)
            out.write(bytes, first, bytes.size - first)
        },
    )

    fun release() = latch.countDown()
}

/** The Android part, made up. */
class FakePackages(@Volatile var current: AppVersion = AppVersion(APP_ID, 43, "0.0.43")) : AppPackages {
    /** What the downloaded file says about itself; null when it is not a readable APK. */
    @Volatile var fileSays: AppVersion? = AppVersion(APP_ID, 44, "0.0.44")

    @Volatile var result = InstallResult.Installed

    /** While set and not completed, Android's window stays open. */
    @Volatile var gate: CompletableDeferred<Unit>? = null

    val inspected = CopyOnWriteArrayList<ByteArray>()
    val installs = CopyOnWriteArrayList<ByteArray>()

    /** Sessions given up because the waiting was cancelled. */
    val givenUp = CopyOnWriteArrayList<Unit>()

    override fun installed() = current

    override fun inFile(file: File): AppVersion? {
        inspected.add(file.readBytes())
        return fileSays
    }

    override suspend fun install(file: File): InstallResult {
        installs.add(file.readBytes())
        try {
            gate?.await()
        } catch (e: CancellationException) {
            givenUp.add(Unit)
            throw e
        }
        return result
    }
}

/** Remembers the arrays of the opened read keys, to see that they are wiped. */
class RecordingBox(private val box: SecretBox) : SecretBox {
    val opened = CopyOnWriteArrayList<ByteArray>()

    override fun seal(pc: PcId, plain: ByteArray) = box.seal(pc, plain)

    override fun open(pc: PcId, s: Sealed): Secret? = box.open(pc, s)?.also { opened.add(it.bytes) }
}

/** An [UpdateModel] on a temporary folder, over real HTTPS unless another source is given. */
internal class UpdateRig(source: UpdateSource = RelayHttp(TestCerts.trust, 5_000)) : Closeable {
    val rig = Rig()
    val packages = FakePackages()
    val box = RecordingBox(rig.box)
    val folder = File(rig.folder, "app-update")
    private val pcs = mutableListOf<AppPc>()

    @OptIn(ExperimentalCoroutinesApi::class)
    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default.limitedParallelism(1) +
            CoroutineExceptionHandler { _, e -> rig.crashes.add(e) },
    )

    val model by lazy {
        UpdateModel(rig.store, box, rig.checker, source, packages, folder, scope, Dispatchers.IO)
    }

    val state get() = model.state.value
    val message get() = state.message
    val crashes get() = rig.crashes

    /** A connected PC that offers an app. */
    fun pc(id: String = "a", name: String = "Desk", offered: AppPc = AppPc()): AppPc {
        pcs.add(offered)
        rig.add(id, offered.relay.address, name)
        return offered
    }

    fun files(): List<File> = folder.walk().filter { it.isFile }.toList()

    suspend fun says(text: String) = until("\"$text\", not $state") { state.message == text }

    /** Asks and waits for the answer. */
    suspend fun checked(expected: String) {
        model.check()
        says(expected)
    }

    override fun close() {
        scope.cancel()
        pcs.forEach { it.close() }
        rig.close()
    }
}
