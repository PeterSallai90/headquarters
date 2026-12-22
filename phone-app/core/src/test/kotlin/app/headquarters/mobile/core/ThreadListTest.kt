package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NO_MESSAGES = "No messages. Start /listen in a Claude session on a PC, or tap New message."

/** The screen "Messages" (criteria 1, 3, 10, 14). */
class ThreadListTest {
    @Test
    fun `AC1 threads of two PCs are merged and sorted by their newest message`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.put(message("a1", "Alpha", minute = 1), message("a2", "Gamma", minute = 5))
        two.put(message("b1", "Beta", minute = 3), message("b2", "Delta", minute = 9))
        shown()
        until("four threads") { rows().size == 4 }
        assertEquals(listOf("Delta", "Gamma", "Beta", "Alpha"), rows().map { it.title })
        assertEquals(listOf("Laptop", "Desk", "Laptop", "Desk"), rows().map { it.pcName })
        assertEquals("2026-01-01 00:09", rows()[0].time)
        assertEquals("text of b2", rows()[0].preview.value)
    }

    @Test
    fun `AC1 equal session names on two PCs give two threads with their PC names`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.put(message("a1", "Project C", minute = 2))
        two.put(message("b1", "Project C", minute = 1))
        shown()
        until("two threads") { rows().size == 2 }
        assertEquals(listOf("Desk", "Laptop"), rows().map { it.pcName })
        assertEquals(2, rows().map { it.key }.toSet().size)
    }

    @Test
    fun `AC1 the row shows the name as written last, one line of the newest text and the question mark`() = syncTest {
        add("a", ONE, "Desk")
        one.put(
            message("a1", "project c", minute = 1, kind = "question"),
            message("a2", "Project  C (phone)", text = "first\nsecond\r\n" + "x".repeat(500), minute = 2),
        )
        shown()
        until("the thread") { rows().size == 1 }
        val row = rows().single()
        assertEquals("Project  C (phone)", row.title)
        assertTrue("one line", row.preview.value.none { it == '\n' || it == '\r' })
        assertTrue(row.preview.value.startsWith("first"))
        assertTrue("at most 200 characters", row.preview.value.length <= 200)
        assertTrue("an open question is in the thread", row.question)
    }

    @Test
    fun `AC1 only an open question of a session gets the question mark`() = syncTest {
        add("a", ONE, "Desk")
        one.put(
            message("n", "Notice", kind = "notice", state = "closed"),
            message("on", "Open notice", kind = "notice", state = "open"),
            message("d", "Answered", kind = "question", state = "answered", answer = Answer(PrivateText("y"), "phone", created(1))),
            message("t", "Task", kind = "task", from = "phone"),
            message("k", "Taken", kind = "question", state = "taken"),
            message("o", "Old store", kind = null, state = "open"),
            message("q", "Question", kind = "question"),
        )
        shown()
        until("seven threads") { rows().size == 7 }
        assertEquals(listOf("Question"), rows().filter { it.question }.map { it.title })
    }

    @Test
    fun `AC14 spellings of one name are one thread and other names are others`() = syncTest {
        add("a", ONE, "Desk")
        val names = listOf(
            "Project C", " project   c ", "PROJECT C (phone)", "Project  C  (laptop)",
            "Project P", "Project (old) C", "Project C (a) (b)", "Árvíz  C", "árvíz c",
        )
        one.putAll(names.mapIndexed { i, name -> message("m$i", name, minute = i) })
        one.put(message("e1", "", account = "C", minute = 20), message("e2", "(test)", account = "C", minute = 21))
        shown()
        until("six threads") { rows().size == 6 }
        assertEquals(
            listOf("Any session", "árvíz c", "Project C (a) (b)", "Project (old) C", "Project P", "Project  C  (laptop)"),
            rows().map { it.title },
        )
    }

    @Test
    fun `AC14 messages without a name form one thread per account, named Any session`() = syncTest {
        add("a", ONE, "Desk")
        one.put(
            message("e1", "", account = "C", minute = 3),
            message("e2", " ", account = "P", minute = 2),
            message("e3", "(x)", account = null, minute = 1),
        )
        shown()
        until("three threads") { rows().size == 3 }
        assertTrue(rows().all { it.title == "Any session" })
        assertEquals(listOf("Desk · account C", "Desk · account P", "Desk"), rows().map { it.pcName })
    }

    @Test
    fun `AC3 with no PC the screen says No PCs yet`() = syncTest {
        shown()
        until("the text") { state.emptyText != null }
        assertEquals("No PCs yet", state.emptyText)
        assertTrue(state.noPcs)
        assertTrue(rows().isEmpty())
        assertTrue(state.notices.isEmpty())
    }

    @Test
    fun `AC3 an empty PC shows the No messages text, but not while it is still loading`() = syncTest {
        add("a", ONE, "Desk")
        val gate = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "messages") gate else null }
        shown()
        until("the load to start") { one.count("messages") == 1 }
        assertNull(state.emptyText)
        assertFalse(state.noPcs)
        gate.complete(Unit)
        until("the text") { state.emptyText != null }
        assertEquals(NO_MESSAGES, state.emptyText)
        assertFalse(state.noPcs)
    }

    @Test
    fun `AC3 deleted messages are not shown`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x", "Gone", state = "deleted"), message("y", "Here"))
        shown()
        until("the thread") { rows().isNotEmpty() }
        assertEquals(listOf("Here"), rows().map { it.title })
    }

    @Test
    fun `AC3 after reset messages that the relay no longer has disappear`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.put(message("x", "Old", minute = 1), message("y", "Kept", minute = 2))
        shown()
        until("two threads") { rows().size == 2 }
        one.removeAndReset("x")
        until("the old thread to go", 30_000) { rows().map { it.title } == listOf("Kept") }
        pass(1_000)
        assertEquals(listOf("y"), cached(pc))
    }

    @Test
    fun `AC3 a thread closes when its last message goes`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x", "Alpha"), message("y", "Beta"))
        shown()
        until("two threads") { rows().size == 2 }
        open("Alpha")
        assertEquals(Screen.OpenThread(row("Alpha").key), state.screen)
        one.delete("x")
        until("the list again", 30_000) { state.screen == Screen.Messages }
        assertNull(state.thread)
        assertEquals(listOf("Beta"), rows().map { it.title })
    }

    @Test
    fun `AC10 a dot only while presence reports the session as listening`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x", "Project C", minute = 1), message("y", "Project P", minute = 2), message("e", ""))
        one.listeners = listOf("project   C (laptop)", "")
        shown()
        until("the dot") { rows().size == 3 && row("Project C").listening }
        assertFalse(row("Project P").listening)
        assertFalse("Any session has none", row("Any session").listening)
        one.listeners = emptyList()
        until("the dot to go", 60_000) { !row("Project C").listening }
    }

    @Test
    fun `AC10 the same name on another PC gets no dot`() = syncTest {
        add("a", ONE, "Desk")
        add("b", TWO, "Laptop")
        one.put(message("x", "Project C"))
        two.put(message("y", "Project C"))
        one.listeners = listOf("Project C")
        shown()
        until("the dot") { rows().size == 2 && row("Project C", "Desk").listening }
        assertFalse(row("Project C", "Laptop").listening)
    }

    @Test
    fun `AC10 a relay without presence shows no dots and no error`() = syncTest {
        add("a", ONE, "Desk")
        one.listeners = null
        one.put(message("x", "Project C"))
        shown()
        until("the thread") { rows().size == 1 }
        pass(60_000)
        assertFalse(rows().single().listening)
        assertFalse(rows().single().old)
        assertTrue(state.notices.isEmpty())
        one.put(message("y", "Beta", minute = 9))
        until("later changes still arrive", 30_000) { rows().size == 2 }
    }

    @Test
    fun `AC10 an offline PC shows no dot`() = syncTest {
        add("a", ONE, "Desk")
        one.put(message("x", "Project C"))
        one.listeners = listOf("Project C")
        shown()
        until("the dot") { rows().size == 1 && rows().single().listening }
        one.fail = { ReadAnswer.Failed(RelayStatus.Offline) }
        one.put(message("y", "Project C"))
        until("offline", 60_000) { rows().single().old }
        assertFalse(rows().single().listening)
    }

    @Test
    fun `screen flow PCs and back`() = syncTest {
        add("a", ONE, "Desk")
        shown()
        until("the start screen") { state.screen == Screen.Messages }
        model.openPcs()
        until("the PC list") { state.screen == Screen.Pcs }
        model.back()
        until("Messages") { state.screen == Screen.Messages }
    }
}
