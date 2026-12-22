package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val DAY = 24 * 60 * 60 * 1000L

/** The sync loops (criteria 2, 4, 5, 9, 11, 12 and the races of the technical plan). */
class MessageSyncTest {
    private val offline = ReadAnswer.Failed(RelayStatus.Offline)

    private fun SyncRig.twoLoaded(): Pair<PcId, PcId> {
        val a = add("a", ONE, "Desk")
        val b = add("b", TWO, "Laptop")
        one.put(message("a1", "Alpha", minute = 1))
        two.put(message("b1", "Beta", minute = 2))
        shown()
        until("both threads") { rows().size == 2 }
        pass(1_000)
        return a to b
    }

    private fun SyncRig.loadedOne(vararg messages: Message): PcId {
        val pc = add("a", ONE, "Desk")
        one.put(*messages)
        shown()
        until("the messages") { rows().isNotEmpty() }
        pass(1_000)
        return pc
    }

    // ---- AC2 ----

    @Test
    fun `AC2 with one PC off the other works, and the off one shows its threads with the time`() = syncTest {
        twoLoaded()
        model.hide()
        settle()
        one.fail = { offline }
        model.show()
        until("the notice", 10_000) { state.notices.any { it.startsWith("Desk: offline, shown from ") } }
        // 1_800_000_000_000 ms is 2027-01-15 08:00 UTC.
        assertEquals("Desk: offline, shown from 2027-01-15 08:00", state.notices.single())
        assertTrue(row("Alpha").old)
        assertFalse(row("Beta").old)
        two.put(message("b2", "Gamma", minute = 3))
        until("the other PC still works", 5_000) { rows().any { it.title == "Gamma" } }
        assertNull(state.emptyText)
        assertEquals(Screen.Messages, state.screen)
    }

    @Test
    fun `AC2 after a restart offline the cached threads are still there`() = syncTest {
        twoLoaded()
        one.fail = { offline }
        two.fail = { offline }
        pass(60_000)
        shown()
        until("the threads and notices", 10_000) { rows().size == 2 && state.notices.size == 2 && rows().all { it.old } }
        assertEquals(listOf("Beta", "Alpha"), rows().map { it.title })
        assertTrue(state.notices.all { "offline, shown from 2027-01-15 0" in it })
    }

    @Test
    fun `AC2 a PC that was never read has only its status, and cached rows are not old before an answer`() = syncTest {
        add("a", ONE, "Desk")
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate }
        shown()
        until("checking") { state.notices == listOf("Desk: checking...") }
        one.hold = { null }
        one.fail = { offline }
        gate.complete(Unit)
        until("offline") { state.notices == listOf("Desk: offline") }
    }

    @Test
    fun `AC2 cached threads are shown before the first answer`() = syncTest {
        twoLoaded()
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate }
        two.hold = { gate }
        shown()
        until("the cached threads") { rows().size == 2 }
        assertTrue(rows().none { it.old })
        assertEquals(listOf("Desk: checking...", "Laptop: checking..."), state.notices)
    }

    @Test
    fun `AC2 the status of the other kinds is named at the top`() = syncTest {
        loadedOne(message("x"))
        one.fail = { ReadAnswer.Failed(RelayStatus.CertificateError) }
        one.put(message("y"))
        until("the notice", 60_000) { state.notices.any { it.startsWith("Desk: certificate error, shown from ") } }
    }

    @Test
    fun `AC2 while offline the app retries after 5 s, doubling up to 60 s`() = syncTest {
        add("a", ONE, "Desk")
        val times = mutableListOf<Long>()
        one.fail = { times.add(now()); offline }
        shown()
        until("the first request") { times.isNotEmpty() }
        pass(5 * 60_000)
        val gaps = times.zipWithNext { a, b -> (b - a + 500) / 1000 }
        assertEquals(listOf(5L, 10L, 20L, 40L, 60L, 60L), gaps.take(6))
    }

    @Test
    fun `AC2 Refresh and coming back to the app end the waiting`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { offline }
        shown()
        pass(70_000)
        var before = one.requests.size
        model.refresh()
        until("a request at once", 500) { one.requests.size > before }
        pass(1_000)
        model.hide()
        settle()
        before = one.requests.size
        pass(DAY)
        assertEquals("nothing while the app is not visible", before, one.requests.size)
        sync.wake()
        pass(1_000)
        assertEquals("waking while hidden does nothing", before, one.requests.size)
        model.show()
        until("a request at once", 500) { one.requests.size > before }
    }

    // ---- AC4 ----

    @Test
    fun `AC4 a new question, an answer and a deletion show within 5 seconds`() = syncTest {
        val pc = loadedOne(message("x", "Alpha", minute = 1))
        pass(10_000)
        assertEquals("a long poll of 25 s is open", 25, one.requests.last { it.path == "events" }.wait)
        assertEquals(1, one.inFlight)

        one.put(message("q", "Beta", minute = 2, kind = "question"))
        until("the question", 5_000) { rows().any { it.title == "Beta" && it.question } }
        pass(3_000)
        one.change("q") { it.with(state = "answered", answer = Answer(PrivateText("yes"), "machine", created(3))) }
        until("the answer", 5_000) { !row("Beta").question }
        pass(3_000)
        one.delete("q")
        until("the deletion", 5_000) { rows().map { it.title } == listOf("Alpha") }
        pass(1_000)
        assertEquals(listOf("x"), cached(pc))
    }

    @Test
    fun `AC4 the loop goes on with the cursor of each answer and pauses between answers`() = syncTest {
        loadedOne(message("x"))
        pass(10 * 60_000)
        val polls = one.requests.filter { it.path == "events" }
        assertTrue("about one poll in 25 s: ${polls.size}", polls.size in 15..30)
        assertTrue(polls.all { it.after == "v1.1." })
        assertEquals("one full load", 1, one.requests.count { it.path == "messages" && !it.open })
    }

    @Test
    fun `AC4 a start with a cache asks for changes at once, without a full load`() = syncTest {
        loadedOne(message("x"))
        one.requests.clear()
        one.put(message("y", "Beta", minute = 1))
        shown()
        until("the new thread") { rows().size == 2 }
        assertEquals(0, one.count("messages"))
        assertEquals(0, one.requests.first { it.path == "events" }.wait)
    }

    // ---- AC5 ----

    private fun many(count: Int) = (1..count).map { message("m$it", "S${it % 7}", minute = it) }

    @Test
    fun `AC5 the first page is shown before the rest is loaded`() = syncTest {
        add("a", ONE, "Desk")
        one.putAll(many(5_000))
        val gate = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "messages" && it.offset > 0) gate else null }
        shown()
        until("the first page") { rows().size == 7 }
        assertEquals(50, one.requests.first { it.path == "messages" }.limit)
        assertNull("nothing is stored before the load is complete", cache.load(PcId("a"))?.cursor)
        gate.complete(Unit)
    }

    @Test
    fun `AC5 of 5000 messages the newest 2000 and all open questions are kept`() = syncTest {
        val pc = add("a", ONE, "Desk")
        val old = listOf(5, 1_000, 2_999)
        one.putAll(many(5_000).mapIndexed { i, m -> if (i + 1 in old) message(m.id, "Old", minute = i + 1, kind = "question") else m })
        shown()
        until("the load", 120_000) { cache.load(pc)?.cursor != null }
        val kept = cached(pc)!!
        assertEquals(2_000 + old.size, kept.size)
        assertEquals(listOf("m5", "m1000", "m2999") + (3_001..5_000).map { "m$it" }, kept)
        assertTrue("the older pages are not read", one.requests.count { it.path == "messages" && !it.open } <= 41)
        assertTrue(one.requests.any { it.path == "messages" && it.open })
        assertTrue(row("Old").question)
    }

    @Test
    fun `AC5 changes do not grow the cache past 2000, and an old message does not come back as new`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(2_100))
        shown()
        until("the load", 120_000) { cache.load(pc)?.cursor != null }
        pass(1_000)
        one.change("m1") { it.with(session = "Back again") }
        one.put(message("new", "Newest", minute = 9_000))
        until("the new one", 30_000) { rows().any { it.title == "Newest" } }
        pass(1_000)
        assertEquals(2_000, cached(pc)!!.size)
        assertFalse("m1" in cached(pc)!!)
        assertFalse(rows().any { it.title == "Back again" })
    }

    @Test
    fun `AC5 the kept text is limited to 16 million characters, never losing an open question`() = syncTest {
        val pc = add("a", ONE, "Desk")
        val big = "x".repeat(100_000)
        one.putAll((1..200).map { message("m$it", minute = it, text = big, kind = if (it == 1) "question" else "notice") })
        shown()
        until("the load", 120_000) { cache.load(pc)?.cursor != null }
        val kept = cache.load(pc)!!.messages
        assertTrue(kept.sumOf { it.text.value.length.toLong() } <= 16_000_000L)
        assertTrue("about 160 fit: ${kept.size}", kept.size in 150..160)
        assertEquals("m1", kept.first().id)
        assertEquals("m200", kept.last().id)
    }

    @Test
    fun `AC5 a page over the limit is asked again with half the size`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(60))
        one.maxPageSize = 30
        shown()
        until("the load", 60_000) { cache.load(pc)?.cursor != null }
        val limits = one.requests.filter { it.path == "messages" && !it.open }.map { it.limit }
        assertEquals(listOf(50, 25, 25, 25), limits)
        assertEquals(60, cached(pc)!!.size)
    }

    @Test
    fun `AC5 a message that never fits is left out and the others are loaded`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(60))
        one.oversized += "m30"
        shown()
        until("the load", 60_000) { cache.load(pc)?.cursor != null }
        assertEquals((1..60).filter { it != 30 }.map { "m$it" }, cached(pc))
        assertEquals(
            listOf(50, 25, 12, 6, 3, 1),
            one.requests.filter { it.path == "messages" && !it.open }.map { it.limit }.distinct(),
        )
    }

    @Test
    fun `AC5 a too large events answer and a refused cursor lead to a full load`() = syncTest {
        loadedOne(message("x", "Alpha"))
        for ((n, bad) in listOf(ReadAnswer.TooLarge, ReadAnswer.BadCursor).withIndex()) {
            val before = one.requests.count { it.path == "messages" && !it.open }
            var once = true
            one.fail = { if (it.path == "events" && once) { once = false; bad } else null }
            one.put(message("y$n", "New $n", minute = n + 1))
            until("the full load", 30_000) { one.requests.count { it.path == "messages" && !it.open } == before + 1 }
            until("the message", 30_000) { rows().any { it.title == "New $n" } }
            pass(60_000)
        }
    }

    @Test
    fun `AC5 a relay that always answers reset does not cause an endless load`() = syncTest {
        loadedOne(message("x"))
        one.alwaysReset = true
        one.put(message("y"))
        pass(10 * 60_000)
        // Without a pause between them there would be about a thousand.
        assertTrue("loads: ${one.count("messages")}", one.count("messages") < 250)
    }

    @Test
    fun `AC5 a load that fails half way keeps the old file and cursor`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(120))
        shown()
        until("the load", 60_000) { cache.load(pc)?.cursor != null }
        pass(1_000)
        val cursor = cache.load(pc)!!.cursor
        one.fail = { if (it.path == "messages" && it.offset > 0) offline else null }
        // "reset" asks for a full load, and page 1 carries a newer cursor than the stored one.
        one.removeAndReset("m1")
        until("the notice", 30_000) { state.notices.isNotEmpty() }
        assertEquals(cursor, cache.load(pc)!!.cursor)
        assertEquals(120, cached(pc)!!.size)
    }

    @Test
    fun `AC5 Refresh replaces the cache, so removed messages disappear`() = syncTest {
        val pc = loadedOne(message("x", "Alpha"), message("y", "Beta", minute = 1))
        one.removeSilently("x")
        pass(60_000)
        assertEquals("still there until a full load", 2, rows().size)
        model.refresh()
        until("only Beta") { rows().map { it.title } == listOf("Beta") }
        pass(1_000)
        assertEquals(listOf("y"), cached(pc))
    }

    // ---- AC9 ----

    @Test
    fun `AC9 after 401 no automatic request is sent`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        shown()
        until("the notice") { state.notices == listOf("Desk: key rejected") }
        pass(DAY)
        assertEquals(1, one.requests.size)
        assertTrue("stored", stored(pc).readKeyRejected)
        model.hide()
        settle()
        model.show()
        pass(DAY)
        assertEquals("not after coming back either", 1, one.requests.size)
        model.refresh()
        pass(DAY)
        assertEquals("Refresh sends one", 2, one.requests.size)
    }

    @Test
    fun `AC9 a 401 in the middle of a load ends the loop at once`() = syncTest {
        add("a", ONE, "Desk")
        one.putAll(many(120))
        one.fail = { if (it.offset > 0) ReadAnswer.Failed(RelayStatus.KeyRejected) else null }
        shown()
        until("the notice", 10_000) { state.notices.any { it.startsWith("Desk: key rejected") } }
        val sent = one.requests.size
        pass(DAY)
        assertEquals(sent, one.requests.size)
    }

    @Test
    fun `AC9 after 429 nothing is sent before the lock ends, then again`() = syncTest {
        add("a", ONE, "Desk")
        var locked = true
        one.fail = { if (locked) ReadAnswer.Failed(RelayStatus.Locked(10)) else null }
        one.put(message("x"))
        shown()
        until("the notice") { state.notices == listOf("Desk: locked, try again in 10 minutes") }
        locked = false
        pass(9 * 60_000)
        model.hide()
        settle()
        model.show()
        pass(30_000)
        assertEquals(1, one.requests.size)
        pass(2 * 60_000)
        assertTrue(one.requests.size > 1)
        assertEquals(1, rows().size)
    }

    @Test
    fun `AC9 Refresh asks a locked PC once`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.Locked(10)) }
        shown()
        until("the first") { one.requests.size == 1 }
        pass(1_000)
        model.refresh()
        pass(60_000)
        assertEquals(2, one.requests.size)
    }

    @Test
    fun `AC9 a 404 on info or presence says nothing about the key`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.machineId = null
        one.listeners = null
        one.put(message("x"))
        shown()
        until("the thread") { rows().size == 1 }
        pass(60_000)
        assertFalse(stored(pc).readKeyRejected)
        assertTrue(state.notices.isEmpty())
    }

    @Test
    fun `AC9 after Refresh with a rejected key, 404 to everything does not cause endless requests`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        shown()
        until("the notice") { state.notices == listOf("Desk: key rejected") }
        one.fail = { ReadAnswer.Missing }
        val before = one.requests.size
        model.refresh()
        pass(60 * 60_000)
        val sent = one.requests.size - before
        // At most /info, which an old relay does not have, and one request after it.
        assertTrue("requests after one Refresh: $sent", sent in 1..2)
        assertTrue(stored(pc).readKeyRejected)
    }

    @Test
    fun `AC9 after Refresh on a locked PC, 404 to everything sends nothing more while it is locked`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.Locked(10)) }
        shown()
        until("the notice") { state.notices == listOf("Desk: locked, try again in 10 minutes") }
        one.fail = { ReadAnswer.Missing }
        val before = one.requests.size
        model.refresh()
        pass(9 * 60_000)
        val sent = one.requests.size - before
        assertTrue("requests after one Refresh: $sent", sent in 1..2)
    }

    @Test
    fun `AC9 Refresh gets through an old relay without info and presence`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.machineId = null
        one.listeners = null
        one.put(message("x", "Alpha"))
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        shown()
        until("the notice") { state.notices == listOf("Desk: key rejected") }
        one.fail = { null }
        model.refresh()
        until("the thread", 10_000) { rows().map { it.title } == listOf("Alpha") }
        pass(60_000)
        assertFalse(stored(pc).readKeyRejected)
        assertTrue(state.notices.isEmpty())
    }

    // ---- AC11 ----

    @Test
    fun `AC11 two entries for the same PC list its messages once`() = syncTest {
        val a = add("a", ONE, "Desk")
        val b = add("b", TWO, "Desk 2")
        two.machineId = one.machineId
        one.put(message("x", "Alpha"))
        two.put(message("x", "Alpha"))
        val gate = CompletableDeferred<Unit>()
        two.hold = { gate }
        shown()
        until("the first PC") { rows().size == 1 }
        gate.complete(Unit)
        until("the same PC", 10_000) { sync.samePc.value == mapOf(b to a) && rows().size == 1 }
        pass(5 * 60_000)
        assertEquals("Desk", rows().single().pcName)
        assertEquals("the second loop ended", 0, two.count("messages"))
        assertTrue(two.requests.size <= 1)
        assertNull(cached(b)?.takeIf { it.isNotEmpty() })
    }

    @Test
    fun `AC11 an id learned later ends the loop of the later entry and drops its messages`() = syncTest {
        val a = add("a", ONE, "Desk")
        val b = add("b", TWO, "Desk 2")
        two.machineId = one.machineId
        one.put(message("x", "Alpha"))
        two.put(message("x", "Alpha"))
        one.fail = { offline }
        shown()
        until("the second one is read", 10_000) { rows().map { it.pcName } == listOf("Desk 2") }
        one.fail = { null }
        until("only the first", 120_000) { sync.samePc.value == mapOf(b to a) && rows().map { it.pcName } == listOf("Desk") }
        val sent = two.requests.size
        pass(5 * 60_000)
        assertEquals(sent, two.requests.size)
    }

    @Test
    fun `AC11 when the first entry is removed the second one is read`() = syncTest {
        val a = add("a", ONE, "Desk")
        add("b", TWO, "Desk 2")
        two.machineId = one.machineId
        one.put(message("x", "Alpha"))
        two.put(message("x", "Alpha"))
        shown()
        until("the same PC", 10_000) { sync.samePc.value.isNotEmpty() && rows().size == 1 }
        store.remove(a)
        sync.forget(a)
        sync.wake()
        until("the second entry", 30_000) { rows().map { it.pcName } == listOf("Desk 2") }
        assertTrue(sync.samePc.value.isEmpty())
    }

    @Test
    fun `AC11 a changed PC id discards that entry's cache`() = syncTest {
        val pc = loadedOne(message("x", "Alpha"))
        one.removeAndReset("x")
        one.put(message("y", "Beta"))
        one.machineId = "99999999-9999-9999-9999-999999999999"
        one.requests.clear()
        shown()
        until("only the new PC's messages", 10_000) { rows().map { it.title } == listOf("Beta") }
        pass(1_000)
        assertEquals(listOf("y"), cached(pc))
        assertEquals(one.machineId, cache.load(pc)!!.machineId)
        assertTrue("a full load", one.count("messages") > 0)
    }

    @Test
    fun `AC11 the id is compared before old messages are kept`() = syncTest {
        val pc = loadedOne(message("x", "Alpha"))
        one.machineId = "99999999-9999-9999-9999-999999999999"
        one.fail = { if (it.path == "messages") offline else null }
        shown()
        until("the old messages to go", 10_000) { rows().isEmpty() && cached(pc).orEmpty().isEmpty() }
    }

    @Test
    fun `AC11 a relay without info works`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.machineId = null
        two.machineId = null
        one.put(message("x", "Alpha"))
        two.put(message("y", "Beta"))
        shown()
        until("both", 10_000) { rows().size == 2 }
        assertTrue(sync.samePc.value.isEmpty())
    }

    @Test
    fun `AC11 a 404 on info forgets the cached PC id, so a later same PC keeps its older messages`() = syncTest {
        val a = add("a", ONE, "Desk")
        add("b", TWO, "Desk 2")
        two.machineId = one.machineId
        one.put(message("x", "Alpha", minute = 1))
        two.put(message("x", "Alpha", minute = 1))
        // The first entry is off, so only the second one learns the PC id and keeps it.
        one.fail = { offline }
        shown()
        until("the second entry", 10_000) { rows().map { it.pcName } == listOf("Desk 2") }
        model.hide()
        settle()
        // Its relay has no /info any more; then the first entry comes on.
        two.machineId = null
        shown()
        until("the long poll", 10_000) { two.requests.last().let { it.path == "events" && it.wait > 0 } }
        one.fail = { null }
        until("the first entry", 120_000) { rows().any { it.pcName == "Desk" } }
        pass(60_000)
        assertTrue("its PC id is unknown: ${sync.samePc.value}", sync.samePc.value.isEmpty())

        store.remove(a)
        sync.forget(a)
        sync.wake()
        two.put(message("y", "Beta", minute = 2))
        until("the new message", 60_000) { rows().any { it.title == "Beta" } }
        pass(1_000)
        assertEquals(listOf("Beta", "Alpha"), rows().map { it.title })
    }

    // ---- AC12 ----

    @Test
    fun `AC12 reading uses the four reading calls only`() = syncTest {
        twoLoaded()
        pass(60_000)
        assertEquals(
            setOf("info", "messages", "events", "presence"),
            (one.requests + two.requests).map { it.path }.toSet(),
        )
    }

    // ---- races ----

    @Test
    fun `AC12 showing twice and waking do not make a second loop`() = syncTest {
        loadedOne(message("x"))
        model.show()
        sync.show()
        sync.wake()
        pass(60_000)
        sync.wake()
        pass(60_000)
        assertEquals(1, one.maxInFlight)
    }

    @Test
    fun `AC2 hiding during a load cancels it and stores no half load`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(120))
        val gate = CompletableDeferred<Unit>()
        one.hold = { if (it.offset > 0) gate else null }
        shown()
        until("the second page") { one.requests.any { it.offset > 0 } }
        model.hide()
        settle()
        assertEquals("the request is cancelled", 0, one.inFlight)
        assertNull(cache.load(pc)?.cursor)
        one.hold = { null }
        model.show()
        until("the load", 60_000) { cache.load(pc)?.cursor != null }
        assertEquals(120, cached(pc)!!.size)
    }

    @Test
    fun `AC2 hiding during a poll keeps what was read`() = syncTest {
        val pc = loadedOne(message("x"))
        model.hide()
        settle()
        assertEquals(0, one.inFlight)
        assertEquals(listOf("x"), cached(pc))
        assertNotNull(cache.load(pc)!!.cursor)
    }

    @Test
    fun `AC2 Refresh during a load does not run two loops for one PC`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(120))
        val gate = CompletableDeferred<Unit>()
        one.hold = { if (it.offset > 0) gate else null }
        shown()
        until("the second page") { one.requests.any { it.offset > 0 } }
        one.hold = { null }
        model.refresh()
        until("the load", 60_000) { cache.load(pc)?.cursor != null }
        assertEquals(1, one.maxInFlight)
        assertEquals(120, cached(pc)!!.size)
    }

    @Test
    fun `AC8 removing a PC during a load leaves no cache file`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.putAll(many(120))
        val gate = CompletableDeferred<Unit>()
        one.hold = { if (it.offset > 0) gate else null }
        shown()
        until("the second page") { one.requests.any { it.offset > 0 } }
        store.remove(pc)
        sync.forget(pc)
        gate.complete(Unit)
        pass(60_000)
        assertFalse(cacheFile(pc).exists())
        assertTrue(rows().isEmpty())
    }

    @Test
    fun `AC8 removing a PC removes its cache file and its threads`() = syncTest {
        val (a, b) = twoLoaded()
        assertTrue(cacheFile(a).exists())
        store.remove(a)
        sync.forget(a)
        pass(1_000)
        assertFalse(cacheFile(a).exists())
        assertTrue(cacheFile(b).exists())
        assertEquals(listOf("Beta"), rows().map { it.title })
    }

    @Test
    fun `AC8 cache files without a stored PC are deleted when the app starts`() = syncTest {
        val (a, b) = twoLoaded()
        model.hide()
        settle()
        store.remove(a)
        shown()
        until("the file to go") { !cacheFile(a).exists() }
        assertTrue(cacheFile(b).exists())
    }

    @Test
    fun `AC2 an answer for an address that was changed does not count`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.put(message("x", "From one"))
        two.put(message("y", "From two"))
        val gate = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "messages") gate else null }
        shown()
        until("the load") { one.count("messages") == 1 }
        store.update(pc) { it.copy(address = TWO) }
        gate.complete(Unit)
        pass(60_000)
        assertFalse(rows().any { it.title == "From one" })
        assertFalse("From one" in cache.load(pc)?.messages.orEmpty().map { it.session })
    }
}
