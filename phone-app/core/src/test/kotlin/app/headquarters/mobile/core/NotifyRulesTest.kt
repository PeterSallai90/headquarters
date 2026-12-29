package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** Which notifications are posted and removed (#116, plan 2.3), seen through [NotifyModel]. */
class NotifyRulesTest {
    private val offline = ReadAnswer.Failed(RelayStatus.Offline)

    private fun asks(count: Int, from: Int = 1) =
        (from until from + count).map { openAsk("q$it", text = "text of q$it", minute = it) }

    private fun SyncRig.tags() = platform.shown.keys.toList()

    /** One PC with these messages, read by the service. */
    private fun SyncRig.running(vararg messages: Message): PcId {
        val id = add("a", ONE, "Desk")
        one.put(*messages)
        background()
        until("connected") { sync.state.value.pcs.singleOrNull()?.status == RelayStatus.Connected }
        pass(1_000)
        return id
    }

    // ---- AC1 ----

    @Test
    fun `116 AC1 a new question gives exactly one notification`() = syncTest {
        running()
        one.put(openAsk("q", "Alpha", "Shall I go on?"))
        until("the notification", 5_000) { platform.posted.isNotEmpty() }
        pass(5 * MINUTE)
        val notice = platform.posted.single()
        assertEquals("q:a:q", notice.tag)
        assertEquals("Alpha · Desk", notice.title.value)
        assertEquals("Shall I go on?", notice.text?.value)
        assertEquals("a", notice.pc)
        assertEquals("q", notice.message)
        assertTrue(notice.sound)
    }

    @Test
    fun `116 AC1 the text of a long question is its start on one line`() = syncTest {
        val long = "first\nsecond " + "word ".repeat(20_000)
        running(openAsk("q", text = long))
        assertEquals(preview(long), platform.posted.single().text?.value)
    }

    @Test
    fun `116 AC1 questions already open when notifications are switched on are included`() = syncTest {
        add("a", ONE, "Desk")
        one.put(openAsk("q"))
        shown()
        until("the row") { rows().isNotEmpty() }
        pass(1_000)
        assertTrue("off: nothing is posted", platform.posted.isEmpty())
        notify.turnOn()
        pass(1_000)
        assertEquals(listOf("q:a:q"), tags())
    }

    @Test
    fun `116 AC1 none after a restart of the service or of the app`() = syncTest {
        running(openAsk("q"))
        assertEquals(1, platform.posted.size)
        notify.serviceEnded()
        notify.serviceStarted()
        pass(1_000)
        start()
        notify.serviceStarted()
        pass(5_000)
        shown()
        pass(5_000)
        assertEquals(1, platform.posted.size)
    }

    @Test
    fun `116 AC1 none after a restart of the phone, when Android shows no old notification`() = syncTest {
        running(openAsk("q"))
        platform.shown.clear()
        platform.posted.clear()
        start()
        notify.startIfWanted()
        notify.serviceStarted()
        notify.locked(true)
        notify.locked(false)
        pass(5_000)
        assertTrue(platform.posted.isEmpty())
    }

    @Test
    fun `116 AC1 none after a reload that the PC asked for with reset`() = syncTest {
        running(openAsk("q"), message("old"))
        val loads = one.count("messages")
        one.removeAndReset("old")
        until("the reload", 30_000) { one.count("messages") > loads }
        pass(5_000)
        assertEquals(1, platform.posted.size)
        assertTrue(platform.cancelled.isEmpty())
    }

    @Test
    fun `116 AC1 a question that the first page of a load does not hold is kept`() = syncTest {
        val id = running(openAsk("q", minute = 0))
        one.putAll((1..80).map { message("n$it", minute = it) })
        pass(2_000)
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate.takeIf { _ -> it.path == "messages" && it.open } }
        // The old app ends first: its loop writes the file once more when it is cancelled.
        start()
        cacheFile(id).delete()
        notify.serviceStarted()
        pass(5_000)
        assertTrue("removed while loading", platform.cancelled.isEmpty())
        one.hold = { null }
        gate.complete(Unit)
        pass(2_000)
        assertEquals(1, platform.posted.size)
        assertTrue(platform.cancelled.isEmpty())
    }

    @Test
    fun `116 AC1 a notification is posted first and stored afterwards`() = syncTest {
        running()
        var storedAtPost: Boolean? = null
        platform.onPost = {
            val file = folder.resolve("notified.json")
            storedAtPost = file.exists() && "\"q\"" in file.readText()
        }
        one.put(openAsk("q"))
        until("the notification", 5_000) { platform.posted.isNotEmpty() }
        pass(1_000)
        assertEquals(false, storedAtPost)
        assertTrue("\"q\"" in folder.resolve("notified.json").readText())
    }

    // ---- AC2 ----

    @Test
    fun `116 AC2 notices, phone messages and finished or deleted questions give none`() = syncTest {
        running(
            message("notice"),
            message("shutdown", text = "PC shuts down soon"),
            message("task", kind = "task", from = "phone"),
            message("voice", kind = "task", from = "voice"),
            message("answered", kind = "question", state = "answered", answer = Answer(PrivateText("yes"), "phone", created(1))),
            message("closed", kind = "question", state = "closed"),
            message("deleted", kind = "question", state = "deleted"),
            message("plain", kind = null, state = "open"),
        )
        pass(MINUTE)
        assertTrue("${platform.posted.map { it.tag }}", platform.posted.isEmpty())
    }

    @Test
    fun `116 AC2 answering removes the notification`() = syncTest {
        running(openAsk("q"), openAsk("r", minute = 1))
        assertEquals(listOf("q:a:q", "q:a:r"), tags().sorted())
        one.change("q") { it.with(state = "answered", answer = Answer(PrivateText("yes"), "voice", created(2))) }
        until("removed", 5_000) { tags() == listOf("q:a:r") }
        assertFalse("\"q\"" in folder.resolve("notified.json").readText())
    }

    @Test
    fun `116 AC2 deleting removes the notification`() = syncTest {
        running(openAsk("q"))
        one.delete("q")
        until("removed", 5_000) { tags().isEmpty() }
    }

    @Test
    fun `116 AC2 nothing is posted from an old cache before the PC is connected`() = syncTest {
        add("a", ONE, "Desk")
        one.put(openAsk("q"))
        shown()
        until("the row") { rows().isNotEmpty() }
        pass(1_000)
        model.hide()
        one.fail = { offline }
        background()
        pass(10 * MINUTE)
        assertTrue(platform.posted.isEmpty())
        one.fail = { null }
        until("the notification", 6 * MINUTE) { tags() == listOf("q:a:q") }
    }

    @Test
    fun `116 AC2 while a PC is off its notifications stay`() = syncTest {
        running(openAsk("q"))
        one.fail = { offline }
        sync.networkChanged()
        pass(10 * MINUTE)
        assertTrue(platform.cancelled.isEmpty())
        assertEquals(listOf("q:a:q"), tags())
        one.fail = { null }
        until("connected", 6 * MINUTE) { sync.state.value.pcs.single().status == RelayStatus.Connected }
        pass(1_000)
        assertEquals(1, platform.posted.size)
    }

    @Test
    fun `116 AC2 no notification for the thread that is on screen`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x", "Alpha"), message("y", "Beta"))
        background()
        shown()
        notify.serviceStarted()
        until("the threads") { rows().size == 2 }
        pass(1_000)
        open("Alpha")
        one.put(openAsk("q", "Alpha", minute = 1), openAsk("r", "Beta", minute = 2))
        until("the other thread", 5_000) { tags() == listOf("q:a:r") }
        pass(2_000)
        assertTrue(platform.posts("q:a:q").isEmpty())
        // It was seen: not posted later either.
        model.back()
        model.hide()
        pass(MINUTE)
        assertTrue(platform.posts("q:a:q").isEmpty())
    }

    @Test
    fun `116 AC2 a thread that was left open in a closed app does not hold a notification back`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x", "Alpha"))
        background()
        shown()
        notify.serviceStarted()
        until("the thread") { rows().size == 1 }
        open("Alpha")
        model.hide()
        one.put(openAsk("q", "Alpha", minute = 1))
        until("the notification", 5_000) { tags() == listOf("q:a:q") }
    }

    // ---- AC3: many ----

    @Test
    fun `116 AC3 five new questions give one notification each`() = syncTest {
        running(*asks(5).toTypedArray())
        assertEquals((1..5).map { "q:a:q$it" }, tags().sorted())
    }

    @Test
    fun `116 AC3 six new questions give one summary`() = syncTest {
        running(*asks(6).toTypedArray())
        assertEquals(listOf("sum"), tags())
        val notice = platform.posted.single()
        assertTrue("6 questions waiting" in listOf(notice.title.value, notice.text?.value))
        assertNull(notice.message)
    }

    @Test
    fun `116 AC3 200 open questions give one summary that counts down silently and goes at 0`() = syncTest {
        running(*asks(200).toTypedArray())
        pass(5_000)
        assertEquals(1, platform.posted.size)
        assertEquals(listOf("sum"), tags())
        val first = platform.posted.single()
        assertTrue("200 questions waiting" in listOf(first.title.value, first.text?.value))

        one.delete("q1")
        until("199", 5_000) { platform.posted.size == 2 }
        val second = platform.posted.last()
        assertEquals("sum", second.tag)
        assertTrue("199 questions waiting" in listOf(second.title.value, second.text?.value))
        assertFalse(second.sound)

        (2..200).forEach { one.delete("q$it") }
        until("gone", 30_000) { tags().isEmpty() }
    }

    @Test
    fun `116 AC3 the summary sounds again when it grows`() = syncTest {
        running(*asks(6).toTypedArray())
        one.putAll(asks(6, from = 7))
        until("the new count", 5_000) { platform.posted.size == 2 }
        val notice = platform.posted.last()
        assertTrue("12 questions waiting" in listOf(notice.title.value, notice.text?.value))
        assertTrue(notice.sound)
    }

    @Test
    fun `116 AC3 one question after a summary gets a notification of its own`() = syncTest {
        running(*asks(6).toTypedArray())
        one.put(openAsk("late", minute = 50))
        until("its own", 5_000) { tags().sorted() == listOf("q:a:late", "sum") }
    }

    @Test
    fun `116 AC3 there is one summary for all PCs`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.put(*asks(6).toTypedArray())
        two.put(*asks(7).toTypedArray())
        background()
        pass(5_000)
        assertEquals(listOf("sum"), tags())
        val notice = platform.shown.getValue("sum")
        assertTrue("13 questions waiting" in listOf(notice.title.value, notice.text?.value))
    }

    // ---- PCs that go ----

    @Test
    fun `116 AC7 removing a PC removes its notifications and what was stored of them`() = syncTest {
        val a = running(openAsk("q"))
        add("b", TWO, "Laptop")
        two.put(openAsk("r"))
        sync.wake()
        until("both") { tags().size == 2 }
        store.remove(a)
        sync.forget(a)
        sync.wake()
        pass(2_000)
        assertEquals(listOf("q:b:r"), tags())
        assertFalse("\"q\"" in folder.resolve("notified.json").readText())
    }

    @Test
    fun `116 AC1 a later entry of the same PC loses its notifications but not its ids`() = syncTest {
        running(openAsk("q"))
        add("b", TWO, "Laptop")
        two.put(openAsk("r"))
        sync.wake()
        until("both") { tags().size == 2 }
        two.machineId = one.machineId
        sync.networkChanged()
        until("the second entry goes", 10_000) { tags() == listOf("q:a:q") }
        assertTrue("\"r\"" in folder.resolve("notified.json").readText())
    }

    // ---- AC5: a rejected key ----

    private fun SyncRig.keyNotices() = platform.posts("key:a")

    @Test
    fun `116 AC5 a rejected key gives one notification, also after restarts`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        background()
        until("the notification") { keyNotices().isNotEmpty() }
        pass(10 * MINUTE)
        start()
        notify.serviceStarted()
        pass(10 * MINUTE)
        val notice = keyNotices().single()
        val words = "Desk: key rejected. Open the app."
        assertTrue(words == notice.title.value || words == notice.text?.value)
        assertEquals(LockScreen.Hidden, notice.lockScreen)
        assertEquals(1, one.requests.size)
    }

    @Test
    fun `116 AC5 the key notification goes when the PC is connected again`() = syncTest {
        add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        background()
        until("the notification") { keyNotices().isNotEmpty() }
        one.fail = { null }
        shown()
        notify.serviceStarted()
        settle()
        sync.refresh()
        until("removed", 10_000) { "key:a" !in platform.shown }
        // Rejected once more: the owner is told again.
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        until("told again", 5 * MINUTE) { keyNotices().size == 2 }
    }

    @Test
    fun `116 AC5 the key notification goes when the PC is removed`() = syncTest {
        val id = add("a", ONE, "Desk")
        one.fail = { ReadAnswer.Failed(RelayStatus.KeyRejected) }
        background()
        until("the notification") { keyNotices().isNotEmpty() }
        store.remove(id)
        sync.forget(id)
        sync.wake()
        pass(2_000)
        assertTrue("key:a" !in platform.shown)
    }
}
