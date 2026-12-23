package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ASKING = "Waiting for your fingerprint..."
private const val SENDING = "Sending..."
private const val FRESHENING = "Starting fresh..."
private const val STARTING_LINE = "Starting... A message you send now is picked up when it listens."
private const val FRESH_LINE =
    "Old session stopped. Starting a new one... A message you send now is picked up when it listens."
private const val STOPPED = "Stopped."
private const val CANCELLED = "Cancelled. Nothing was sent."
private const val UNSURE = "Not sure it worked. Check the list before you try again."
private const val NONE = "No sessions started from the phone."
private const val NOT_SET_UP = "Starting sessions is not set up on this PC."
private const val TOO_OLD = "This PC's channel is too old to start sessions."
private const val NOTHING_OFFERED = "This PC offers nothing to start."
private const val NOT_OFFERED = "This choice is no longer offered. Check and try again."
private const val LISTENING_ALREADY = "A session is already listening for this account on this PC."
private const val STARTING_ALREADY = "A session for this account is already starting."
private const val TOO_LATE = "Too late today: the PC shuts down at 23:59. No new sessions."
private const val ENDED = "This session has already ended, or cannot be stopped from the phone."
private const val FOLDER_MISSING = "The project folder is missing on the PC."
private const val LAUNCHER_FAILED = "The PC could not open the session."
private const val UPDATE_CHANNEL = "Update the channel on this PC to use Start fresh."
private const val NOT_FRESH = "Not started fresh. The running session was not stopped."
private const val NOT_STARTED = "The old session was stopped, but the new one did not start."
private const val NOTHING_NEW = "Nothing new was started."
private const val STOP_FAILED = "Could not stop the session. Nothing new was started."

private val SyncRig.ui: SessionsState get() = sessions.state.value

private fun SyncRig.block(pc: PcId) = ui.pcs.single { it.id == pc }

private fun SyncRig.row(pc: PcId, id: String) = block(pc).rows.single { it.id == id }

private fun SyncRig.ids(pc: PcId) = block(pc).rows.map { it.id }

private val SyncRig.form: StartForm get() = checkNotNull(ui.form) { "no start form" }

private val SyncRig.result: String get() = ui.result.orEmpty()

private val SyncRig.reads: Int get() = one.count("starter")

/** One PC with an offer, the app visible and "Sessions" open. */
private fun SyncRig.opened(offered: Starter? = offer(), code: String? = WRITE_CODE): PcId {
    val pc = add("a", ONE, "Desk", code)
    one.starter = offered
    shown()
    pass(1_000)
    model.openSessions()
    pass(100)
    return pc
}

private fun SyncRig.act(body: SessionsModel.() -> Unit) {
    sessions.body()
    settle()
}

/** "Start a session" with the given choice, not yet sent. */
private fun SyncRig.fill(project: String = STORY.id, account: String = "C", model: String? = null) {
    this.model.openStartSession()
    settle()
    act {
        selectProject(project)
        selectAccount(account)
        selectModel(model)
    }
}

private fun SyncRig.startIt() {
    fill()
    act { start() }
}

private fun SyncRig.stopIt(pc: PcId, id: String) {
    act { askStop(pc, id) }
    act { confirm() }
}

private fun SyncRig.freshIt(pc: PcId, id: String) {
    act { askStartFresh(pc, id) }
    act { confirm() }
}

private fun SyncRig.assertAllDisabled() {
    for (row in ui.pcs.flatMap { it.rows }) {
        assertFalse("Stop of ${row.id}", row.canStop)
        assertFalse("Start fresh of ${row.id}", row.canStartFresh)
    }
}

private fun http(code: Int, body: String) = PostAnswer.Http(code, body)

private fun refusal(code: Int, error: String, stopped: Boolean? = null, shutdown: String? = null): PostAnswer {
    val more = stopped?.let { ""","stopped":$it""" }.orEmpty() + shutdown?.let { ""","shutdown":"$it"""" }.orEmpty()
    return PostAnswer.Http(code, """{"error":"$error"$more}""")
}

/** The start and stop of a session and "Start fresh" (#139), against fake relays on virtual time. */
class SessionsModelTest {
    // ---- AC1: start ----

    @Test
    fun `AC1 Start sends exactly the choice to the chosen PC after one fingerprint`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        val laptop = add("b", TWO, "Laptop", WRITE_CODE)
        one.starter = offer()
        two.starter = offer()
        shown()
        pass(1_000)
        model.openSessions()
        pass(100)
        model.openStartSession()
        settle()
        assertEquals(setOf("Desk", "Laptop"), form.pcs.map { it.name.value }.toSet())
        assertFalse("nothing chosen yet", form.canStart)
        act {
            selectPc(laptop)
            selectProject(GAME.id)
            selectAccount("P")
            selectModel("example-model")
        }
        assertEquals(listOf("Example Story", "Example Game"), form.projects.map { it.name })
        assertEquals(listOf("C (company)", "P (personal)"), form.accounts.map { it.label })
        assertEquals(listOf("example-model"), form.models)
        assertTrue(form.canStart)
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        act { start() }
        assertEquals(ASKING, ui.busy)
        assertTrue("nothing before the fingerprint", two.writes.isEmpty())
        window.complete(Unit)
        settle()
        val written = two.writes.single()
        assertEquals("start", written.path)
        assertEquals(setOf("project", "account", "model"), written.fields)
        assertEquals(GAME.id, written.field("project"))
        assertEquals("P", written.field("account"))
        assertEquals("example-model", written.field("model"))
        assertEquals(WriteTime.Start, written.time)
        assertTrue(one.writes.isEmpty())
        assertEquals(1, vault.opens.size)
        assertEquals("Start session", vault.opens.single().title)
        assertEquals(STARTING_LINE, result)
        assertNull(ui.busy)
        assertEquals("back on Sessions", Screen.Sessions, state.screen)
    }

    @Test
    fun `AC1 with Default no model is sent, and the only PC is preselected`() = syncTest {
        val pc = opened()
        model.openStartSession()
        settle()
        assertEquals(pc, form.pc)
        fill()
        act { start() }
        assertEquals(setOf("project", "account"), one.writes.single().fields)
    }

    @Test
    fun `AC1 a cancelled or failed fingerprint sends nothing and the form stays`() = syncTest {
        opened()
        fill()
        for (answer in listOf(OpenResult.Cancelled, OpenResult.TooManyAttempts, OpenResult.Unavailable)) {
            vault.openAnswer = answer
            act { start() }
            assertTrue(one.writes.isEmpty())
            assertNull(ui.busy)
            assertEquals(Screen.StartSession, state.screen)
            assertEquals(STORY.id, form.project)
        }
        vault.openAnswer = OpenResult.Cancelled
        act { start() }
        assertEquals(CANCELLED, result)
    }

    @Test
    fun `AC1 the line Starting goes when the new session is in another state`() = syncTest {
        val pc = opened()
        startIt()
        assertEquals(STARTING_LINE, result)
        assertEquals(listOf("new1"), ids(pc))
        assertEquals("Starting...", row(pc, "new1").state)
        one.sessionState("new1", SessionState.Listening)
        pass(5_100)
        assertEquals("Listening. You can write to it.", row(pc, "new1").state)
        assertFalse(STARTING_LINE in result)
    }

    @Test
    fun `AC1 an owner who has left the form is not pulled back`() = syncTest {
        opened()
        val relay = CompletableDeferred<Unit>()
        one.holdWrite = { relay }
        startIt()
        model.back()
        settle()
        relay.complete(Unit)
        settle()
        assertEquals(Screen.Messages, state.screen)
    }

    // ---- AC2: stop ----

    @Test
    fun `AC2 Stop asks first, then one fingerprint, and sends the id to the owning PC`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        val laptop = add("b", TWO, "Laptop", WRITE_CODE)
        one.starter = offer(listOf(started("s1")))
        two.starter = offer(listOf(started("s2")))
        shown()
        pass(1_000)
        model.openSessions()
        pass(100)
        act { askStop(laptop, "s2") }
        assertEquals(
            "Stop this session? Its window on the PC closes; unsaved work in it can be lost.",
            ui.confirm?.value,
        )
        assertTrue(vault.opens.isEmpty())
        assertTrue(two.writes.isEmpty())
        act { confirm() }
        val written = two.writes.single()
        assertEquals("stop", written.path)
        assertEquals(setOf("id"), written.fields)
        assertEquals("s2", written.field("id"))
        assertTrue(one.writes.isEmpty())
        assertEquals(1, vault.opens.size)
        assertEquals("Stop session", vault.opens.single().title)
        assertEquals(STOPPED, result)
        assertNull(ui.confirm)
        assertEquals(emptyList<String>(), ids(laptop))
        assertEquals(NONE, block(laptop).empty)
    }

    @Test
    fun `AC2 Cancel and a cancelled fingerprint send nothing`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        act { askStop(pc, "s1") }
        act { cancel() }
        assertNull(ui.confirm)
        assertTrue(vault.opens.isEmpty())
        vault.openAnswer = OpenResult.Cancelled
        stopIt(pc, "s1")
        assertTrue(one.writes.isEmpty())
        assertEquals(CANCELLED, result)
        assertEquals(listOf("s1"), ids(pc))
    }

    @Test
    fun `AC2 a confirmed stop removes the session at once, before the next read`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        val late = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "starter") late else null }
        stopIt(pc, "s1")
        assertEquals(emptyList<String>(), ids(pc))
        late.complete(Unit)
    }

    // ---- AC3: the texts of Start and Stop ----

    /** @param exact false: a text of #114 or #138, which may have more words around it */
    private fun startSays(reply: PostAnswer, says: String, reload: Boolean = false, exact: Boolean = true) = syncTest {
        opened()
        fill()
        one.failWrite = { reply }
        val before = reads
        act { start() }
        if (exact) assertEquals(says, result) else assertTrue("\"$says\" is not in \"$result\"", says in result)
        assertNull(ui.busy)
        assertEquals("the form stays", Screen.StartSession, state.screen)
        if (reload) assertTrue("reloaded after $says", reads > before)
        pass(120_000)
        assertEquals("never repeated: $says", 1, one.writes.size)
        assertEquals(1, vault.opens.size)
    }

    @Test
    fun `AC3 each refusal of Start shows its text and is not repeated`() {
        startSays(refusal(502, "starter not set up"), NOT_SET_UP)
        startSays(refusal(400, "project not listed"), NOT_OFFERED, reload = true)
        startSays(refusal(409, "already listening"), LISTENING_ALREADY)
        startSays(refusal(409, "already starting"), STARTING_ALREADY)
        startSays(refusal(409, "after wrap-up time", shutdown = "23:59"), TOO_LATE)
        startSays(refusal(502, "project folder missing"), FOLDER_MISSING)
        startSays(refusal(502, "launcher failed"), LAUNCHER_FAILED)
        startSays(http(500, """{"error":"internal error"}"""), UNSURE, reload = true)
        // tailscale serve answers this by itself when the relay is stopped
        startSays(http(502, ""), UNSURE, reload = true)
        startSays(PostAnswer.Failed(RelayStatus.Offline, sent = true), UNSURE, reload = true)
    }

    @Test
    fun `AC3 rejected, locked, busy, offline and certificate use the known texts`() {
        startSays(http(403, """{"error":"forbidden"}"""), "Write code rejected", exact = false)
        startSays(PostAnswer.Failed(RelayStatus.KeyRejected, sent = true), "key rejected", exact = false)
        startSays(PostAnswer.Failed(RelayStatus.Locked(10), sent = true), "locked, try again in 10 minutes", exact = false)
        startSays(PostAnswer.Failed(RelayStatus.Offline), "offline", exact = false)
        startSays(PostAnswer.Failed(RelayStatus.CertificateError), "certificate error", exact = false)
        startSays(http(503, """{"error":"busy"}"""), "PC is busy. Nothing was sent. Try again.", exact = false)
    }

    private fun stopSays(reply: PostAnswer, says: String) = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        one.failWrite = { reply }
        val before = reads
        stopIt(pc, "s1")
        assertEquals(says, result)
        assertTrue("reloaded after $says", reads > before)
        pass(120_000)
        assertEquals("never repeated: $says", 1, one.writes.size)
    }

    @Test
    fun `AC3 each failure of Stop shows its text and is not repeated`() {
        stopSays(refusal(404, "not found"), ENDED)
        stopSays(http(500, """{"error":"internal error"}"""), UNSURE)
        stopSays(PostAnswer.Failed(RelayStatus.Offline, sent = true), UNSURE)
    }

    @Test
    fun `AC3 a second tap while a write runs sends nothing, and every button is disabled`() = syncTest {
        val pc = opened(offer(listOf(started("s1"), started("s2", GAME.id, "P"))))
        val relay = CompletableDeferred<Unit>()
        one.holdWrite = { relay }
        fill()
        act {
            start()
            start()
        }
        assertEquals(SENDING, ui.busy)
        assertFalse(form.canStart)
        assertAllDisabled()
        act { start() }
        act { askStop(pc, "s1") }
        act { confirm() }
        act { askStartFresh(pc, "s2") }
        act { confirm() }
        assertNull(ui.confirm)
        assertEquals(1, vault.opens.size)
        assertEquals(1, one.writes.size)
        relay.complete(Unit)
        settle()
        assertEquals(1, one.writes.size)
    }

    @Test
    fun `AC3 the read states of a PC have their texts`() {
        fun notice(offered: Starter?, text: String) = syncTest {
            val pc = opened(offered)
            assertEquals(text, block(pc).notice)
        }
        notice(offer(configured = false, projects = emptyList(), accounts = emptyList()), NOT_SET_UP)
        notice(null, TOO_OLD)
        notice(offer(projects = emptyList()), NOTHING_OFFERED)
        notice(offer(accounts = emptyList()), NOTHING_OFFERED)
    }

    @Test
    fun `AC3 without a usable write code the list is shown and the buttons are disabled with the reason`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))), code = null)
        assertEquals(listOf("s1"), ids(pc))
        assertEquals("No write code", block(pc).blocked)
        assertAllDisabled()
        fill()
        assertFalse(form.canStart)
        assertEquals("No write code", form.blocked)
        act { start() }
        assertTrue(vault.opens.isEmpty())
    }

    @Test
    fun `AC3 a lost write code must be entered again`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        vault.openAnswer = OpenResult.MustReenter
        stopIt(pc, "s1")
        pass(1_000)
        assertEquals("Enter the write code again", block(pc).blocked)
        assertAllDisabled()
        assertTrue(one.writes.isEmpty())
    }

    // ---- AC4: states and refresh ----

    @Test
    fun `AC4 the four states show their texts, with Open thread only when listening`() = syncTest {
        val pc = opened(
            offer(
                listOf(
                    started("a", state = SessionState.Starting),
                    started("b", account = "P", state = SessionState.Listening),
                    started("c", GAME.id, state = SessionState.NotListening),
                    started("d", GAME.id, "P", state = SessionState.Busy),
                ),
            ),
        )
        assertEquals(
            listOf(
                "Starting...",
                "Listening. You can write to it.",
                "Open on the PC, but not listening. It may be waiting at a question on the PC.",
                "Not listening right now. It may be working.",
            ),
            listOf("a", "b", "c", "d").map { row(pc, it).state },
        )
        assertEquals(listOf(false, true, false, false), listOf("a", "b", "c", "d").map { row(pc, it).canOpenThread })
        assertEquals("Example Story", row(pc, "a").project)
        assertEquals("P", row(pc, "d").account)
        assertEquals(listOf(false, true, true, true), listOf("a", "b", "c", "d").map { row(pc, it).canStartFresh })
        assertTrue(listOf("b", "c", "d").all { row(pc, it).canStop })
    }

    @Test
    fun `AC4 the list is read when the screen opens, with Refresh and not on its own`() = syncTest {
        opened(offer(listOf(started("s1"))))
        assertEquals(1, reads)
        pass(120_000)
        assertEquals(1, reads)
        act { refresh() }
        assertEquals(2, reads)
        model.back()
        pass(1_000)
        model.openSessions()
        pass(100)
        assertEquals(3, reads)
    }

    @Test
    fun `AC4 a session that is starting is refreshed every 5 seconds until it is not`() = syncTest {
        val pc = opened(offer(listOf(started("s1", state = SessionState.Starting))))
        val first = reads
        pass(4_000)
        assertEquals(first, reads)
        pass(1_100)
        assertEquals(first + 1, reads)
        pass(5_000)
        assertEquals(first + 2, reads)
        one.sessionState("s1", SessionState.Listening)
        pass(5_000)
        assertEquals("Listening. You can write to it.", row(pc, "s1").state)
        val done = reads
        pass(60_000)
        assertEquals(done, reads)
    }

    @Test
    fun `AC4 the timer stops when the screen or the app is left, and reading resumes on return`() = syncTest {
        opened(offer(listOf(started("s1", state = SessionState.Starting))))
        model.back()
        settle()
        var before = reads
        pass(60_000)
        assertEquals("another screen", before, reads)
        model.openSessions()
        pass(100)
        assertEquals(before + 1, reads)
        sessions.leave()
        model.hide()
        settle()
        before = reads
        pass(60_000)
        assertEquals("the app is not visible", before, reads)
        model.show()
        pass(1_000)
        assertTrue(reads > before)
    }

    @Test
    fun `AC4 the timer asks only the PC with a session that is starting`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        add("b", TWO, "Laptop", WRITE_CODE)
        one.starter = offer(listOf(started("s1", state = SessionState.Starting)))
        two.starter = offer(listOf(started("s2")))
        shown()
        pass(1_000)
        model.openSessions()
        pass(100)
        val other = two.count("starter")
        pass(30_000)
        assertTrue(reads >= 6)
        assertEquals(other, two.count("starter"))
    }

    // ---- AC5: two PCs ----

    private fun besideAWorkingPc(spoil: ChannelFake.() -> Unit, check: SyncRig.(PcId) -> Unit) = syncTest {
        val desk = add("a", ONE, "Desk", WRITE_CODE)
        val laptop = add("b", TWO, "Laptop", WRITE_CODE)
        one.starter = offer(listOf(started("s1")))
        two.starter = offer()
        two.spoil()
        shown()
        pass(1_000)
        model.openSessions()
        pass(100)
        assertEquals(listOf("s1"), ids(desk))
        assertNull(block(desk).notice)
        assertTrue(row(desk, "s1").canStop)
        check(laptop)
        stopIt(desk, "s1")
        assertEquals(STOPPED, result)
    }

    @Test
    fun `AC5 an offline PC does not hinder the other`() = besideAWorkingPc(
        { fail = { ReadAnswer.Failed(RelayStatus.Offline) } },
    ) { laptop ->
        assertTrue("offline" in block(laptop).notice.orEmpty())
        assertEquals("no request to a PC that is not connected", 0, two.count("starter"))
    }

    @Test
    fun `AC5 a PC that is not set up does not hinder the other`() = besideAWorkingPc(
        { starter = offer(configured = false, projects = emptyList(), accounts = emptyList()) },
    ) { laptop -> assertEquals(NOT_SET_UP, block(laptop).notice) }

    @Test
    fun `AC5 a PC with an old channel or with nothing offered does not hinder the other`() {
        besideAWorkingPc({ starter = null }) { assertEquals(TOO_OLD, block(it).notice) }
        besideAWorkingPc({ starter = offer(projects = emptyList()) }) { assertEquals(NOTHING_OFFERED, block(it).notice) }
    }

    @Test
    fun `AC5 an offline PC shows its last list marked old, with the buttons disabled`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        assertFalse(block(pc).old)
        one.fail = { ReadAnswer.Failed(RelayStatus.Offline) }
        pass(60_000)
        assertEquals(listOf("s1"), ids(pc))
        assertTrue(block(pc).old)
        assertAllDisabled()
        val asked = reads
        one.fail = { null }
        act { refresh() }
        pass(2_000)
        assertTrue("Refresh tries an offline PC again", reads > asked)
        assertFalse(block(pc).old)
        assertTrue(row(pc, "s1").canStop)
    }

    @Test
    fun `AC5 a relay that fails only for the starter is not asked in a loop, and the list stays`() {
        for (status in listOf(RelayStatus.NotARelay, RelayStatus.KeyRejected, RelayStatus.Locked(10))) {
            syncTest {
                val pc = opened(offer(listOf(started("s1"))))
                one.fail = { if (it.path == "starter") ReadAnswer.Failed(status) else null }
                act { refresh() }
                pass(2_000)
                val asked = reads
                pass(300_000)
                assertEquals("$status", asked, reads)
                assertEquals(listOf("s1"), ids(pc))
                assertTrue("$status", block(pc).old)
            }
        }
    }

    @Test
    fun `a read from before a write that answers late is not shown`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        val late = CompletableDeferred<Unit>()
        var held = false
        one.hold = { if (it.path == "starter" && !held) late.also { held = true } else null }
        act { refresh() }
        assertTrue("a read is under way", held)
        stopIt(pc, "s1")
        late.complete(Unit)
        settle()
        assertEquals(emptyList<String>(), ids(pc))
    }

    // ---- AC6: large data ----

    @Test
    fun `AC6 200 projects with long Hungarian names are all offered unchanged`() = syncTest {
        val names = (0 until 200).map { "Árvíztűrő tükörfúrógép ${"ő".repeat(30)} $it".take(60) }
        opened(offer(projects = names.mapIndexed { i, name -> StarterProject("p$i", name) }))
        model.openStartSession()
        settle()
        assertEquals(names, form.projects.map { it.name })
        act {
            selectProject("p199")
            selectAccount("C")
            start()
        }
        assertEquals("p199", one.writes.single().field("project"))
    }

    // ---- AC7: nothing private in toString ----

    @Test
    fun `AC7 no key, write code, address or PC name is in the state or a request`() = syncTest {
        val name = "Zephyr-Desk"
        val pc = add("a", ONE, name, WRITE_CODE)
        one.starter = offer(listOf(started("s1")))
        shown()
        pass(1_000)
        model.openSessions()
        pass(100)
        val texts = mutableListOf<String>()
        fun note() = texts.add(ui.toString())
        note()
        act { askStartFresh(pc, "s1") }
        assertTrue(name in ui.confirm!!.value)
        note()
        act { cancel() }
        fill()
        note()
        one.failWrite = { http(500, "$READ_KEY $WRITE_CODE $ONE $name") }
        act { start() }
        note()
        texts += listOf(
            WriteRequest.StartSession(STORY.id, "C", null),
            WriteRequest.StopSession("s1"),
            WriteRequest.StartFresh("s1"),
        ).map { it.toString() }
        for (secret in listOf(name, READ_KEY, WRITE_CODE, ONE.removePrefix("https://"))) {
            for (text in texts) assertFalse("$secret in $text", secret in text)
        }
    }

    // ---- AC10: Start fresh ----

    @Test
    fun `AC10 one confirmation with the text of the requirements, one fingerprint, one request`() = syncTest {
        val pc = opened(offer(listOf(started("s1", model = "example-model"))))
        act { askStartFresh(pc, "s1") }
        val asked = ui.confirm!!.value
        val expected = Regex(
            "Start fresh\\? This stops the session and starts a new one: Example Story, " +
                "account C( \\(company\\))?, model example-model, on Desk\\. " +
                "Its window on the PC closes; unsaved work in it can be lost\\.",
        )
        assertTrue(asked, expected.matches(asked))
        assertTrue(vault.opens.isEmpty())
        val window = CompletableDeferred<Unit>()
        val relay = CompletableDeferred<Unit>()
        vault.gate = window
        one.holdWrite = { relay }
        act { confirm() }
        assertEquals(ASKING, ui.busy)
        assertTrue(one.writes.isEmpty())
        window.complete(Unit)
        settle()
        assertEquals(FRESHENING, ui.busy)
        assertAllDisabled()
        model.openStartSession()
        settle()
        assertFalse(form.canStart)
        relay.complete(Unit)
        settle()
        val written = one.writes.single()
        assertEquals("start-fresh", written.path)
        assertEquals(setOf("id"), written.fields)
        assertEquals("s1", written.field("id"))
        assertEquals(WriteTime.StartFresh, written.time)
        assertEquals("Start fresh", vault.opens.single().title)
        assertEquals(FRESH_LINE, result)
        assertEquals(listOf("new1"), ids(pc))
    }

    @Test
    fun `AC10 a session started with Default is named Default, also one the app did not start`() = syncTest {
        val pc = opened(offer(listOf(started("from-another-phone", model = null))))
        act { askStartFresh(pc, "from-another-phone") }
        assertTrue(ui.confirm!!.value, "model Default, on Desk." in ui.confirm!!.value)
        act { confirm() }
        assertEquals("from-another-phone", one.writes.single().field("id"))
    }

    @Test
    fun `AC10 Cancel and a cancelled or failed fingerprint send nothing`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        act { askStartFresh(pc, "s1") }
        act { cancel() }
        assertNull(ui.confirm)
        assertTrue(vault.opens.isEmpty())
        for (answer in listOf(OpenResult.Cancelled, OpenResult.TooManyAttempts)) {
            vault.openAnswer = answer
            freshIt(pc, "s1")
            assertTrue(one.writes.isEmpty())
            assertEquals(listOf("s1"), ids(pc))
            assertNull(ui.busy)
        }
    }

    // ---- AC12, AC13: the results of Start fresh ----

    private fun freshSays(
        reply: PostAnswer,
        startsWith: String,
        reason: String = "",
        again: Boolean = false,
        stays: Boolean? = null,
    ) = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        one.failWrite = { reply }
        val before = reads
        freshIt(pc, "s1")
        assertTrue("\"$result\" does not start with \"$startsWith\"", result.startsWith(startsWith))
        assertTrue("\"$reason\" is not in \"$result\"", reason in result)
        assertEquals("Start again after \"$result\"", again, ui.startAgain)
        assertTrue("the list is reloaded after \"$result\"", reads > before)
        if (stays == true) assertEquals(listOf("s1"), ids(pc))
        pass(120_000)
        assertEquals("never repeated: $result", 1, one.writes.size)
        assertEquals(1, vault.opens.size)
    }

    @Test
    fun `AC12 a refusal before the stop says so with its reason, and the session is still listed`() {
        fun refused(code: Int, error: String, reason: String, shutdown: String? = null) =
            freshSays(refusal(code, error, false, shutdown), NOT_FRESH, reason, stays = true)
        refused(409, "after wrap-up time", TOO_LATE, "23:59")
        refused(502, "starter not set up", NOT_SET_UP)
        refused(400, "project not listed", NOT_OFFERED)
        refused(400, "account not on this PC", NOT_OFFERED)
        refused(400, "model not offered", NOT_OFFERED)
        refused(502, "project folder missing", FOLDER_MISSING)
        refused(409, "already listening", LISTENING_ALREADY)
    }

    @Test
    fun `AC13 an ended session, a failed stop and a failed start each have their text`() {
        freshSays(refusal(404, "not found", false), "$ENDED $NOTHING_NEW")
        freshSays(refusal(500, "not stopped", false), STOP_FAILED, stays = true)
        freshSays(refusal(502, "launcher failed", true), NOT_STARTED, LAUNCHER_FAILED, again = true)
        freshSays(refusal(409, "already listening", true), NOT_STARTED, LISTENING_ALREADY, again = true)
        freshSays(refusal(409, "already starting", true), NOT_STARTED, STARTING_ALREADY, again = true)
        freshSays(refusal(409, "after wrap-up time", true, "23:59"), NOT_STARTED, TOO_LATE, again = true)
        freshSays(refusal(500, "internal error", true), NOT_STARTED, LAUNCHER_FAILED, again = true)
    }

    @Test
    fun `AC13 an answer that does not say what happened is not sure`() {
        freshSays(PostAnswer.Failed(RelayStatus.Offline, sent = true), UNSURE)
        freshSays(http(500, """{"error":"internal error"}"""), UNSURE)
        freshSays(http(502, ""), UNSURE)
        freshSays(refusal(502, "launcher failed"), UNSURE)
    }

    @Test
    fun `AC13 the session whose stop was confirmed leaves the list at once`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        val late = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "starter") late else null }
        one.failWrite = { refusal(502, "launcher failed", true) }
        freshIt(pc, "s1")
        assertEquals(emptyList<String>(), ids(pc))
        late.complete(Unit)
    }

    @Test
    fun `AC13 Start again opens the form with the same choice and needs Start and a new fingerprint`() = syncTest {
        val pc = opened(offer(listOf(started("s1", GAME.id, "P", "example-model"))))
        one.failWrite = {
            one.endSession("s1")
            refusal(502, "launcher failed", true)
        }
        freshIt(pc, "s1")
        one.failWrite = { null }
        pass(1_000)
        act { startAgain() }
        assertEquals(Screen.StartSession, state.screen)
        assertEquals(pc, form.pc)
        assertEquals(GAME.id, form.project)
        assertEquals("P", form.account)
        assertEquals("example-model", form.model)
        pass(10_000)
        assertEquals("nothing is sent by itself", 1, one.writes.size)
        assertEquals(1, vault.opens.size)
        act { start() }
        assertEquals("start", one.writes.last().path)
        assertEquals(2, vault.opens.size)
    }

    @Test
    fun `AC13 Start again leaves a project that is no longer offered empty`() = syncTest {
        val pc = opened(offer(listOf(started("s1", GAME.id))))
        one.failWrite = {
            one.starter = offer(projects = listOf(STORY))
            refusal(502, "launcher failed", true)
        }
        freshIt(pc, "s1")
        pass(1_000)
        act { startAgain() }
        assertNull(form.project)
        assertFalse(form.canStart)
    }

    // ---- AC11, AC14: never twice ----

    @Test
    fun `AC14 a double tap on the button and on the confirmation gives one window and one request`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        act {
            askStartFresh(pc, "s1")
            askStartFresh(pc, "s1")
        }
        act {
            confirm()
            confirm()
        }
        act { askStartFresh(pc, "s1") }
        act { confirm() }
        window.complete(Unit)
        pass(1_000)
        assertEquals(1, vault.opens.size)
        assertEquals(1, one.writes.size)
    }

    @Test
    fun `AC14 a second Start fresh from a stale list starts nothing`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        one.endSession("s1") // replaced by another phone; this list does not know yet
        freshIt(pc, "s1")
        assertEquals("$ENDED $NOTHING_NEW", result)
        assertEquals(emptyList<String>(), ids(pc))
        assertTrue(one.starter!!.sessions.isEmpty())
    }

    @Test
    fun `AC11 a session that leaves the list during the fingerprint window is not sent`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        freshIt(pc, "s1")
        one.endSession("s1")
        act { refresh() }
        pass(1_000)
        window.complete(Unit)
        settle()
        assertTrue(one.writes.isEmpty())
        assertEquals("$ENDED $NOTHING_NEW", result)
    }

    @Test
    fun `leaving the app during the fingerprint window sends nothing, also after a new start`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        val window = CompletableDeferred<Unit>()
        vault.gate = window
        freshIt(pc, "s1")
        sessions.leave()
        model.hide()
        settle()
        window.complete(Unit)
        pass(1_000)
        assertTrue(one.writes.isEmpty())
        shown()
        model.openSessions()
        pass(120_000)
        assertTrue("nothing is stored to be sent later", one.writes.isEmpty())
    }

    // ---- AC15: an older relay ----

    @Test
    fun `AC15 without Start fresh support the button is disabled with its text, Stop and Start work`() = syncTest {
        val pc = opened(offer(listOf(started("s1")), startFresh = false))
        assertFalse(row(pc, "s1").canStartFresh)
        assertEquals(UPDATE_CHANNEL, row(pc, "s1").freshNote)
        act { askStartFresh(pc, "s1") }
        assertNull(ui.confirm)
        stopIt(pc, "s1")
        assertEquals(STOPPED, result)
        startIt()
        assertEquals(listOf("stop", "start"), one.writes.map { it.path })
    }

    // ---- section 3.8: Open thread ----

    @Test
    fun `Open thread opens the thread of the project and account`() = syncTest {
        val pc = add("a", ONE, "Desk", WRITE_CODE)
        one.starter = offer(listOf(started("s1")))
        one.put(message("m", "Example Story C"))
        shown()
        pass(1_000)
        model.openSessions()
        pass(100)
        act { openThread(pc, "s1") }
        pass(100)
        assertEquals(Screen.OpenThread(ThreadKey(pc, sessionKey("Example Story C"), null)), state.screen)
        assertNotNull(state.thread)
    }

    @Test
    fun `Open thread without a message opens New message with PC, account and session preset`() = syncTest {
        val pc = opened(offer(listOf(started("s1"))))
        act { openThread(pc, "s1") }
        pass(100)
        assertEquals(Screen.NewMessage, state.screen)
        val preset = writes.state.value.form!!
        assertEquals(pc, preset.pc)
        assertEquals("C", preset.account)
        assertEquals("Example Story C", preset.session)
        assertTrue(one.writes.isEmpty())
    }
}
