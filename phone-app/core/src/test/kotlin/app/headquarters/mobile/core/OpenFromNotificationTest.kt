package app.headquarters.mobile.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A tapped notification (#116, plan 2.5). The ids can come from any app. */
class OpenFromNotificationTest {
    private fun SyncRig.two() {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.put(openAsk("q", "Alpha", minute = 1))
        two.put(openAsk("r", "Beta", minute = 2))
    }

    private fun SyncRig.loaded() {
        two()
        shown()
        until("both threads") { rows().size == 2 }
        pass(1_000)
    }

    @Test
    fun `116 AC11 a known message opens its thread`() = syncTest {
        loaded()
        model.openFromNotification("b", "r")
        until("the thread") { state.thread?.title == "Beta" }
        assertEquals(Screen.OpenThread(row("Beta").key), state.screen)
    }

    @Test
    fun `116 AC11 it also leaves another screen, such as the exam`() = syncTest {
        loaded()
        model.openExam()
        settle()
        model.openFromNotification("a", "q")
        until("the thread") { state.thread?.title == "Alpha" }
    }

    @Test
    fun `116 AC11 with the app closed it opens the thread once the list was read`() = syncTest {
        two()
        shown()
        until("both threads") { rows().size == 2 }
        pass(1_000)
        start()
        model.openFromNotification("a", "q")
        settle()
        model.show()
        until("the thread") { state.thread?.title == "Alpha" }
    }

    @Test
    fun `116 AC11 unknown, too long and missing ids open the thread list`() = syncTest {
        loaded()
        val cases = listOf(
            "a" to "nothing", "nothing" to "q", "a" to "r", "a" to "x".repeat(65), "x".repeat(65) to "q",
            "a" to "x".repeat(1_000_000), null to "q", "a" to null, null to null, "" to "", "../a" to "q",
        )
        for ((pc, message) in cases) {
            model.openPcs()
            settle()
            model.openFromNotification(pc, message)
            until("the list for ${pc?.take(10)} ${message?.take(10)}") { state.screen == Screen.Messages }
        }
    }

    @Test
    fun `116 AC11 a choice of the owner made meanwhile stays`() = syncTest {
        two()
        shown()
        until("both threads") { rows().size == 2 }
        pass(1_000)
        start()
        model.openFromNotification("a", "q")
        settle()
        model.openPcs()
        settle()
        model.show()
        pass(2_000)
        assertEquals(Screen.Pcs, state.screen)
    }

    @Test
    fun `116 AC11 nothing is ever sent because of it`() = syncTest {
        two()
        start()
        model.openFromNotification("a", "q")
        model.openFromNotification("nothing", "nothing")
        pass(60_000)
        assertTrue(one.requests.isEmpty())
        assertTrue(one.writes.isEmpty())
        assertTrue(two.requests.isEmpty())
    }
}
