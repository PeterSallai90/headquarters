package app.headquarters.mobile.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SENT = "Sent."
private const val STORED = "Stored. Nobody is listening now."

private val SyncRig.form: NewMessageForm get() = checkNotNull(writes.state.value.form) { "no form" }

/** One PC, its presence read, and "New message" open. */
private fun SyncRig.formOpen(setUp: ChannelFake.() -> Unit = {}): PcId {
    val pc = add("a", ONE, "Desk", WRITE_CODE)
    one.setUp()
    shown()
    pass(1_000)
    openForm()
    return pc
}

private fun SyncRig.openForm() {
    model.openNewMessage()
    until("the form") { writes.state.value.form != null }
    assertEquals(Screen.NewMessage, state.screen)
}

private fun SyncRig.account(code: String) {
    writes.selectAccount(code)
    settle()
}

private fun SyncRig.typeAndSend(text: String) {
    writes.type(text)
    writes.send()
    settle()
}

/** The result shown with the thread that opens after sending. */
private fun SyncRig.sentResult(): String {
    until("the thread of the new message") { state.thread != null && writes.state.value.compose != null }
    return writes.state.value.compose!!.result!!.value
}

/** "New message" (criterion 6) and the target of a new message in a thread. */
class NewMessageTest {
    @Test
    fun `AC6 one stored PC is preselected, of two none`() = syncTest {
        val pc = formOpen()
        assertEquals(listOf(FormPc(pc, "Desk")), form.pcs)
        assertEquals(pc, form.pc)
        model.back()
        settle()
        add("b", TWO, "Laptop", WRITE_CODE)
        shown()
        pass(1_000)
        openForm()
        assertEquals(listOf("Desk", "Laptop"), form.pcs.map { it.name })
        assertNull(form.pc)
    }

    @Test
    fun `AC6 the accounts C, P and L show who listens`() = syncTest {
        formOpen {
            listeners = listOf("Alpha", "Beta")
            listenerAccounts["Beta"] = "P"
        }
        assertEquals(listOf("C", "P", "L"), form.accounts.map { it.code })
        assertEquals(
            listOf("C (company)", "P (personal)", "L (local model)"),
            form.accounts.map { it.label },
        )
        assertEquals(listOf<Boolean?>(true, true, false), form.accounts.map { it.listening })
        assertNull("the account must be chosen", form.account)
        writes.type("hello")
        assertFalse(form.canSend)
        account("C")
        assertTrue(form.canSend)
    }

    @Test
    fun `AC6 the sessions of the chosen account, one is preselected`() = syncTest {
        formOpen {
            listeners = listOf("Alpha", "Beta", "Gamma")
            listenerAccounts["Beta"] = "P"
            listenerAccounts["Gamma"] = "C"
        }
        account("P")
        assertEquals(listOf("Beta"), form.sessions)
        assertEquals("Beta", form.session)
        account("C")
        assertEquals(listOf("Alpha", "Gamma"), form.sessions)
        assertNull("Any session", form.session)
        account("L")
        assertTrue(form.sessions.isEmpty())
        assertNull(form.session)
    }

    @Test
    fun `AC6 the preselection follows presence only until the owner types`() = syncTest {
        formOpen { listeners = emptyList() }
        account("C")
        assertNull(form.session)
        one.listeners = listOf("Alpha")
        pass(30_000)
        assertEquals("Alpha", form.session)
        writes.type("x")
        one.listeners = listOf("Beta")
        pass(30_000)
        assertEquals("Alpha", form.session)
    }

    @Test
    fun `AC6 the chosen session and account are sent, and the new thread opens`() = syncTest {
        formOpen { listeners = listOf("Alpha") }
        account("C")
        typeAndSend("  Árvíz \uD83D\uDE00  ")
        val written = one.writes.single()
        assertEquals("message", written.path)
        assertEquals(setOf("text", "session", "account"), written.fields)
        assertEquals("Alpha", written.field("session"))
        assertEquals("C", written.field("account"))
        assertEquals("  Árvíz \uD83D\uDE00  ", written.field("text"))
        assertTrue(written.slow)
        assertEquals("Send message", vault.opens.single().title)
        assertEquals(SENT, sentResult())
        assertEquals("Alpha", state.thread!!.title)
        assertEquals(listOf("sent1"), state.thread!!.ids())
        model.back()
        settle()
        openForm()
        assertEquals("", form.text.value)
    }

    @Test
    fun `AC6 Any session leaves the session out`() = syncTest {
        formOpen { listeners = listOf("Alpha", "Beta") }
        account("C")
        typeAndSend("to anyone")
        assertEquals(setOf("text", "account"), one.writes.single().fields)
        assertEquals(SENT, sentResult())
    }

    private fun result(session: String?, setUp: ChannelFake.() -> Unit, expected: String) = syncTest {
        formOpen(setUp)
        account("C")
        if (session != null) {
            writes.selectSession(session)
            settle()
        }
        typeAndSend("hello")
        assertEquals(1, one.writes.size)
        assertEquals(expected, sentResult())
    }

    @Test
    fun `AC6 Stored, nobody is listening, only when no listener would take it`() {
        result(null, { listeners = emptyList() }, STORED)
        result(null, { listeners = listOf("Beta"); listenerAccounts["Beta"] = "P" }, STORED)
        result(null, { listeners = listOf("Beta"); listenerAccounts["Beta"] = null }, SENT)
        // A listener without a name is only seen in the state of its account.
        result(null, { accountStates = mapOf("C" to true) }, SENT)
    }

    @Test
    fun `AC6 the message can still be sent when nobody listens`() = syncTest {
        formOpen { listeners = emptyList() }
        account("L")
        writes.type("later")
        assertTrue(form.canSend)
    }

    @Test
    fun `AC6 a relay without presence shows no dots and still sends`() = syncTest {
        formOpen { listeners = null }
        assertEquals(listOf<Boolean?>(null, null, null), form.accounts.map { it.listening })
        account("C")
        assertTrue(form.sessions.isEmpty())
        typeAndSend("hello")
        assertEquals(setOf("text", "account"), one.writes.single().fields)
        assertEquals(SENT, sentResult())
    }

    @Test
    fun `AC6 a failed send stays on the form with the text`() = syncTest {
        formOpen { listeners = listOf("Alpha") }
        account("C")
        one.failWrite = { PostAnswer.Failed(RelayStatus.Offline, sent = false) }
        typeAndSend("kept")
        assertEquals(Screen.NewMessage, state.screen)
        assertEquals("offline. Nothing was sent.", form.result?.value)
        assertEquals("kept", form.text.value)
    }

    @Test
    fun `AC4 the form is disabled for an empty or too long text`() = syncTest {
        formOpen { listeners = listOf("Alpha") }
        account("C")
        writes.type("   ")
        assertFalse(form.canSend)
        writes.type("a".repeat(102_401))
        assertFalse(form.canSend)
        assertEquals("Too long", form.blocked?.value)
        writes.send()
        settle()
        assertTrue(one.writes.isEmpty())
    }

    private fun inThread(
        written: String,
        account: String?,
        listeners: List<String>,
        listenerAccount: String?,
        session: String?,
        sentAccount: String?,
    ) = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        one.listeners = listeners
        listeners.forEach { one.listenerAccounts[it] = listenerAccount }
        one.put(message("n", written, account = account))
        shown()
        until("the row") { rows().isNotEmpty() }
        pass(1_000)
        model.openThread(rows().single().key)
        until("the field") { writes.state.value.compose != null }
        typeAndSend("next task")
        val sent = one.writes.single()
        assertEquals(session, sent.field("session"))
        assertEquals(sentAccount, sent.field("account"))
        assertEquals(session != null, "session" in sent.fields)
        assertEquals(sentAccount != null, "account" in sent.fields)
    }

    @Test
    fun `screen flow a new message in a thread takes the name and account of its session`() {
        // The listener's account comes first, then the newest message's, else none.
        inThread("Project   C", "C", listOf("project c"), "P", "Project C", "P")
        inThread("Project C", "C", emptyList(), null, "Project C", "C")
        inThread("Project C", null, emptyList(), null, "Project C", null)
        // "Any session" uses the account of its thread.
        inThread("", "L", emptyList(), null, null, "L")
        inThread("", null, emptyList(), null, null, null)
    }
}
