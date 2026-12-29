package app.headquarters.mobile.core

import java.io.ByteArrayOutputStream
import java.io.PrintStream
import java.util.logging.Handler
import java.util.logging.LogRecord
import java.util.logging.Logger
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOT_SENT = "Not sent: "

private val SyncRig.form: NewMessageForm get() = checkNotNull(writes.state.value.form) { "no form" }
private val SyncRig.field: Compose get() = checkNotNull(writes.state.value.compose) { "no bottom field" }

private fun SyncRig.openForm() {
    model.openNewMessage()
    until("the form") { writes.state.value.form != null }
}

/** As "Remove PC" does it. */
private fun SyncRig.removePc(pc: PcId) {
    store.remove(pc)
    sync.forget(pc)
    // In the app the list is read on another thread, so the models see the PC gone before it is back.
    settle()
    sync.wake()
    pass(1_000)
}

/** As saving a PC with a new address does it. */
private fun SyncRig.changeAddress(pc: PcId, address: String = TWO) {
    store.update(pc) { it.copy(address = address) }
    sync.forget(pc)
    // In the app the list is read on another thread, so the models see the PC gone before it is back.
    settle()
    sync.wake()
    pass(1_000)
}

private fun SyncRig.addLater(id: String, address: String, name: String): PcId {
    val pc = add(id, address, name, WRITE_CODE)
    sync.wake()
    pass(1_000)
    return pc
}

/** Account and text are filled in, and a failed send left its result line. */
private fun SyncRig.fillForm(text: String = "typed for this PC") {
    writes.selectAccount("C")
    writes.type(text)
    settle()
    one.failWrite = { PostAnswer.Failed(RelayStatus.Offline, sent = false) }
    two.failWrite = one.failWrite
    writes.send()
    pass(1_000)
    assertTrue("no result line", form.result != null)
    one.failWrite = { null }
    two.failWrite = { null }
}

private fun SyncRig.assertFormEmpty() {
    assertEquals("", form.text.value)
    assertNull("account", form.account)
    assertNull("session", form.session)
    assertNull("result line", form.result)
}

/** Opens the thread of [title], types [text] and goes back to "Messages" unless [stay]. */
private fun SyncRig.typeIn(title: String, text: String, stay: Boolean = false) {
    open(title)
    until("the bottom field") { writes.state.value.compose != null }
    writes.type(text)
    settle()
    if (!stay) {
        model.back()
        settle()
    }
}

private fun SyncRig.deleteOnPc(vararg ids: String, on: ChannelFake = one) {
    ids.forEach(on::delete)
    pass(2_000)
}

private fun SyncRig.notSent(): List<ThreadRow> = rows().filter { it.preview.value.startsWith(NOT_SENT) }

/** One PC with the threads "Alpha" (one notice "a") and "Beta", which is newer. */
private fun SyncRig.twoThreads(vararg alpha: Message = arrayOf(message("a", "Alpha", minute = 1))): PcId {
    val pc = add("p", ONE, "Desk", WRITE_CODE)
    one.put(*alpha, message("b", "Beta", minute = 5))
    shown()
    until("two threads") { rows().size == 2 }
    pass(1_000)
    return pc
}

/** "Alpha" has typed text and no message any more; the list is shown. */
private fun SyncRig.draftWithoutMessages(text: String = "half an answer"): PcId {
    val pc = twoThreads()
    typeIn("Alpha", text)
    deleteOnPc("a")
    assertEquals(listOf("Alpha", "Beta"), rows().map { it.title })
    assertTrue(rows().first().preview.value.startsWith(NOT_SENT))
    return pc
}

private fun logged(block: () -> Unit): String {
    val bytes = ByteArrayOutputStream()
    val records = StringBuffer()
    val handler = object : Handler() {
        override fun publish(record: LogRecord) {
            records.append(record.message).append(record.parameters?.joinToString())
                .append(record.thrown?.stackTraceToString())
        }

        override fun flush() {}

        override fun close() {}
    }
    val out = System.out
    val err = System.err
    val stream = PrintStream(bytes, true)
    System.setOut(stream)
    System.setErr(stream)
    Logger.getLogger("").addHandler(handler)
    try {
        block()
    } finally {
        Logger.getLogger("").removeHandler(handler)
        System.setOut(out)
        System.setErr(err)
    }
    return bytes.toString() + records
}

/** The acceptance criteria of #152 that can be automated. */
class AnswerFixesTest {
    // ---- AC1: the form of a removed PC starts empty ----

    @Test
    fun `AC1 the only PC, not tapped, is removed and another added, and the form is empty`() = syncTest {
        val pc = add("a", ONE, "Desk", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        assertEquals(pc, form.pc)
        fillForm()
        model.back()
        settle()
        removePc(pc)
        val next = addLater("b", TWO, "Laptop")
        openForm()
        assertEquals(next, form.pc)
        assertFormEmpty()
    }

    @Test
    fun `AC1 a tapped PC among several is removed, and the form is empty`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        val tapped = add("b", TWO, "Laptop", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        writes.selectPc(tapped)
        fillForm()
        model.back()
        settle()
        removePc(tapped)
        addLater("c", TWO, "Third")
        openForm()
        assertFormEmpty()
    }

    @Test
    fun `AC1 a PC filled in from Sessions is removed, and the form is empty`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        val filled = add("b", TWO, "Laptop", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        writes.writeTo(filled, "C", "Beta")
        fillForm()
        model.back()
        settle()
        removePc(filled)
        addLater("c", TWO, "Third")
        openForm()
        assertFormEmpty()
    }

    @Test
    fun `AC1 account and session filled in without text go with their PC`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        val filled = add("b", TWO, "Laptop", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        writes.writeTo(filled, "P", "Beta")
        settle()
        model.back()
        settle()
        removePc(filled)
        openForm()
        assertFormEmpty()
    }

    @Test
    fun `AC1 after an address change the form is empty`() = syncTest {
        val pc = add("a", ONE, "Desk", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        fillForm()
        model.back()
        settle()
        changeAddress(pc)
        openForm()
        assertFormEmpty()
    }

    // ---- AC2: what stays ----

    @Test
    fun `AC2 removing a different PC keeps the text of the form`() = syncTest {
        val other = add("a", ONE, "Desk", WRITE_CODE)
        val tapped = add("b", TWO, "Laptop", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        writes.selectPc(tapped)
        fillForm("for the laptop")
        model.back()
        settle()
        removePc(other)
        openForm()
        assertEquals(tapped, form.pc)
        assertEquals("for the laptop", form.text.value)
        assertEquals("C", form.account)
        assertTrue(form.result != null)
    }

    @Test
    fun `AC2 text typed with no PC chosen stays when a PC is removed`() = syncTest {
        val first = add("a", ONE, "Desk", WRITE_CODE)
        add("b", TWO, "Laptop", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        assertNull(form.pc)
        writes.type("no PC yet")
        settle()
        model.back()
        settle()
        removePc(first)
        openForm()
        assertEquals("no PC yet", form.text.value)
    }

    // ---- AC5: the "Not sent" row ----

    private fun assertFirstRow(rig: SyncRig, title: String, text: String) = with(rig) {
        val first = rows().first()
        assertEquals(title, first.title)
        assertEquals("Desk", first.pcName)
        assertEquals("$NOT_SENT$text", first.preview.value)
        assertFalse(first.question)
        assertNull(state.emptyText)
    }

    @Test
    fun `AC5 the thread is listed first when its last message goes while the owner is in it`() = syncTest {
        twoThreads()
        typeIn("Alpha", "half an answer", stay = true)
        deleteOnPc("a")
        assertTrue(state.screen is Screen.OpenThread)
        model.back()
        settle()
        assertEquals(listOf("Alpha", "Beta"), rows().map { it.title })
        assertFirstRow(this, "Alpha", "half an answer")
    }

    @Test
    fun `AC5 the thread is listed first when its last message goes while the owner is on the list`() = syncTest {
        twoThreads()
        typeIn("Alpha", "half an answer")
        deleteOnPc("a")
        assertEquals(Screen.Messages, state.screen)
        assertEquals(listOf("Alpha", "Beta"), rows().map { it.title })
        assertFirstRow(this, "Alpha", "half an answer")
    }

    @Test
    fun `AC5 No messages is not shown while the only row is a Not sent row`() = syncTest {
        add("p", ONE, "Desk", WRITE_CODE)
        one.put(message("a", "Alpha"))
        shown()
        until("the row") { rows().size == 1 }
        pass(1_000)
        typeIn("Alpha", "kept")
        deleteOnPc("a")
        assertEquals(1, rows().size)
        assertFirstRow(this, "Alpha", "kept")
    }

    @Test
    fun `AC5 several Not sent rows are on top, ordered by title`() = syncTest {
        add("p", ONE, "Desk", WRITE_CODE)
        one.put(
            message("z", "Zulu", minute = 1),
            message("a", "Alpha", minute = 2),
            message("m", "Mike", minute = 3),
            message("n", "Newest", minute = 9),
        )
        shown()
        until("four threads") { rows().size == 4 }
        pass(1_000)
        for (title in listOf("Zulu", "Alpha", "Mike")) typeIn(title, "to $title")
        deleteOnPc("z", "a", "m")
        assertEquals(listOf("Alpha", "Mike", "Zulu", "Newest"), rows().map { it.title })
        assertEquals(3, notSent().size)
    }

    // ---- AC6: the row opens the thread ----

    @Test
    fun `AC6 the row opens the thread with the text, and Send goes to the same PC, session and account`() = syncTest {
        add("p", ONE, "Desk", WRITE_CODE)
        add("q", TWO, "Laptop", WRITE_CODE)
        one.put(message("a", "Alpha", account = "P"))
        shown()
        until("the row") { rows().size == 1 }
        pass(1_000)
        typeIn("Alpha", "still to be sent")
        deleteOnPc("a")
        assertEquals(1, notSent().size)
        open("Alpha")
        until("the bottom field") { writes.state.value.compose != null }
        assertEquals("still to be sent", field.text.value)
        assertTrue(field.canSend)
        writes.send()
        settle()
        val written = one.writes.single()
        assertEquals("message", written.path)
        assertEquals("Alpha", written.field("session"))
        assertEquals("P", written.field("account"))
        assertEquals("still to be sent", written.field("text"))
        assertTrue(two.writes.isEmpty())
    }

    @Test
    fun `AC6 an offline PC keeps the row and the text`() = syncTest {
        draftWithoutMessages("kept offline")
        one.fail = { ReadAnswer.Failed(RelayStatus.Offline) }
        model.refresh()
        pass(60_000)
        assertEquals("${NOT_SENT}kept offline", notSent().single().preview.value)
        open("Alpha")
        until("the bottom field") { writes.state.value.compose != null }
        assertEquals("kept offline", field.text.value)
        assertFalse(field.canSend)
    }

    // ---- AC7: when the row goes ----

    @Test
    fun `AC7 the row goes when the field is emptied`() = syncTest {
        draftWithoutMessages()
        typeIn("Alpha", "")
        model.back()
        settle()
        assertEquals(listOf("Beta"), rows().map { it.title })
    }

    @Test
    fun `AC7 the row goes when the field holds only spaces`() = syncTest {
        draftWithoutMessages()
        typeIn("Alpha", "  \n ")
        model.back()
        settle()
        assertEquals(listOf("Beta"), rows().map { it.title })
    }

    @Test
    fun `AC7 only spaces in a thread whose last message goes make no row`() = syncTest {
        twoThreads()
        typeIn("Alpha", "before")
        typeIn("Alpha", "   ")
        deleteOnPc("a")
        assertEquals(listOf("Beta"), rows().map { it.title })
    }

    @Test
    fun `AC7 after a successful send the thread is a normal row`() = syncTest {
        draftWithoutMessages("sent at last")
        open("Alpha")
        until("the bottom field") { writes.state.value.compose != null }
        writes.send()
        pass(2_000)
        model.back()
        settle()
        assertTrue(notSent().isEmpty())
        assertEquals("sent at last", row("Alpha").preview.value)
    }

    @Test
    fun `AC7 the row goes when its PC is removed`() = syncTest {
        val pc = draftWithoutMessages()
        removePc(pc)
        assertTrue(rows().isEmpty())
        addLater("p", ONE, "Desk")
        assertTrue(notSent().isEmpty())
    }

    @Test
    fun `AC7 the row goes when the address of its PC changes`() = syncTest {
        val pc = draftWithoutMessages()
        changeAddress(pc)
        assertTrue(notSent().isEmpty())
    }

    @Test
    fun `AC7 a new message in the thread makes it a normal row`() = syncTest {
        draftWithoutMessages()
        one.put(message("c", "Alpha", "back again", minute = 9))
        pass(2_000)
        assertEquals(listOf("Alpha", "Beta"), rows().map { it.title })
        assertEquals("back again", row("Alpha").preview.value)
        assertTrue(notSent().isEmpty())
        open("Alpha")
        until("the bottom field") { writes.state.value.compose != null }
        assertEquals("half an answer", field.text.value)
    }

    @Test
    fun `AC7 a text of 100 KB shows only its start`() = syncTest {
        val text = "start of a long text " + "x".repeat(100 * 1024)
        draftWithoutMessages(text)
        val shown = notSent().single().preview.value
        assertTrue(shown.startsWith("${NOT_SENT}start of a long text x"))
        assertTrue("${shown.length} characters", shown.length <= NOT_SENT.length + 200)
    }

    @Test
    fun `AC7 no typed text is in a log or in a toString of the Not sent row`() = syncTest {
        val words = "secret-words-Vn4Qd8"
        val texts = mutableListOf<String>()
        val log = logged {
            draftWithoutMessages("$words draft")
            texts += state.toString()
            texts += notSent().single().toString()
            texts += writes.state.value.toString()
            open("Alpha")
            until("the bottom field") { writes.state.value.compose != null }
            texts += state.toString()
            texts += writes.state.value.toString()
        }
        assertFalse(words in log)
        for (text in texts) assertFalse("typed text in $text", words in text)
    }

    // ---- AC8: a PC removed while the fingerprint window is open ----

    private fun removedInTheWindow(edit: SyncRig.(PcId) -> Unit) = syncTest {
        val pc = add("a", ONE, "Desk", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        writes.selectAccount("C")
        writes.type("never sent")
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        writes.send()
        settle()
        assertEquals(1, vault.opens.size)
        edit(pc)
        window.complete(Unit)
        pass(2_000)
        assertNull(writes.state.value.busy)
        assertTrue(one.writes.isEmpty())
        assertTrue(two.writes.isEmpty())
    }

    @Test
    fun `AC8 removing the PC of the form while the window is open sends nothing`() {
        removedInTheWindow { removePc(it) }
    }

    @Test
    fun `AC8 changing its address while the window is open sends nothing`() {
        removedInTheWindow { changeAddress(it) }
    }

    /**
     * The window closes and the PC goes before anything else has run: only the last look before the
     * request can still hold the message back (point 4).
     */
    private fun goneAtTheLastLook(inThread: Boolean, edit: SyncRig.(PcId) -> Unit) = syncTest {
        val pc = add("a", ONE, "Desk", WRITE_CODE)
        one.put(message("n", "Alpha"))
        shown()
        until("the row") { rows().size == 1 }
        pass(1_000)
        if (inThread) {
            typeIn("Alpha", "never sent", stay = true)
        } else {
            openForm()
            writes.selectAccount("C")
            writes.type("never sent")
        }
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        writes.send()
        settle()
        assertEquals(1, vault.opens.size)
        window.complete(Unit)
        edit(pc)
        assertTrue("a request was sent for a PC that is gone", one.writes.isEmpty())
        assertTrue(two.writes.isEmpty())
    }

    @Test
    fun `AC8 the last look sees that the PC of the form was removed`() {
        goneAtTheLastLook(inThread = false) {
            store.remove(it)
            sync.forget(it)
            settle()
        }
    }

    @Test
    fun `AC8 the last look sees that the address of the thread's PC changed`() {
        goneAtTheLastLook(inThread = true) {
            store.update(it) { pc -> pc.copy(address = TWO) }
            sync.forget(it)
            settle()
        }
    }
}
