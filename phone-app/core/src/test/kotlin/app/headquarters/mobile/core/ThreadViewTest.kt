package app.headquarters.mobile.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ACCENTS = "Árvíztűrő tükörfúrógép ŐŰ \uD83D\uDE00\uD83D\uDC69\u200D\uD83D\uDCBB <b>not bold</b> https://example.invalid/x?a=1&b=2"

/** One thread (section 5, point 4; criteria 6 and 7). */
class ThreadViewTest {
    private fun SyncRig.thread(vararg messages: Message): ThreadView {
        add("a", ONE, "Desk")
        one.put(*messages)
        shown()
        until("the thread") { rows().size == 1 }
        return open(rows().single().title)
    }

    @Test
    fun `screen flow messages are oldest first, and owner and session are told apart`() = syncTest {
        val view = thread(
            message("s", minute = 1),
            message("o", minute = 2, kind = "task", from = "phone", state = "open"),
            message("v", minute = 3, kind = "task", from = "voice", state = "taken"),
            message("m", minute = 4, kind = "task", from = "machine", state = "open"),
        )
        assertEquals("Desk", view.pcName)
        assertEquals(listOf("s", "o", "v", "m"), view.ids())
        assertEquals(Sender.Session, view.head("s").sender)
        assertEquals(Sender.Owner, view.head("o").sender)
        assertEquals(Sender.Owner, view.head("v").sender)
        assertEquals(Sender.Automated, view.head("m").sender)
        assertEquals("Automated message", view.head("m").label)
        assertEquals("waiting", view.head("o").status)
        assertEquals("picked up", view.head("v").status)
        assertEquals("waiting", view.head("m").status)
        assertNull(view.head("s").status)
        assertEquals("2026-01-01 00:02", view.head("o").time)
    }

    @Test
    fun `screen flow open questions are marked and choices are listed as text`() = syncTest {
        val view = thread(
            message("q", minute = 1, kind = "question", choices = listOf("Yes", "No, later")),
            message("n", minute = 2),
            message("t", minute = 3, kind = "task", from = "phone"),
        )
        assertTrue(view.head("q").question)
        assertFalse(view.head("n").question)
        assertFalse(view.head("t").question)
        assertEquals(
            listOf("Yes", "No, later"),
            view.items.filterIsInstance<ThreadItem.Choice>().map { it.text.value },
        )
        assertTrue(view.items.filterIsInstance<ThreadItem.Choice>().all { it.open })
        one.change("q") { it.with(state = "answered", answer = Answer(PrivateText("Yes"), "phone", created(4))) }
        until("the choices to close", 5_000) {
            state.thread!!.items.filterIsInstance<ThreadItem.Choice>().none { it.open }
        }
    }

    @Test
    fun `screen flow answered questions show the answer and who answered`() = syncTest {
        fun answered(id: String, from: String, minute: Int) = message(
            id, minute = minute, kind = "question", state = "answered",
            answer = Answer(PrivateText("answer of $id"), from, created(minute + 1)),
        )
        val view = thread(answered("p", "phone", 1), answered("v", "voice", 2), answered("m", "machine", 3))
        val answers = view.items.filterIsInstance<ThreadItem.Answered>()
        assertEquals(
            listOf("Answered from the phone", "Answered by voice", "Answered on the PC"),
            answers.map { it.label },
        )
        assertEquals(listOf("answer of p", "answer of v", "answer of m"), answers.map { it.text.value })
        assertFalse(view.head("p").question)
    }

    @Test
    fun `AC7 accents, emoji, tags and links are shown unchanged`() = syncTest {
        val view = thread(message("x", "Árvíz \uD83D\uDE00", text = ACCENTS, choices = listOf(ACCENTS), kind = "question"))
        assertEquals("Árvíz \uD83D\uDE00", view.title)
        assertEquals(ACCENTS, view.text("x"))
        assertEquals(ACCENTS, view.items.filterIsInstance<ThreadItem.Choice>().single().text.value)
    }

    private fun parts(view: ThreadView) = view.items.filterIsInstance<ThreadItem.Text>()

    @Test
    fun `AC6 a text of up to 2000 characters is one part without Show all`() = syncTest {
        val text = "a".repeat(2_000)
        val view = thread(message("x", text = text))
        assertEquals(1, parts(view).size)
        assertFalse(parts(view).single().showAll)
        assertEquals(text, view.text("x"))
    }

    @Test
    fun `AC6 a text of 100 KB is shortened with Show all and then split into parts that join to it`() = syncTest {
        val text = buildString {
            var line = 0
            while (length < 102_400) append("line ${line++} árvíz \uD83D\uDE00 and some more words\n")
        }
        val view = thread(message("x", text = text))
        val start = parts(view).single()
        assertTrue(start.showAll)
        assertTrue(start.text.value.length <= 2_000)
        assertTrue(text.startsWith(start.text.value))

        model.showAll("x")
        until("all parts") { parts(state.thread!!).size > 1 }
        val all = parts(state.thread!!)
        assertEquals(text, state.thread!!.text("x"))
        assertTrue(all.all { it.text.value.length in 1..2_000 && !it.showAll })
    }

    @Test
    fun `AC6 parts break at a line, else at a space, never inside a surrogate pair`() = syncTest {
        val lines = ("w".repeat(99) + "\n").repeat(100)
        val words = "word ".repeat(2_000)
        val pairs = "x" + "\uD83D\uDE00".repeat(3_000)
        add("a", ONE, "Desk")
        one.put(message("l", text = lines, minute = 1), message("w", text = words, minute = 2), message("p", text = pairs, minute = 3))
        shown()
        until("the thread") { rows().size == 1 }
        open(rows().single().title)
        for (id in listOf("l", "w", "p")) model.showAll(id)
        until("all parts") { parts(state.thread!!).none { it.showAll } }
        val view = state.thread!!
        fun of(id: String) = parts(view).filter { it.message == id }.map { it.text.value }
        assertEquals(lines, view.text("l"))
        assertEquals(words, view.text("w"))
        assertEquals(pairs, view.text("p"))
        for (part in of("l").dropLast(1)) assertTrue("breaks at a line", part.endsWith("\n") || part.endsWith("w".repeat(99)))
        for (part in of("w").dropLast(1)) assertTrue("breaks at a space", part.endsWith(" ") || part.endsWith("word"))
        for (part in of("p")) {
            assertFalse(part.first().isLowSurrogate())
            assertFalse(part.last().isHighSurrogate())
        }
    }

    @Test
    fun `AC6 a short heading before a long paragraph is not shortened to the heading only`() = syncTest {
        val heading = "Summary\n\n"
        val text = heading + "word ".repeat(600)
        val view = thread(message("x", text = text))
        val start = parts(view).single()
        assertTrue(start.showAll)
        assertTrue(text.startsWith(start.text.value))
        assertTrue("characters shown: ${start.text.value.length}", start.text.value.length in 1_000..2_000)

        model.showAll("x")
        until("all parts") { parts(state.thread!!).size > 1 }
        assertEquals(text, state.thread!!.text("x"))
        assertTrue(parts(state.thread!!).all { it.text.value.length in 1..2_000 })
    }

    @Test
    fun `AC6 a thread of 500 messages is all there`() = syncTest {
        add("a", ONE, "Desk")
        one.putAll((1..500).map { message("m$it", minute = it) })
        shown()
        until("the thread", 30_000) { rows().size == 1 && rows().single().time == "2026-01-01 08:20" }
        pass(1_000)
        val view = open("Project C")
        assertEquals((1..500).map { "m$it" }, view.ids())
    }

    @Test
    fun `AC4 an open thread changes with the PC`() = syncTest {
        val view = thread(message("x", minute = 1, kind = "question"))
        assertNotNull(view.head("x"))
        one.put(message("y", minute = 2))
        until("the new message", 5_000) { state.thread!!.ids() == listOf("x", "y") }
    }
}
