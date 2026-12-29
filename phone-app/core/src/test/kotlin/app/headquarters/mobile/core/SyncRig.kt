package app.headquarters.mobile.core

import java.io.Closeable
import java.io.File
import java.nio.file.Files
import java.time.ZoneOffset
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.junit.Assert.assertTrue

const val ONE = "https://machine.tailnet.ts.net"
const val TWO = "https://pc.tailnet.ts.net"
const val START = 1_800_000_000_000L

/**
 * Sync, screen models and writer against fake relays, all on the test's virtual time. Nothing here opens a
 * socket, so a run does not depend on the clock of the PC.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class SyncRig(private val test: TestScope) : Closeable {
    val folder: File = Files.createTempDirectory("hq-sync").toFile()
    val box = StubBox()
    val store = PcStore(File(folder, "pcs.json"))
    val one = ChannelFake("11111111-1111-1111-1111-111111111111")
    val two = ChannelFake("22222222-2222-2222-2222-222222222222")
    val net = FakeNet(mapOf(ONE to one, TWO to two))
    val cache = MessageCache(folder, box)
    private val scopes = mutableListOf<CoroutineScope>()

    lateinit var sync: MessageSync
        private set
    lateinit var model: MessagesModel
        private set
    lateinit var writes: WriteModel
        private set
    lateinit var checker: StatusChecker
        private set
    lateinit var sessions: SessionsModel
        private set

    /** What Android would do for the notifications (#116). It outlives a restart of the app, as Android does. */
    val platform = FakePlatform()

    lateinit var notify: NotifyModel
        private set

    /** The scope of the current models. */
    val scope: CoroutineScope get() = scopes.last()

    /** The fingerprint prompt; its [FakeVault.gate] holds the window open. */
    val vault = FakeVault()

    fun cacheFile(id: PcId) = File(folder, "messages/${id.value}.bin")

    fun now() = START + test.testScheduler.currentTime

    fun add(id: String, address: String, name: String, writeCode: String? = null): PcId {
        val pc = PcId(id)
        val sealed = writeCode?.let { vault.sealed(pc, it) }
        store.save(Pc(pc, name, address, box.seal(pc, READ_KEY.encodeToByteArray()), sealed))
        return pc
    }

    fun stored(id: PcId): Pc = store.load().pcs.single { it.id == id }

    /** A new sync and model, as after a start of the app. The one before is ended. */
    fun start(): MessagesModel {
        scopes.forEach { it.cancel() }
        test.testScheduler.runCurrent()
        val dispatcher = StandardTestDispatcher(test.testScheduler)
        val scope = CoroutineScope(dispatcher + SupervisorJob(test.backgroundScope.coroutineContext.job))
        scopes.add(scope)
        checker = StatusChecker(store, box, net, dispatcher) { now() }
        sync = MessageSync(store, box, checker, cache, net, scope, dispatcher) { now() }
        model = MessagesModel(sync, scope, dispatcher, ZoneOffset.UTC)
        val writer = RelayWriter(store, box, vault, net, dispatcher) { now() }
        writes = WriteModel(sync, model, writer, checker, scope) { now() }
        sessions = SessionsModel(sync, model, writes, writer, checker, store, box, net, scope, dispatcher) { now() }
        notify = NotifyModel(sync, model, store, NotifyStore(folder), platform, scope, dispatcher)
        return model
    }

    /** [start] and make the app visible. */
    fun shown(): MessagesModel = start().also { it.show() }

    /** Runs everything that is due now. Virtual time does not move. */
    fun settle() = test.testScheduler.runCurrent()

    /** Moves virtual time on. */
    fun pass(millis: Long) {
        settle()
        test.testScheduler.advanceTimeBy(millis)
        settle()
    }

    /** Waits, in virtual time, at most [millis] until [condition] holds. */
    fun until(what: String, millis: Long = 2_000, condition: () -> Boolean) {
        val end = test.testScheduler.currentTime + millis
        while (true) {
            settle()
            if (condition()) return
            if (test.testScheduler.currentTime >= end) break
            test.testScheduler.advanceTimeBy(50)
        }
        assertTrue("timed out waiting for $what; state is ${runCatching { model.state.value }}", false)
    }

    val state: MessagesState get() = model.state.value

    fun rows(): List<ThreadRow> = state.threads

    fun row(title: String, pcName: String? = null): ThreadRow =
        rows().single { it.title == title && (pcName == null || it.pcName == pcName) }

    fun open(title: String): ThreadView {
        model.openThread(row(title).key)
        until("the thread $title") { state.thread?.title == title }
        return state.thread!!
    }

    /** The ids in the cache file of one PC; null without a readable file. */
    fun cached(id: PcId): List<String>? = cache.load(id)?.messages?.map { it.id }

    override fun close() {
        scopes.forEach { it.cancel() }
        folder.deleteRecursively()
    }
}

/** Android's side of the notifications (#116): what is shown, and what was asked of it. */
internal class FakePlatform : NotifyPlatform {
    /** The app and the channel "Questions" may notify. */
    var mayNotify = true

    /** Exempt from battery optimisation and not "Restricted". */
    var unlimited = true

    /** False: Android refuses to start the service. */
    var startable = true

    var starts = 0

    val posted = mutableListOf<Notice>()
    val cancelled = mutableListOf<String>()

    /** What is on the screen of the phone, by tag. */
    val shown = LinkedHashMap<String, Notice>()

    /** Called inside [post], before it returns. */
    var onPost: (Notice) -> Unit = {}

    override fun allowed() = mayNotify

    override fun unlimitedBattery() = unlimited

    override fun start(): Boolean {
        starts++
        return startable
    }

    override fun post(notice: Notice) {
        onPost(notice)
        posted.add(notice)
        // Android drops what an app without the permission posts.
        if (mayNotify) shown[notice.tag] = notice
    }

    override fun cancel(tag: String) {
        cancelled.add(tag)
        shown.remove(tag)
    }

    override fun active(): Set<String> = shown.keys.toSet()

    fun posts(tag: String) = posted.filter { it.tag == tag }
}

/** An open question of a session. */
internal fun openAsk(id: String, session: String = "Alpha", text: String = "text of $id", minute: Int = 0) =
    message(id, session, text, minute = minute, kind = "question")

/** Notifications are switched on and the service has started, as on the phone with the app closed. */
internal fun SyncRig.background() {
    start()
    notify.turnOn()
    settle()
    notify.serviceStarted()
    settle()
}

/** A test on virtual time with a fresh [SyncRig]. */
internal fun syncTest(body: SyncRig.() -> Unit) = kotlinx.coroutines.test.runTest {
    SyncRig(this).use { it.body() }
}

fun ThreadView.ids(): List<String> = items.map { it.message }.distinct()

fun ThreadView.head(id: String) = items.filterIsInstance<ThreadItem.Head>().single { it.message == id }

fun ThreadView.text(id: String) =
    items.filterIsInstance<ThreadItem.Text>().filter { it.message == id }.joinToString("") { it.text.value }
