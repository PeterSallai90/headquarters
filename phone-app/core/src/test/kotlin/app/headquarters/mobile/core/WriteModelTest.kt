package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SESSION = "Project C"
private const val ACCENTS = "  Árvíztűrő tükörfúrógép \uD83D\uDE00\n\"x\" <b>  "
private const val ASKING = "Waiting for your fingerprint..."
private const val SENDING = "Sending..."
private const val UNSURE = "Not sure it arrived. Check the thread before you send again."
private const val CANCELLED = "Cancelled. Nothing was sent."
private const val NO_ANSWER_WARNING = "The session waiting for it gets no answer."

private fun question(id: String, minute: Int = 1, text: String = "Shall I go on $id", session: String = SESSION) =
    message(id, session, text, minute = minute, kind = "question", choices = listOf("Yes", "No, later"))

private fun note(id: String = "n", minute: Int = 0, session: String = SESSION) =
    message(id, session, minute = minute)

private fun SyncRig.opened(vararg messages: Message, title: String = SESSION): PcId {
    val pc = add("a", ONE, "Desk", WRITE_CODE)
    one.put(*messages)
    shown()
    until("the thread row") { rows().any { it.title == title } }
    pass(1_000)
    open(title)
    until("the bottom field") { writes.state.value.compose != null }
    return pc
}

private val SyncRig.ui: WriteState get() = writes.state.value
private val SyncRig.field: Compose get() = checkNotNull(writes.state.value.compose) { "no bottom field" }

/** What the field says: the result of a write and why sending is blocked. */
private fun SyncRig.assertSays(vararg parts: String) {
    val said = listOfNotNull(field.result?.value, field.blocked?.value).joinToString(" | ")
    for (part in parts) assertTrue("\"$part\" is not in \"$said\"", part in said)
}

private fun SyncRig.type(text: String) {
    writes.type(text)
    settle()
}

private fun SyncRig.send() {
    writes.send()
    settle()
}

private fun SyncRig.choose(id: String, choice: String) {
    writes.choose(id, PrivateText(choice))
    settle()
}

private fun SyncRig.head(id: String) = state.thread!!.head(id)

private fun SyncRig.answers(id: String) =
    state.thread!!.items.filterIsInstance<ThreadItem.Answered>().filter { it.message == id }

/** The answers of [criteria 1 to 5] and the races of the technical plan of #138. */
class WriteModelTest {
    // ---- AC1 ----

    @Test
    fun `AC1 a choice tap sends it, and the question is answered only after the relay says so`() = syncTest {
        opened(question("q"))
        val window = CompletableDeferred<Unit>()
        val relay = CompletableDeferred<Unit>()
        vault.gate = window
        one.holdWrite = { relay }
        writes.choose("q", PrivateText("No, later"))
        assertEquals("set by the tap itself", ASKING, ui.busy)
        settle()
        assertTrue("nothing before the fingerprint", one.writes.isEmpty())
        assertTrue(head("q").question)
        window.complete(Unit)
        settle()
        assertEquals(SENDING, ui.busy)
        assertTrue("not shown as done before the answer", head("q").question)
        assertTrue(answers("q").isEmpty())
        relay.complete(Unit)
        // No time passes: the shown change comes from the 200, not from the next look at the relay.
        settle()
        val written = one.writes.single()
        assertEquals("answer", written.path)
        assertEquals(setOf("id", "text"), written.fields)
        assertEquals("q", written.field("id"))
        assertEquals("No, later", written.field("text"))
        assertTrue("answer gets the long time limit", written.slow)
        assertFalse(head("q").question)
        assertEquals("No, later", answers("q").single().text.value)
        assertEquals("Answered from the phone", answers("q").single().label)
        assertNull(ui.busy)
        assertEquals("Answer question", vault.opens.single().title)
    }

    @Test
    fun `AC1 with a cancelled fingerprint nothing is sent and the typed text stays`() = syncTest {
        opened(question("q"))
        type("half typed")
        for (answer in listOf(OpenResult.Cancelled, OpenResult.TooManyAttempts, OpenResult.Unavailable)) {
            vault.openAnswer = answer
            choose("q", "Yes")
            assertTrue(one.writes.isEmpty())
            assertEquals("half typed", field.text.value)
            assertTrue(head("q").question)
            assertNull(ui.busy)
        }
        vault.openAnswer = OpenResult.Cancelled
        send()
        assertSays(CANCELLED)
        assertEquals("half typed", field.text.value)
        assertTrue(one.writes.isEmpty())
    }

    @Test
    fun `AC1 a choice leaves the typed text, and Send clears it`() = syncTest {
        opened(question("q1", 1), question("q2", 2))
        type(ACCENTS)
        choose("q1", "Yes")
        assertEquals(ACCENTS, field.text.value)
        send()
        assertEquals("q2", one.writes.last().field("id"))
        assertEquals("unchanged, spaces kept", ACCENTS, one.writes.last().field("text"))
        assertEquals("", field.text.value)
    }

    // ---- AC2 ----

    @Test
    fun `AC2 answering an already answered question shows the first answer and keeps the text`() = syncTest {
        opened(note(), question("q"))
        type("my own answer")
        one.change("q") { it.with(state = "answered", answer = Answer(PrivateText("first words"), "voice", created(5))) }
        val asked = one.count("info")
        send()
        assertEquals(1, one.writes.size)
        assertEquals("the message is read again", asked + 1, one.count("info"))
        assertSays("Already answered", "Answered by voice", "first words")
        assertEquals("my own answer", field.text.value)
        assertFalse(field.canSend)
        send()
        assertEquals(1, one.writes.size)
    }

    @Test
    fun `AC2 answering a deleted question says so and keeps the text`() = syncTest {
        opened(note(), question("q"))
        type("my own answer")
        one.delete("q")
        send()
        assertEquals(1, one.writes.size)
        assertSays("This message was deleted")
        assertEquals("my own answer", field.text.value)
        assertFalse(field.canSend)
    }

    @Test
    fun `AC2 a message that turned into a notice takes no answer`() = syncTest {
        opened(note(), question("q"))
        type("my own answer")
        one.change("q") { note("q", 1) }
        send()
        assertSays("This message takes no answer.")
        assertEquals("my own answer", field.text.value)
    }

    @Test
    fun `AC2 a question answered elsewhere while typing stops sending with that reason`() = syncTest {
        opened(note(), question("q1", 1), question("q2", 2))
        type("for the second")
        assertEquals("q2", field.question)
        one.change("q2") { it.with(state = "answered", answer = Answer(PrivateText("done"), "machine", created(5))) }
        pass(1_000)
        assertEquals("the target does not change by itself", "q2", field.question)
        assertSays("Already answered", "Answered on the PC", "done")
        assertFalse(field.canSend)
        send()
        assertTrue(one.writes.isEmpty())
        assertEquals("for the second", field.text.value)
        writes.selectQuestion("q1")
        settle()
        assertTrue(field.canSend)
    }

    @Test
    fun `AC2 deleting the last message of a thread keeps the thread with the typed text open`() = syncTest {
        opened(question("q"))
        type("still here")
        one.delete("q")
        pass(2_000)
        assertNotNull(state.thread)
        assertTrue(state.screen is Screen.OpenThread)
        assertEquals("still here", field.text.value)
        assertSays("This message was deleted")
        assertFalse(field.canSend)
    }

    // ---- AC3 ----

    private fun outcome(reply: PostAnswer, says: String) = syncTest {
        opened(note(), question("q"))
        type("kept")
        one.failWrite = { reply }
        send()
        assertSays(says)
        assertEquals("kept", field.text.value)
        assertNull(ui.busy)
        pass(120_000)
        assertEquals("never repeated: $says", 1, one.writes.size)
        assertEquals(1, vault.opens.size)
    }

    @Test
    fun `AC3 each result of the relay shows its text and is not repeated`() {
        fun http(code: Int, body: String = """{"error":"x"}""") = PostAnswer.Http(code, body)
        fun failed(status: RelayStatus, sent: Boolean = false) = PostAnswer.Failed(status, sent)
        outcome(http(403), "Write code rejected")
        outcome(failed(RelayStatus.KeyRejected, sent = true), "key rejected. Nothing was sent.")
        outcome(failed(RelayStatus.Locked(10), sent = true), "locked, try again in 10 minutes. Nothing was sent.")
        outcome(failed(RelayStatus.Offline), "offline. Nothing was sent.")
        outcome(failed(RelayStatus.CertificateError), "certificate error. Nothing was sent.")
        outcome(http(503, """{"error":"busy"}"""), "PC is busy. Nothing was sent. Try again.")
        outcome(http(400), "The PC did not accept this text.")
        outcome(http(413), "The PC did not accept this text.")
        outcome(failed(RelayStatus.Offline, sent = true), UNSURE)
        outcome(failed(RelayStatus.NotARelay, sent = true), UNSURE)
        for (code in listOf(500, 502, 307)) outcome(http(code), UNSURE)
        outcome(http(200, "{}"), UNSURE)
        outcome(http(200, """{"id":"another"}"""), UNSURE)
        outcome(http(404, "<html></html>"), UNSURE)
    }

    @Test
    fun `AC3 a message that no longer exists on the PC is removed here`() = syncTest {
        opened(note(), question("q"))
        type("kept")
        one.removeSilently("q")
        send()
        assertSays("This message no longer exists on the PC")
        assertEquals("kept", field.text.value)
        assertEquals(listOf("n"), state.thread!!.ids())
    }

    @Test
    fun `AC3 an answer that arrived without a reply is Not sure, and the thread is read again`() = syncTest {
        opened(note(), question("q"))
        type("yes then")
        val dead = CompletableDeferred<Unit>()
        one.lostReply = { PostAnswer.Failed(RelayStatus.Offline, sent = true) }
        // The waiting poll hangs on a dead connection; only a new start gets through.
        one.hold = { if (it.path == "events" && it.wait > 0) dead else null }
        val asked = one.count("info")
        send()
        assertEquals(asked + 1, one.count("info"))
        assertFalse(head("q").question)
        assertSays(UNSURE)
        assertEquals("yes then", field.text.value)
    }

    @Test
    fun `AC3 an exception while sending counts as not sure`() = syncTest {
        opened(question("q"))
        type("kept")
        one.failWrite = { throw IllegalStateException("boom") }
        send()
        assertSays(UNSURE)
        assertEquals("kept", field.text.value)
        assertNull(ui.busy)
    }

    @Test
    fun `AC3 two writes ask for the fingerprint twice`() = syncTest {
        opened(question("q1", 1), question("q2", 2))
        choose("q1", "Yes")
        choose("q2", "Yes")
        assertEquals(2, vault.opens.size)
        assertEquals(listOf("q1", "q2"), one.writes.map { it.field("id") })
    }

    @Test
    fun `AC3 a double tap is one write, and fields are locked until it ends`() = syncTest {
        opened(question("q"))
        type("once")
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        writes.send()
        writes.send()
        writes.choose("q", PrivateText("Yes"))
        type("changed while asking")
        assertEquals("once", field.text.value)
        assertFalse(field.canSend)
        window.complete(Unit)
        settle()
        assertEquals(1, vault.opens.size)
        assertEquals("once", one.writes.single().field("text"))
    }

    // ---- AC4 ----

    @Test
    fun `AC4 an empty text or only spaces cannot be sent`() = syncTest {
        opened(question("q"))
        for (text in listOf("", "   ", " \n\t ")) {
            type(text)
            assertFalse("\"$text\"", field.canSend)
            send()
        }
        assertTrue(vault.opens.isEmpty())
        assertTrue(one.writes.isEmpty())
        type("a")
        assertTrue(field.canSend)
        assertNull(field.blocked)
    }

    @Test
    fun `AC4 the text field shows what was typed at once`() = syncTest {
        opened(question("q"))
        writes.type("a")
        assertEquals("a", field.text.value)
        writes.type("ab")
        assertEquals("ab", field.text.value)
    }

    @Test
    fun `AC4 a text of 102400 bytes of UTF-8 is sent and one byte more is too long`() = syncTest {
        opened(question("q"))
        val fits = listOf("a".repeat(102_400), "é".repeat(51_200), "\uD83D\uDE00".repeat(25_600))
        for (text in fits) {
            type(text)
            assertTrue(field.canSend)
            type(text + "a")
            assertFalse(field.canSend)
            assertSays("Too long")
        }
        send()
        assertTrue(one.writes.isEmpty())
        type(fits[2])
        send()
        assertEquals(fits[2], one.writes.single().field("text"))
    }

    @Test
    fun `AC4 a request body over 131072 bytes is too long, whatever the text size`() = syncTest {
        opened(question("q"))
        for (escaped in listOf("\n", "\"")) {
            // {"id":"q","text":""} is 20 bytes; each of these characters takes 2 in the body.
            val start = "a" + escaped.repeat(40_000)
            val fits = start + "a".repeat(131_072 - 20 - 80_001)
            type(fits)
            assertTrue(field.canSend)
            type(fits + "a")
            assertFalse(field.canSend)
            assertSays("Too long")
        }
        assertTrue(one.writes.isEmpty())
    }

    @Test
    fun `AC4 a huge paste is dropped, and Send stays disabled until the next edit`() = syncTest {
        opened(question("q"))
        type("before")
        type("x".repeat(131_073))
        assertEquals("before", field.text.value)
        assertFalse(field.canSend)
        assertSays("Too long")
        type("before!")
        assertTrue(field.canSend)
    }

    @Test
    fun `AC4 half a surrogate pair cannot be sent`() = syncTest {
        opened(question("q"))
        for (text in listOf("a\uD83D", "\uDE00b")) {
            type(text)
            assertFalse(field.canSend)
            assertSays("This text has a character that cannot be sent.")
        }
    }

    private fun newMessageTo(session: String, usable: Boolean) = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        one.put(note(session = session))
        shown()
        until("the row") { rows().isNotEmpty() }
        pass(1_000)
        model.openThread(rows().single().key)
        until("the field") { writes.state.value.compose != null }
        type("hello")
        assertEquals(usable, field.canSend)
        if (!usable) assertSays("This session name cannot be used.")
    }

    @Test
    fun `AC4 a session name of 200 characters is used, 201 or a control character is not`() {
        newMessageTo("s".repeat(200), usable = true)
        newMessageTo("s".repeat(201), usable = false)
        newMessageTo("a\u0001b", usable = false)
    }

    private fun blockedBy(status: RelayStatus, says: String) = syncTest {
        opened(question("q"))
        type("kept")
        one.fail = { ReadAnswer.Failed(status) }
        model.refresh()
        pass(1_000)
        assertFalse(says, field.canSend)
        assertSays(says)
        assertTrue(says, says in ui.buttonsBlocked.orEmpty())
        send()
        choose("q", "Yes")
        writes.askDelete("q")
        writes.confirmDelete()
        settle()
        assertTrue(one.writes.isEmpty())
        assertTrue(vault.opens.isEmpty())
        assertEquals("kept", field.text.value)
    }

    @Test
    fun `AC4 a PC that is offline, rejected or locked cannot be written to`() {
        blockedBy(RelayStatus.Offline, "offline")
        blockedBy(RelayStatus.KeyRejected, "key rejected")
        blockedBy(RelayStatus.Locked(10), "locked, try again in 10 minutes")
        blockedBy(RelayStatus.CertificateError, "certificate error")
        blockedBy(RelayStatus.NotARelay, "not a channel relay")
    }

    @Test
    fun `AC4 before the first answer of a PC sending is allowed`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        one.put(question("q"))
        shown()
        until("the row") { rows().isNotEmpty() }
        pass(1_000)
        one.hold = { CompletableDeferred() }
        shown()
        until("the cached row") { rows().isNotEmpty() }
        open(SESSION)
        until("the field") { writes.state.value.compose != null }
        type("early")
        assertTrue(field.canSend)
    }

    private fun withoutCode(lost: Boolean, says: String) = syncTest {
        val pc = add("a", ONE, "Desk", writeCode = null)
        if (lost) store.save(stored(pc).copy(writeCodeLost = true))
        one.put(question("q"))
        shown()
        until("the row") { rows().isNotEmpty() }
        pass(1_000)
        open(SESSION)
        until("the field") { writes.state.value.compose != null }
        type("hello")
        assertFalse(field.canSend)
        assertSays(says)
        assertEquals(says, ui.buttonsBlocked)
    }

    @Test
    fun `AC4 a PC without a write code, or whose code is lost, cannot be written to`() {
        withoutCode(lost = false, says = "No write code")
        withoutCode(lost = true, says = "Enter the write code again")
    }

    @Test
    fun `AC4 changed fingerprints send nothing and then ask for the write code again`() = syncTest {
        opened(question("q"))
        type("kept")
        vault.openAnswer = OpenResult.MustReenter
        send()
        pass(1_000)
        assertTrue(one.writes.isEmpty())
        assertEquals("kept", field.text.value)
        assertFalse(field.canSend)
        assertSays("Enter the write code again")
    }

    // ---- AC5 ----

    @Test
    fun `AC5 the answer goes only to the PC that owns the question`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        add("b", TWO, "Laptop", WRITE_CODE)
        one.put(question("q", 1))
        two.put(question("q", 2))
        shown()
        until("both rows") { rows().size == 2 }
        pass(1_000)
        model.openThread(row(SESSION, "Laptop").key)
        until("the field") { writes.state.value.compose != null }
        type("only there")
        send()
        assertTrue(one.writes.isEmpty())
        assertEquals("only there", two.writes.single().field("text"))
    }

    @Test
    fun `AC5 a PC that went off after its last poll says offline and keeps the text`() = syncTest {
        opened(question("q"))
        type("not lost")
        one.failWrite = { PostAnswer.Failed(RelayStatus.Offline, sent = false) }
        one.fail = { ReadAnswer.Failed(RelayStatus.Offline) }
        send()
        assertSays("offline")
        assertEquals("not lost", field.text.value)
    }

    // ---- targets and drafts ----

    @Test
    fun `screen flow the field says where the text goes`() = syncTest {
        opened(question("q1", 1, "First thing"), question("q2", 2, "Second thing"))
        assertEquals("q2", field.question)
        assertTrue(field.target.value, field.target.value.startsWith("Answer to: Second thing"))
        writes.selectQuestion("q1")
        settle()
        assertEquals("q1", field.question)
        assertTrue(field.target.value.startsWith("Answer to: First thing"))
        writes.sendAsNew()
        settle()
        assertNull(field.question)
        assertEquals("New message to $SESSION", field.target.value)
    }

    @Test
    fun `screen flow a long question is named by its start only`() = syncTest {
        opened(question("q", text = "Start of it " + "x".repeat(5_000)))
        assertTrue(field.target.value.startsWith("Answer to: Start of it"))
        assertTrue(field.target.value.length < 300)
    }

    @Test
    fun `screen flow without an open question the text goes as a new message`() = syncTest {
        opened(note())
        assertNull(field.question)
        assertEquals("New message to $SESSION", field.target.value)
        type("do this")
        send()
        val written = one.writes.single()
        assertEquals("message", written.path)
        assertEquals("do this", written.field("text"))
        assertEquals(SESSION, written.field("session"))
        assertTrue(written.slow)
        assertEquals("", field.text.value)
        assertEquals("Send message", vault.opens.single().title)
        assertEquals(listOf("n", "sent1"), state.thread!!.ids())
    }

    @Test
    fun `screen flow with an empty text the newest question is taken, with a text it stays`() = syncTest {
        opened(question("q1", 1))
        one.put(question("q2", 2))
        pass(1_000)
        assertEquals("q2", field.question)
        type("typing")
        one.put(question("q3", 3))
        pass(1_000)
        assertEquals("q2", field.question)
        type("")
        one.delete("q2")
        pass(1_000)
        assertEquals("q3", field.question)
    }

    @Test
    fun `screen flow each thread keeps its own text`() = syncTest {
        opened(question("a", 1), question("b", 2, session = "Other"))
        type("for C")
        model.back()
        until("the list") { state.thread == null }
        open("Other")
        until("its field") { writes.state.value.compose?.question == "b" }
        assertEquals("", field.text.value)
        type("for Other")
        model.back()
        until("the list") { state.thread == null }
        open(SESSION)
        until("the first field") { writes.state.value.compose?.question == "a" }
        assertEquals("for C", field.text.value)
    }

    // ---- delete ----

    @Test
    fun `delete asks first, warns for an open question and removes only after the answer`() = syncTest {
        opened(note(), question("q"))
        writes.askDelete("q")
        settle()
        assertEquals("q", ui.delete?.id)
        assertEquals(NO_ANSWER_WARNING, ui.delete?.warning)
        assertTrue(vault.opens.isEmpty())
        writes.cancelDelete()
        settle()
        assertNull(ui.delete)
        assertTrue(one.writes.isEmpty())

        val relay = CompletableDeferred<Unit>()
        one.holdWrite = { relay }
        writes.askDelete("q")
        writes.confirmDelete()
        settle()
        assertEquals(listOf("n", "q"), state.thread!!.ids())
        relay.complete(Unit)
        settle()
        val written = one.writes.single()
        assertEquals("delete", written.path)
        assertEquals(setOf("id"), written.fields)
        assertEquals("q", written.field("id"))
        assertEquals("Delete message", vault.opens.single().title)
        assertEquals(listOf("n"), state.thread!!.ids())
        assertNull(ui.delete)
    }

    @Test
    fun `delete of a notice has no warning, and a cancelled fingerprint keeps the message`() = syncTest {
        opened(note(), question("q"))
        writes.askDelete("n")
        settle()
        assertNull(ui.delete?.warning)
        vault.openAnswer = OpenResult.Cancelled
        writes.confirmDelete()
        settle()
        assertTrue(one.writes.isEmpty())
        assertEquals(listOf("n", "q"), state.thread!!.ids())
    }

    @Test
    fun `delete each message needs its own fingerprint`() = syncTest {
        opened(note("n1", 1), note("n2", 2), note("n3", 3))
        for (id in listOf("n1", "n2")) {
            writes.askDelete(id)
            writes.confirmDelete()
            settle()
        }
        assertEquals(2, vault.opens.size)
        assertEquals(listOf("n3"), state.thread!!.ids())
    }

    @Test
    fun `delete the question closes when the message goes`() = syncTest {
        opened(note("n1", 1), note("n2", 2))
        writes.askDelete("n1")
        settle()
        one.delete("n1")
        pass(1_000)
        assertNull(ui.delete)
        assertTrue(one.writes.isEmpty())
    }

    // ---- races ----

    private fun closedInTheWindow(says: String, edit: SyncRig.() -> Unit) = syncTest {
        opened(note(), question("q"))
        type("kept")
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        writes.send()
        settle()
        edit()
        pass(1_000)
        assertNull("the window is closed", ui.busy)
        assertSays(says)
        assertEquals("kept", field.text.value)
        window.complete(Unit)
        pass(1_000)
        assertTrue(one.writes.isEmpty())
    }

    @Test
    fun `race a question answered or deleted while the window is open closes it`() {
        closedInTheWindow("Already answered") {
            one.change("q") { it.with(state = "answered", answer = Answer(PrivateText("x"), "voice", created(3))) }
        }
        closedInTheWindow("This message was deleted") { one.delete("q") }
    }

    @Test
    fun `race a newer question while the window is open changes nothing`() = syncTest {
        opened(question("q1", 1))
        type("for the first")
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        writes.send()
        settle()
        one.put(question("q2", 2))
        pass(1_000)
        assertEquals("q1", field.question)
        window.complete(Unit)
        settle()
        assertEquals("q1", one.writes.single().field("id"))
    }

    @Test
    fun `race leaving the app in the window sends nothing and keeps the text`() = syncTest {
        opened(question("q"))
        type("kept")
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        writes.send()
        settle()
        writes.leave()
        settle()
        assertNull(ui.busy)
        assertSays(CANCELLED)
        window.complete(Unit)
        settle()
        assertTrue(one.writes.isEmpty())
        assertEquals("kept", field.text.value)
    }

    @Test
    fun `race leaving the app while sending lets the write end, and its result is shown`() = syncTest {
        opened(question("q"))
        type("on its way")
        val relay = CompletableDeferred<Unit>()
        one.holdWrite = { relay }
        send()
        writes.leave()
        model.hide()
        settle()
        assertEquals(SENDING, ui.busy)
        relay.complete(Unit)
        settle()
        model.show()
        pass(1_000)
        assertNull(ui.busy)
        assertEquals("", field.text.value)
        assertEquals("on its way", answers("q").single().text.value)
    }

    @Test
    fun `race the relay's change before its 200 is not overwritten`() = syncTest {
        opened(question("q"))
        type("from the phone")
        val reply = CompletableDeferred<Unit>()
        one.holdReply = { reply }
        send()
        pass(1_000)
        one.change("q") { it.with(answer = Answer(PrivateText("as the PC has it"), "phone", created(7))) }
        pass(1_000)
        reply.complete(Unit)
        settle()
        assertEquals("as the PC has it", answers("q").single().text.value)
        assertEquals("", field.text.value)
    }

    @Test
    fun `race a new message that the sync read before its 201 is listed once`() = syncTest {
        opened(note())
        type("once only")
        val reply = CompletableDeferred<Unit>()
        one.holdReply = { reply }
        send()
        pass(1_000)
        reply.complete(Unit)
        settle()
        assertEquals(1, state.thread!!.items.count { it is ThreadItem.Head && it.message == "sent1" })
    }
}
