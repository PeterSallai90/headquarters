package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val DAY = 24 * 60 * MINUTE

/** The one sync that the screens and the notification service share (#116, plan 2.1). */
class BackgroundSyncTest {
    private val offline = ReadAnswer.Failed(RelayStatus.Offline)
    private val rejected = ReadAnswer.Failed(RelayStatus.KeyRejected)

    private fun SyncRig.pc() = sync.state.value.pcs.single()

    private fun SyncRig.connected(): PcId {
        val id = add("a", ONE, "Desk")
        one.put(message("x", "Alpha"))
        start()
        sync.startBackground()
        until("connected") { sync.state.value.pcs.singleOrNull()?.status == RelayStatus.Connected }
        pass(1_000)
        return id
    }

    private fun SyncRig.failing(answer: ReadAnswer<Nothing>): MutableList<Long> {
        val times = mutableListOf<Long>()
        one.fail = { times.add(now()); answer }
        return times
    }

    private fun gaps(times: List<Long>) = times.zipWithNext { a, b -> (b - a + 500) / 1000 }

    // ---- the service alone ----

    @Test
    fun `116 AC1 the service reads the messages without a screen and never asks who listens`() = syncTest {
        connected()
        one.put(openAsk("q"))
        until("the question", 5_000) { sync.find(PcId("a"), "q") != null }
        pass(5 * MINUTE)
        assertEquals("presence is asked only while visible", 0, one.count("presence"))
        assertEquals("the service reads no session list", 0, one.count("starter"))
        assertTrue("the service writes nothing", one.writes.isEmpty())
        assertFalse("the service does not make the app visible", sync.isVisible)
    }

    @Test
    fun `116 AC7 stopping the service ends every request, and nothing wakes a stopped sync`() = syncTest {
        connected()
        sync.stopBackground()
        settle()
        val before = one.requests.size
        assertEquals("no request is left open", 0, one.inFlight)
        sync.wake()
        sync.refresh()
        sync.networkChanged()
        sync.checkFirst(PcId("a"))
        sync.reload(PcId("a"))
        pass(DAY)
        assertEquals(before, one.requests.size)
    }

    @Test
    fun `116 AC1 stopping the service while the app is visible changes nothing`() = syncTest {
        connected()
        sync.show()
        pass(2_000)
        sync.stopBackground()
        val before = one.count("events")
        pass(2 * MINUTE)
        assertTrue("still polling", one.count("events") > before + 2)
    }

    // ---- screen and service together ----

    @Test
    fun `116 AC5 screen and service share one loop, so a PC never has two requests at once`() = syncTest {
        connected()
        repeat(5) {
            sync.show()
            sync.startBackground()
            sync.networkChanged()
            settle()
            sync.hide()
            sync.show()
            sync.wake()
            pass(3_000)
            sync.hide()
            pass(3_000)
        }
        assertEquals(1, one.maxInFlight)
        sync.show()
        pass(2_000)
        val before = one.count("events")
        pass(5 * MINUTE)
        val polls = one.count("events") - before
        assertTrue("one poll at a time, about one in 25 s: $polls", polls in 8..14)
        assertEquals(1, one.maxInFlight)
    }

    @Test
    fun `116 leaving the app keeps the loops for the service and forgets who listens`() = syncTest {
        connected()
        one.listeners = listOf("Alpha")
        sync.show()
        until("who listens", 30_000) { pc().presence != null }
        sync.hide()
        assertNull(pc().presence)
        val presence = one.count("presence")
        val events = one.count("events")
        pass(2 * MINUTE)
        assertEquals(presence, one.count("presence"))
        assertTrue(one.count("events") > events + 2)
        assertNull(pc().presence)
    }

    @Test
    fun `116 an answer about who listens that arrives after leaving the app is dropped`() = syncTest {
        connected()
        one.listeners = listOf("Alpha")
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate.takeIf { _ -> it.path == "presence" } }
        sync.show()
        until("the question who listens", 30_000) { one.count("presence") == 1 }
        sync.hide()
        one.hold = { null }
        gate.complete(Unit)
        pass(2_000)
        assertNull(pc().presence)
    }

    @Test
    fun `116 opening the app ends a poll on a dead connection`() = syncTest {
        connected()
        one.hold = { CompletableDeferred<Unit>().takeIf { _ -> it.path == "events" } }
        pass(2_000)
        val before = one.count("info")
        one.hold = { null }
        sync.show()
        until("a new start", 1_000) { one.count("info") == before + 1 }
        assertEquals(1, one.maxInFlight)
    }

    @Test
    fun `116 AC4 a change of the network ends a poll on a dead connection`() = syncTest {
        connected()
        one.hold = { CompletableDeferred<Unit>().takeIf { _ -> it.path == "events" } }
        pass(2_000)
        val before = one.count("info")
        one.hold = { null }
        sync.networkChanged()
        until("a new start", 1_000) { one.count("info") == before + 1 }
        one.put(openAsk("q"))
        until("the question", 5_000) { sync.find(PcId("a"), "q") != null }
        assertEquals(1, one.maxInFlight)
    }

    // ---- AC4: back-off ----

    @Test
    fun `116 AC4 in the background the app retries after 5 s, doubling up to 5 minutes`() = syncTest {
        add("a", ONE, "Desk")
        val times = failing(offline)
        start()
        sync.startBackground()
        pass(25 * MINUTE)
        assertEquals(listOf(5L, 10L, 20L, 40L, 80L, 160L, 300L, 300L), gaps(times).take(8))
    }

    @Test
    fun `116 AC4 with the service running the wait is still at most 60 s while the app is visible`() = syncTest {
        add("a", ONE, "Desk")
        val times = failing(offline)
        start()
        sync.startBackground()
        sync.show()
        pass(6 * MINUTE)
        assertEquals(listOf(5L, 10L, 20L, 40L, 60L, 60L), gaps(times).take(6))
    }

    @Test
    fun `116 AC4 after a success the wait is 5 s again`() = syncTest {
        add("a", ONE, "Desk")
        val times = failing(offline)
        start()
        sync.startBackground()
        pass(11 * MINUTE)
        one.fail = { null }
        until("connected", 6 * MINUTE) { pc().status == RelayStatus.Connected }
        pass(1_000)
        times.clear()
        one.fail = { times.add(now()); offline }
        pass(2 * MINUTE)
        assertEquals(listOf(5L, 10L, 20L), gaps(times).take(3))
    }

    @Test
    fun `116 AC4 a change of the network starts again at once and at 5 s`() = syncTest {
        connected()
        val times = failing(offline)
        pass(11 * MINUTE)
        times.clear()
        sync.networkChanged()
        pass(1_000)
        assertEquals("asked at once", 1, times.size)
        pass(20_000)
        assertEquals(listOf(5L, 10L), gaps(times).take(2))
    }

    @Test
    fun `116 AC4 a PC that was never reached is asked soon after a change of the network`() = syncTest {
        add("a", ONE, "Desk")
        val times = failing(offline)
        start()
        sync.startBackground()
        pass(11 * MINUTE)
        times.clear()
        sync.networkChanged()
        pass(5_000)
        assertTrue("not asked within 5 s of the change", times.isNotEmpty())
    }

    @Test
    fun `116 AC4 a PC that is off does not delay another one`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.hold = { CompletableDeferred() }
        start()
        sync.startBackground()
        pass(2_000)
        two.put(openAsk("q"))
        until("the other PC", 5_000) { sync.find(PcId("b"), "q") != null }
    }

    @Test
    fun `116 AC1 a PC added while only the service runs is polled too`() = syncTest {
        connected()
        add("b", TWO, "Laptop")
        sync.wake()
        until("the second PC") { two.count("events") > 0 }
    }

    @Test
    fun `116 AC5 a new read key is tried by one request while only the service runs`() = syncTest {
        val id = connected()
        one.requests.clear()
        one.fail = { rejected }
        sync.checkFirst(id)
        pass(5 * MINUTE)
        assertEquals(1, one.requests.size)
    }

    // ---- AC5: never a lockout ----

    @Test
    fun `116 AC5 after a rejected key nothing is sent for any change of network or screen`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { rejected }
        start()
        sync.startBackground()
        pass(1_000)
        assertEquals(1, one.requests.size)
        repeat(10) {
            sync.networkChanged()
            sync.show()
            sync.wake()
            pass(1_000)
            sync.hide()
            sync.stopBackground()
            sync.startBackground()
            pass(1_000)
        }
        pass(DAY)
        assertEquals(1, one.requests.size)
    }

    @Test
    fun `116 AC5 a restarted service sends nothing to a PC that rejected the key`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { rejected }
        start()
        sync.startBackground()
        pass(1_000)
        start()
        sync.startBackground()
        sync.networkChanged()
        pass(DAY)
        assertEquals(1, one.requests.size)
        assertEquals(RelayStatus.KeyRejected, pc().status)
    }

    @Test
    fun `116 AC5 ten network changes during one unanswered first request send one request`() = syncTest {
        add("a", ONE, "Desk")
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate }
        one.fail = { rejected }
        start()
        sync.startBackground()
        settle()
        repeat(10) {
            sync.networkChanged()
            pass(1_000)
            sync.show()
            sync.hide()
            settle()
        }
        assertEquals(1, one.requests.size)
        gate.complete(Unit)
        pass(10 * MINUTE)
        assertEquals(1, one.requests.size)
    }

    @Test
    fun `116 AC5 a key that became wrong is counted once, however often the network changes`() = syncTest {
        connected()
        val gate = CompletableDeferred<Unit>()
        one.requests.clear()
        one.hold = { gate }
        one.fail = { rejected }
        repeat(10) {
            sync.networkChanged()
            pass(500)
        }
        gate.complete(Unit)
        pass(10 * MINUTE)
        // The poll that the first change ended, and the one request that carried the wrong key.
        assertEquals(1, one.requests.count { it.path == "info" })
        assertTrue(one.requests.size <= 2)
    }

    @Test
    fun `116 AC5 after a lock nothing is sent before it ends`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.Locked(10)) }
        start()
        sync.startBackground()
        pass(1_000)
        assertEquals(1, one.requests.size)
        one.fail = { null }
        repeat(9) {
            sync.networkChanged()
            sync.show()
            sync.wake()
            pass(30_000)
            sync.hide()
            sync.stopBackground()
            sync.startBackground()
            pass(30_000)
        }
        assertEquals("nothing while locked", 1, one.requests.size)
        pass(2 * MINUTE)
        assertTrue("goes on after the lock", one.requests.size > 1)
    }

    // ---- complete ----

    @Test
    fun `116 AC2 a PC counts as complete only when connected and completely loaded`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x"))
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate.takeIf { _ -> it.path == "messages" && it.open } }
        start()
        sync.startBackground()
        pass(1_000)
        assertFalse("still loading", pc().complete)
        one.hold = { null }
        gate.complete(Unit)
        until("complete", 2_000) { pc().complete }
        one.fail = { offline }
        sync.networkChanged()
        pass(1_000)
        assertNotNull(pc().status)
        assertFalse("offline", pc().complete)
    }
}
