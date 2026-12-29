package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val ASKS = "A session asks you something"

/** Switch, what is missing, the service, the ongoing text and the lock screen (#116, plan 2.3 and 2.4). */
class NotifyModelTest {
    private val rejected = ReadAnswer.Failed(RelayStatus.KeyRejected)
    private val offline = ReadAnswer.Failed(RelayStatus.Offline)

    private fun SyncRig.withPc(): PcId {
        val id = add("a", ONE, "Desk")
        start()
        settle()
        return id
    }

    private fun SyncRig.running() {
        add("a", ONE, "Desk")
        one.put(openAsk("q", "Alpha", "private question"))
        background()
        until("the notification") { platform.posted.isNotEmpty() }
        pass(1_000)
    }

    private val Notice.words get() = "${title.value} ${text?.value.orEmpty()}"

    private fun SyncRig.line() = notify.ongoing.value.value

    // ---- the switch and the service ----

    @Test
    fun `116 AC7 notifications are off until the owner turns them on`() = syncTest {
        withPc()
        assertFalse(notify.state.value.on)
        assertFalse(notify.state.value.textOnLockScreen)
        assertFalse(notify.wanted.value)
        notify.look()
        notify.startIfWanted()
        pass(MINUTE)
        assertEquals(0, platform.starts)
        assertEquals("nothing is sent for it", 0, one.requests.size)
    }

    @Test
    fun `116 AC7 turning them on starts the service`() = syncTest {
        withPc()
        notify.turnOn()
        pass(1_000)
        assertTrue(notify.wanted.value)
        assertTrue(platform.starts > 0)
    }

    @Test
    fun `116 AC7 switching off ends the wish for the service, and its end stops every request`() = syncTest {
        running()
        notify.turnOff()
        pass(1_000)
        assertFalse(notify.wanted.value)
        notify.serviceEnded()
        settle()
        val requests = one.requests.size
        val starts = platform.starts
        notify.look()
        notify.startIfWanted()
        pass(10 * MINUTE)
        assertEquals(requests, one.requests.size)
        assertEquals(starts, platform.starts)
        start()
        notify.startIfWanted()
        assertEquals("not at boot either", starts, platform.starts)
    }

    @Test
    fun `116 AC7 removing the last PC ends the wish for the service, also for the next boot`() = syncTest {
        running()
        val id = PcId("a")
        store.remove(id)
        sync.forget(id)
        sync.wake()
        pass(2_000)
        assertFalse(notify.wanted.value)
        val starts = platform.starts
        start()
        notify.startIfWanted()
        assertEquals(starts, platform.starts)
    }

    /**
     * What NotifyService's two collectors see, in the order they see it: they run at once, as on
     * Dispatchers.Main.immediate, and the one for the ongoing text is started first.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun SyncRig.serviceCollectors(test: TestScope): List<String> {
        val seen = mutableListOf<String>()
        val now = UnconfinedTestDispatcher(test.testScheduler)
        test.backgroundScope.launch(now, CoroutineStart.UNDISPATCHED) {
            notify.ongoing.collect { seen.add("post ${it.value}") }
        }
        test.backgroundScope.launch(now, CoroutineStart.UNDISPATCHED) {
            notify.wanted.collect { seen.add(if (it) "run" else "stop") }
        }
        return seen
    }

    private fun assertNothingPostedAfterStop(seen: List<String>) {
        assertTrue("never told to stop: $seen", "stop" in seen)
        assertEquals("posted after the service was told to stop: $seen", listOf("stop"), seen.drop(seen.indexOf("stop")))
    }

    @Test
    fun `116 AC7 after the last PC is removed the ongoing notification is not posted again`() = runTest {
        SyncRig(this).use { rig ->
            with(rig) {
                running()
                val seen = serviceCollectors(this@runTest)
                val id = PcId("a")
                store.remove(id)
                sync.forget(id)
                sync.wake()
                pass(2_000)
                sync.networkChanged()
                pass(MINUTE)
                assertNothingPostedAfterStop(seen)
            }
        }
    }

    @Test
    fun `116 AC7 after switching off the ongoing notification is not posted again`() = runTest {
        SyncRig(this).use { rig ->
            with(rig) {
                running()
                assertEquals("Desk: connected", line())
                val seen = serviceCollectors(this@runTest)
                notify.turnOff()
                settle()
                // The service has not ended yet, and the PC goes off.
                one.fail = { offline }
                sync.networkChanged()
                until("offline", 10_000) { sync.state.value.pcs.single().status == RelayStatus.Offline }
                pass(1_000)
                assertNothingPostedAfterStop(seen)

                val before = seen.size
                notify.turnOn()
                pass(1_000)
                assertEquals("Desk: offline", line())
                assertTrue("${seen.drop(before)}", "run" in seen.drop(before))
                assertEquals("post Desk: offline", seen.last { it.startsWith("post ") })
            }
        }
    }

    @Test
    fun `116 AC8 at boot the service is started at once, before anything else runs`() = syncTest {
        withPc()
        notify.turnOn()
        settle()
        start()
        val before = platform.starts
        notify.startIfWanted()
        assertEquals(before + 1, platform.starts)
    }

    @Test
    fun `116 AC9 without the permission the service is not wanted and not started`() = syncTest {
        withPc()
        platform.mayNotify = false
        notify.turnOn()
        notify.permissionAnswered()
        pass(1_000)
        assertFalse(notify.wanted.value)
        notify.startIfWanted()
        assertEquals(0, platform.starts)
    }

    @Test
    fun `116 AC9 a start that Android refuses crashes nothing and is tried at the next opening`() = syncTest {
        withPc()
        platform.startable = false
        notify.turnOn()
        pass(1_000)
        val starts = platform.starts
        platform.startable = true
        notify.look()
        pass(1_000)
        assertTrue(platform.starts > starts)
    }

    // ---- what is missing ----

    @Test
    fun `116 AC9 with everything allowed nothing is missing and nothing is asked`() = syncTest {
        withPc()
        notify.turnOn()
        pass(1_000)
        assertNull(notify.state.value.step)
        assertEquals(emptyList<Missing>(), notify.state.value.missing)
    }

    @Test
    fun `116 AC9 the permission is asked first, then the battery exemption is explained`() = syncTest {
        withPc()
        platform.mayNotify = false
        platform.unlimited = false
        notify.turnOn()
        settle()
        assertTrue(notify.state.value.on)
        assertEquals(Step.AskPermission, notify.state.value.step)
        platform.mayNotify = true
        notify.permissionAnswered()
        settle()
        assertEquals(Step.ExplainBattery, notify.state.value.step)
        notify.notNow()
        settle()
        assertNull(notify.state.value.step)
        assertEquals(listOf(Missing.Battery), notify.state.value.missing)
        assertTrue("late, but it works", notify.wanted.value)
    }

    @Test
    fun `116 AC9 refusing both is said below the switch`() = syncTest {
        withPc()
        platform.mayNotify = false
        platform.unlimited = false
        notify.turnOn()
        settle()
        notify.permissionAnswered()
        settle()
        notify.notNow()
        settle()
        assertNull(notify.state.value.step)
        assertEquals(setOf(Missing.Blocked, Missing.Battery), notify.state.value.missing.toSet())
    }

    @Test
    fun `116 AC9 after a change in Android's settings the next look sees it`() = syncTest {
        withPc()
        platform.mayNotify = false
        platform.unlimited = false
        notify.turnOn()
        notify.permissionAnswered()
        notify.notNow()
        settle()
        platform.mayNotify = true
        platform.unlimited = true
        notify.look()
        pass(1_000)
        assertEquals(emptyList<Missing>(), notify.state.value.missing)
        assertTrue(notify.wanted.value)
        assertTrue(platform.starts > 0)
    }

    @Test
    fun `116 AC1 a question that was open while notifications were blocked is shown once they are allowed`() = syncTest {
        add("a", ONE, "Desk")
        one.put(openAsk("q"))
        platform.mayNotify = false
        shown()
        notify.turnOn()
        until("the row") { rows().isNotEmpty() }
        pass(2_000)
        platform.mayNotify = true
        notify.permissionAnswered()
        notify.look()
        pass(2_000)
        assertTrue("q:a:q" in platform.shown)
    }

    // ---- the ongoing notification and the wake lock ----

    @Test
    fun `116 AC4 the ongoing notification names the state of each PC`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate }
        two.fail = { offline }
        background()
        pass(1_000)
        assertEquals("Desk: checking... · Laptop: offline", line())
        one.hold = { null }
        gate.complete(Unit)
        until("connected", 5_000) { line() == "Desk: connected · Laptop: offline" }
        two.fail = { ReadAnswer.Failed(RelayStatus.Locked(10)) }
        sync.networkChanged()
        until("locked", 10_000) { line() == "Desk: connected · Laptop: locked" }
    }

    @Test
    fun `116 AC4 certificate error, not a channel relay and key rejected are named`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.fail = { ReadAnswer.Failed(RelayStatus.CertificateError) }
        two.fail = { ReadAnswer.Failed(RelayStatus.NotARelay) }
        background()
        pass(1_000)
        assertEquals("Desk: certificate error · Laptop: not a channel relay", line())
        one.fail = { rejected }
        sync.networkChanged()
        until("key rejected", 10_000) { line().startsWith("Desk: key rejected · ") }
    }

    @Test
    fun `116 the phone is kept awake only while the service runs and a PC can be asked`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.fail = { rejected }
        start()
        notify.turnOn()
        settle()
        assertFalse("no service yet", notify.awake.value)
        notify.serviceStarted()
        pass(1_000)
        assertTrue(notify.awake.value)
        two.fail = { rejected }
        sync.networkChanged()
        until("every PC rejected the key", 10_000) { !notify.awake.value }
        notify.serviceEnded()
        settle()
        assertFalse(notify.awake.value)
    }

    @Test
    fun `116 the phone stays awake while a PC is off`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { offline }
        background()
        pass(10 * MINUTE)
        assertTrue(notify.awake.value)
        notify.serviceEnded()
        settle()
        assertFalse(notify.awake.value)
    }

    // ---- AC6: the lock screen ----

    @Test
    fun `116 AC6 by default the text is marked as not for the lock screen`() = syncTest {
        running()
        assertEquals(LockScreen.Redacted, platform.posted.single().lockScreen)
    }

    @Test
    fun `116 AC6 while the phone is locked a new question shows no content`() = syncTest {
        add("a", ONE, "Desk")
        background()
        notify.locked(true)
        one.put(openAsk("q", "Alpha", "private question"))
        until("the notification", 5_000) { platform.posted.isNotEmpty() }
        val notice = platform.posted.single()
        assertTrue(ASKS == notice.title.value || ASKS == notice.text?.value)
        for (private in listOf("private question", "Alpha", "Desk")) assertFalse(private, private in notice.words)
        assertTrue(notice.lockScreen != LockScreen.Full)
        assertTrue(notice.sound)
        assertEquals("q", notice.message)
    }

    @Test
    fun `116 AC6 locking and unlocking post the shown notification again without sound`() = syncTest {
        running()
        notify.locked(true)
        settle()
        val locked = platform.shown.getValue("q:a:q")
        assertFalse("private question" in locked.words)
        assertFalse(locked.sound)
        notify.locked(false)
        settle()
        val unlocked = platform.shown.getValue("q:a:q")
        assertEquals("private question", unlocked.text?.value)
        assertFalse(unlocked.sound)
    }

    @Test
    fun `116 AC6 with the setting on the text is shown also while locked`() = syncTest {
        running()
        notify.setTextOnLockScreen(true)
        settle()
        assertEquals(LockScreen.Full, platform.shown.getValue("q:a:q").lockScreen)
        notify.locked(true)
        settle()
        val notice = platform.shown.getValue("q:a:q")
        assertEquals("private question", notice.text?.value)
        assertEquals(LockScreen.Full, notice.lockScreen)
        notify.setTextOnLockScreen(false)
        settle()
        assertFalse("private question" in platform.shown.getValue("q:a:q").words)
        assertTrue(platform.posted.drop(1).none { it.sound })
    }

    @Test
    fun `116 AC6 a notification that was swiped away does not come back`() = syncTest {
        running()
        platform.shown.clear()
        notify.locked(true)
        notify.locked(false)
        notify.setTextOnLockScreen(true)
        pass(2_000)
        assertEquals(1, platform.posted.size)
    }

    @Test
    fun `116 AC6 a shown question whose message left the cache becomes neutral when the phone locks`() = syncTest {
        running()
        val id = PcId("a")
        val before = platform.shown.getValue("q:a:q")
        assertEquals("private question", before.text?.value)

        // A new address, as saved on the screen "PCs": the cache goes, and the PC does not answer there yet.
        two.fail = { offline }
        store.save(stored(id).copy(address = TWO))
        sync.forget(id)
        sync.checkFirst(id)
        sync.wake()
        pass(5_000)
        assertNull("nothing is cached", cached(id))
        assertTrue("still shown", "q:a:q" in platform.shown)
        val posts = platform.posted.size

        notify.locked(true)
        pass(1_000)
        val locked = platform.shown.getValue("q:a:q")
        assertTrue(locked.words, ASKS == locked.title.value || ASKS == locked.text?.value)
        for (private in listOf("private question", "Alpha", "Desk")) {
            assertFalse(locked.words, private in locked.words)
        }
        assertTrue(locked.lockScreen != LockScreen.Full)
        assertEquals("a tap still finds it", "a" to "q", locked.pc to locked.message)

        notify.locked(false)
        pass(1_000)
        // The app has no text of it now: it stays neutral, or is as it was before.
        val unlocked = platform.shown.getValue("q:a:q")
        assertTrue(unlocked.words, unlocked.words.trim() == ASKS || unlocked.words == before.words)
        assertTrue(platform.posted.drop(posts).none { it.sound })
    }

    // ---- AC6: the summary on the lock screen ----

    private fun sixAsks() = (1..6).map { openAsk("q$it", minute = it) }.toTypedArray()

    private fun SyncRig.summary() = platform.shown.getValue("sum")

    private fun SyncRig.runningSummary() {
        add("a", ONE, "Desk")
        one.put(*sixAsks())
        background()
        until("the summary", 5_000) { "sum" in platform.shown }
        pass(1_000)
    }

    private fun assertNeutral(notice: Notice) {
        assertTrue(notice.words, ASKS == notice.title.value || ASKS == notice.text?.value)
        assertFalse(notice.words, "waiting" in notice.words)
        assertFalse(notice.words, notice.words.any { it.isDigit() })
        assertTrue(notice.lockScreen != LockScreen.Full)
    }

    private fun assertCounts(count: Int, notice: Notice) =
        assertTrue(notice.words, "$count questions waiting" in listOf(notice.title.value, notice.text?.value))

    @Test
    fun `116 AC6 locking takes the count from the shown summary and unlocking brings it back without sound`() = syncTest {
        runningSummary()
        assertCounts(6, summary())
        val before = platform.posted.size

        notify.locked(true)
        settle()
        assertNeutral(summary())

        notify.locked(false)
        settle()
        assertCounts(6, summary())
        assertTrue(platform.posted.drop(before).none { it.sound })
    }

    @Test
    fun `116 AC6 a summary first shown while the phone is locked shows no count`() = syncTest {
        add("a", ONE, "Desk")
        background()
        notify.locked(true)
        one.put(*sixAsks())
        until("the summary", 5_000) { "sum" in platform.shown }
        assertNeutral(summary())
        assertTrue(summary().sound)

        // It stays neutral when the count changes.
        val before = platform.posted.size
        one.delete("q1")
        until("the new count", 5_000) { platform.posted.size > before }
        assertNeutral(summary())
        assertFalse(summary().sound)

        notify.locked(false)
        settle()
        assertCounts(5, summary())
    }

    @Test
    fun `116 AC6 with the setting on the summary keeps its count while locked`() = syncTest {
        runningSummary()
        notify.setTextOnLockScreen(true)
        settle()
        notify.locked(true)
        settle()
        assertCounts(6, summary())
        assertEquals(LockScreen.Full, summary().lockScreen)

        // Switched off while locked: the count goes.
        notify.setTextOnLockScreen(false)
        settle()
        assertNeutral(summary())
        assertTrue(platform.posted.drop(1).none { it.sound })
    }
}
