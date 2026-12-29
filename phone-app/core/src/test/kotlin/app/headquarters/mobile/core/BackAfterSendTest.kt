package app.headquarters.mobile.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** One PC with one listening session and no message of it, the app visible and "Sessions" open. */
private fun SyncRig.sessionsOpen(): PcId {
    val pc = add("a", ONE, "Desk", WRITE_CODE)
    one.starter = offer(listOf(started("s1")))
    shown()
    pass(1_000)
    model.openSessions()
    pass(100)
    return pc
}

private fun SyncRig.send() {
    writes.type("hello")
    writes.send()
    settle()
    until("the thread of the new message") { state.screen is Screen.OpenThread && state.thread != null }
}

private fun SyncRig.back(): Screen {
    model.back()
    pass(100)
    return state.screen
}

/** "Back" from the thread that opens after sending a "New message" (#156, addition to criterion 3). */
class BackAfterSendTest {
    @Test
    fun `AC3 Back after sending a New message opened from Sessions returns to Sessions`() = syncTest {
        val pc = sessionsOpen()
        sessions.openThread(pc, "s1")
        pass(100)
        assertEquals(Screen.NewMessage, state.screen)
        send()
        assertEquals(Screen.Sessions, back())
        assertEquals(Screen.Messages, back())
    }

    @Test
    fun `AC3 Back after sending a New message opened from Messages returns to Messages`() = syncTest {
        val pc = sessionsOpen()
        // A "New message" from "Sessions" that was left before does not count.
        sessions.openThread(pc, "s1")
        pass(100)
        back()
        back()
        model.openNewMessage()
        pass(100)
        writes.selectAccount("C")
        send()
        assertTrue(state.screen is Screen.OpenThread)
        assertEquals(Screen.Messages, back())
    }
}
