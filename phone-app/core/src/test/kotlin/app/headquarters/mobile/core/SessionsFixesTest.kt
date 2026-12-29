package app.headquarters.mobile.core

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val OFFLINE_LIST = "s1"

private val SyncRig.list: SessionsState get() = sessions.state.value

private fun SyncRig.pcBlock(pc: PcId) = list.pcs.single { it.id == pc }

private fun SyncRig.sessionIds(pc: PcId) = pcBlock(pc).rows.map { it.id }

private fun SyncRig.sessionRow(pc: PcId, id: String) = pcBlock(pc).rows.single { it.id == id }

private val SyncRig.listReads: Int get() = one.count("starter")

private fun SyncRig.run(body: SessionsModel.() -> Unit) {
    sessions.body()
    settle()
}

private fun SyncRig.onSessions() {
    shown()
    pass(1_000)
    model.openSessions()
    pass(100)
}

/** One PC with these sessions, the app visible and "Sessions" open. */
private fun SyncRig.desk(vararg sessions: StartedSession): PcId {
    val pc = add("a", ONE, "Desk", WRITE_CODE)
    one.starter = offer(sessions.toList())
    onSessions()
    return pc
}

private fun SyncRig.starting() = desk(started(OFFLINE_LIST, state = SessionState.Starting))

private fun SyncRig.fillStart() {
    model.openStartSession()
    settle()
    run {
        selectProject(STORY.id)
        selectAccount("C")
    }
}

/** Only the list read fails; the PC stays connected for everything else. */
private fun SyncRig.failList(status: RelayStatus = RelayStatus.Offline, relay: ChannelFake = one) {
    relay.fail = { if (it.path == "starter") ReadAnswer.Failed(status) else null }
}

private fun SyncRig.assertOldAndOff(pc: PcId) {
    assertTrue("the list is marked old", pcBlock(pc).old)
    for (row in pcBlock(pc).rows) {
        assertFalse("Stop of ${row.id}", row.canStop)
        assertFalse("Start fresh of ${row.id}", row.canStartFresh)
    }
}

/** The next read comes 5 seconds after the failed one, not before. */
private fun SyncRig.assertOneReadInFiveSeconds() {
    val before = listReads
    pass(4_000)
    assertEquals("read again too early", before, listReads)
    pass(1_100)
    assertEquals("not read again after 5 seconds", before + 1, listReads)
}

/** Small fixes in "Sessions" (#156), against fake relays on virtual time. */
class SessionsFixesTest {
    // ---- AC1: a failed read does not end the refresh ----

    @Test
    fun `AC1 one failed read of a starting session marks the list old and it is read again`() = syncTest {
        val pc = starting()
        failList()
        pass(5_000)
        assertOldAndOff(pc)
        assertEquals(listOf(OFFLINE_LIST), sessionIds(pc))
        one.fail = { null }
        one.sessionState(OFFLINE_LIST, SessionState.Listening)
        assertOneReadInFiveSeconds()
        assertFalse("old is gone after a read that works", pcBlock(pc).old)
        assertEquals("Listening. You can write to it.", sessionRow(pc, OFFLINE_LIST).state)
        assertTrue(sessionRow(pc, OFFLINE_LIST).canStop)
        assertTrue(sessionRow(pc, OFFLINE_LIST).canStartFresh)
    }

    @Test
    fun `AC1 several failed reads in a row are each followed by another after 5 seconds`() {
        val failures = listOf<(Read) -> ReadAnswer<Nothing>?>(
            { if (it.path == "starter") ReadAnswer.Failed(RelayStatus.Offline) else null },
            { if (it.path == "starter") ReadAnswer.Failed(RelayStatus.NotARelay) else null },
            { if (it.path == "starter") throw IOException("gap") else null },
        )
        for (failure in failures) {
            syncTest {
                val pc = starting()
                one.fail = failure
                pass(5_000)
                repeat(4) {
                    assertOldAndOff(pc)
                    assertOneReadInFiveSeconds()
                }
                one.fail = { null }
                assertOneReadInFiveSeconds()
                assertFalse(pcBlock(pc).old)
                assertEquals("Starting...", sessionRow(pc, OFFLINE_LIST).state)
                // Still starting, so the refresh goes on.
                assertOneReadInFiveSeconds()
            }
        }
    }

    @Test
    fun `AC1 a failed first read after Start is followed by another after 5 seconds`() = syncTest {
        val pc = desk()
        fillStart()
        failList()
        val before = listReads
        run { start() }
        assertEquals("the read after Start", before + 1, listReads)
        assertEquals(Screen.Sessions, state.screen)
        assertTrue(pcBlock(pc).old)
        one.fail = { null }
        assertOneReadInFiveSeconds()
        assertFalse(pcBlock(pc).old)
        assertEquals("Starting...", sessionRow(pc, "new1").state)
        one.sessionState("new1", SessionState.Listening)
        assertOneReadInFiveSeconds()
        assertEquals("Listening. You can write to it.", sessionRow(pc, "new1").state)
    }

    @Test
    fun `AC1 a failed first read after Start fresh is followed by another after 5 seconds`() = syncTest {
        val pc = desk(started(OFFLINE_LIST))
        failList()
        val before = listReads
        run { askStartFresh(pc, OFFLINE_LIST) }
        run { confirm() }
        assertEquals("the read after Start fresh", before + 1, listReads)
        assertTrue(pcBlock(pc).old)
        assertOneReadInFiveSeconds()
        assertOneReadInFiveSeconds()
        one.fail = { null }
        assertOneReadInFiveSeconds()
        assertFalse(pcBlock(pc).old)
        assertEquals(listOf("new1"), sessionIds(pc))
        assertEquals("Starting...", sessionRow(pc, "new1").state)
    }

    @Test
    fun `AC1 a long list is kept, marked old, and replaced by the next read that works`() = syncTest {
        val many = (0 until 200).map { started("s$it") } + started("new", state = SessionState.Starting)
        val pc = desk(*many.toTypedArray())
        failList()
        pass(5_000)
        assertEquals(201, sessionIds(pc).size)
        assertOldAndOff(pc)
        one.fail = { null }
        one.sessionState("new", SessionState.Listening)
        assertOneReadInFiveSeconds()
        assertFalse(pcBlock(pc).old)
        assertEquals("Listening. You can write to it.", sessionRow(pc, "new").state)
    }

    // ---- AC2: when nothing is sent, and when the refresh ends ----

    /** A starting session whose reads fail, with the retry under way. */
    private fun SyncRig.failing(): PcId {
        val pc = starting()
        failList()
        pass(5_000)
        assertOneReadInFiveSeconds()
        return pc
    }

    private fun SyncRig.assertNoMoreReads(why: String, millis: Long = 120_000) {
        val before = listReads
        pass(millis)
        assertEquals(why, before, listReads)
    }

    @Test
    fun `AC2 no read is sent after the screen is left`() = syncTest {
        failing()
        model.back()
        settle()
        assertNoMoreReads("another screen")
    }

    @Test
    fun `AC2 no read is sent after the app is hidden`() = syncTest {
        failing()
        sessions.leave()
        model.hide()
        settle()
        assertNoMoreReads("the app is not visible")
    }

    @Test
    fun `AC2 no read is sent after the screen is left following a failed read after Start`() = syncTest {
        desk()
        fillStart()
        failList()
        run { start() }
        assertOneReadInFiveSeconds()
        model.back()
        settle()
        assertNoMoreReads("another screen")
    }

    @Test
    fun `AC2 no read is sent to a PC that went offline`() = syncTest {
        val pc = failing()
        one.fail = { ReadAnswer.Failed(RelayStatus.Offline) }
        pass(60_000)
        assertNoMoreReads("the PC is offline")
        assertOldAndOff(pc)
    }

    @Test
    fun `AC2 no read is sent to a PC that rejected the key or is locked`() {
        for (status in listOf(RelayStatus.KeyRejected, RelayStatus.Locked(10))) {
            syncTest {
                failing()
                failList(status)
                val before = listReads
                pass(5_000)
                assertEquals("$status: the read that is refused", before + 1, listReads)
                // Shorter than the lock of 10 minutes.
                assertNoMoreReads("$status")
            }
        }
    }

    @Test
    fun `AC2 a failure on one PC does not stop or delay the refresh of another`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        val laptop = add("b", TWO, "Laptop", WRITE_CODE)
        one.starter = offer(listOf(started("s1", state = SessionState.Starting)))
        two.starter = offer(listOf(started("s2", state = SessionState.Starting)))
        onSessions()
        failList()
        pass(5_000)
        val desk = listReads
        val other = two.count("starter")
        pass(30_000)
        assertEquals("the failing PC is still read", desk + 6, listReads)
        assertEquals("the other PC is read every 5 seconds", other + 6, two.count("starter"))
        assertFalse(pcBlock(laptop).old)
    }

    @Test
    fun `AC2 a read that never answers on one PC does not delay the refresh of another`() = syncTest {
        add("a", ONE, "Desk", WRITE_CODE)
        add("b", TWO, "Laptop", WRITE_CODE)
        one.starter = offer(listOf(started("s1", state = SessionState.Starting)))
        two.starter = offer(listOf(started("s2", state = SessionState.Starting)))
        onSessions()
        val never = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "starter") never else null }
        pass(5_000)
        val other = two.count("starter")
        pass(30_000)
        assertEquals(other + 6, two.count("starter"))
    }

    @Test
    fun `AC2 the refresh ends once a read that works shows no starting session`() = syncTest {
        failing()
        one.fail = { null }
        one.sessionState(OFFLINE_LIST, SessionState.Listening)
        assertOneReadInFiveSeconds()
        assertNoMoreReads("nothing is starting")
    }

    @Test
    fun `AC2 the refresh ends when the just started session is not starting at the first read that works`() =
        syncTest {
            desk()
            fillStart()
            failList()
            run { start() }
            assertOneReadInFiveSeconds()
            one.sessionState("new1", SessionState.Listening)
            one.fail = { null }
            assertOneReadInFiveSeconds()
            assertNoMoreReads("nothing is starting")
        }

    @Test
    fun `AC2 a failed read with no session starting is not repeated by itself`() = syncTest {
        desk(started(OFFLINE_LIST))
        failList()
        run { refresh() }
        pass(2_000)
        assertNoMoreReads("nothing is starting")
    }

    // ---- AC3: Back returns to where the thread or "New message" came from ----

    private fun SyncRig.leaveAndReturn() {
        sessions.leave()
        model.hide()
        pass(60_000)
        model.show()
        pass(1_000)
    }

    private fun SyncRig.back(): Screen {
        model.back()
        pass(100)
        return state.screen
    }

    private fun SyncRig.withThread(): PcId {
        one.put(message("m", "Example Story C"))
        return desk(started(OFFLINE_LIST))
    }

    private fun SyncRig.openFromSessions(pc: PcId) {
        run { openThread(pc, OFFLINE_LIST) }
        pass(100)
    }

    @Test
    fun `AC3 Back from a thread opened from Sessions returns to Sessions, then to Messages`() = syncTest {
        val pc = withThread()
        openFromSessions(pc)
        assertTrue(state.screen is Screen.OpenThread)
        assertEquals(Screen.Sessions, back())
        assertEquals(listOf(OFFLINE_LIST), sessionIds(pc))
        assertEquals(Screen.Messages, back())
    }

    @Test
    fun `AC3 Back from New message opened from Sessions returns to Sessions, then to Messages`() = syncTest {
        val pc = desk(started(OFFLINE_LIST))
        openFromSessions(pc)
        assertEquals(Screen.NewMessage, state.screen)
        assertEquals(Screen.Sessions, back())
        assertEquals(Screen.Messages, back())
    }

    @Test
    fun `AC3 Back still returns to Sessions after the app was hidden and shown again`() {
        syncTest {
            val pc = withThread()
            openFromSessions(pc)
            leaveAndReturn()
            assertTrue(state.screen is Screen.OpenThread)
            assertEquals(Screen.Sessions, back())
            assertEquals(Screen.Messages, back())
        }
        syncTest {
            val pc = desk(started(OFFLINE_LIST))
            openFromSessions(pc)
            leaveAndReturn()
            assertEquals(Screen.NewMessage, state.screen)
            assertEquals(Screen.Sessions, back())
            assertEquals(Screen.Messages, back())
        }
    }

    @Test
    fun `AC3 Back from a thread or New message opened from Messages returns to Messages`() = syncTest {
        val pc = withThread()
        // A visit to "Sessions" before does not count.
        openFromSessions(pc)
        back()
        back()
        assertEquals(Screen.Messages, state.screen)
        open("Example Story C")
        assertEquals(Screen.Messages, back())
        model.openNewMessage()
        pass(100)
        assertEquals(Screen.NewMessage, state.screen)
        leaveAndReturn()
        assertEquals(Screen.Messages, back())
    }

    @Test
    fun `AC3 a thread opened from a notification after one from Sessions goes back to Messages`() = syncTest {
        val pc = withThread()
        openFromSessions(pc)
        model.openFromNotification(pc.value, "m")
        pass(100)
        assertTrue(state.screen is Screen.OpenThread)
        assertEquals(Screen.Messages, back())
    }

    // ---- AC4: "Start again" with a model that is gone ----

    private fun startAgainWithoutItsModel(models: List<String>, check: SyncRig.() -> Unit) = syncTest {
        val pc = desk(started(OFFLINE_LIST, model = "example-model"))
        one.failWrite = {
            one.endSession(OFFLINE_LIST)
            one.starter = offer(models = models)
            PostAnswer.Http(502, """{"error":"launcher failed","stopped":true}""")
        }
        run { askStartFresh(pc, OFFLINE_LIST) }
        run { confirm() }
        one.failWrite = { null }
        pass(1_000)
        assertTrue(list.startAgain)
        run { startAgain() }
        val form = checkNotNull(list.form)
        assertEquals(STORY.id, form.project)
        assertEquals("C", form.account)
        assertNull("the model is empty", form.model)
        assertFalse("and it is not Default", form.defaultModel)
        assertFalse(form.canStart)
        assertEquals("Choose a model.", form.blocked)
        run { start() }
        pass(1_000)
        assertEquals("nothing is sent without a model", 1, one.writes.size)
        assertEquals(1, vault.opens.size)
        check()
    }

    @Test
    fun `AC4 Start again with a model no longer offered waits until another model is chosen`() =
        startAgainWithoutItsModel(listOf("other-model")) {
            run { selectModel("other-model") }
            assertTrue(checkNotNull(list.form).canStart)
            run { start() }
            assertEquals("other-model", one.writes.last().field("model"))
        }

    @Test
    fun `AC4 Start again with no model offered at all can start after Default is chosen`() =
        startAgainWithoutItsModel(emptyList()) {
            run { selectModel(null) }
            assertTrue(checkNotNull(list.form).canStart)
            run { start() }
            assertEquals(setOf("project", "account"), one.writes.last().fields)
        }

    // ---- AC5: an answer from before the address or key was changed ----

    /**
     * A read is under way, then the stored PC changes. The models are not told, so only the check of the
     * answer itself keeps it off the screen.
     */
    private fun lateAnswerAfter(change: SyncRig.(Pc) -> Pc) = syncTest {
        val pc = desk(started(OFFLINE_LIST))
        one.starter = offer(listOf(started("from-before")))
        val late = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "starter") late else null }
        val before = listReads
        run { refresh() }
        assertEquals("a read is under way", before + 1, listReads)
        store.update(pc) { change(it) }
        late.complete(Unit)
        settle()
        assertEquals(listOf(OFFLINE_LIST), sessionIds(pc))
    }

    @Test
    fun `AC5 a list read that answers after the address was changed is not shown`() =
        lateAnswerAfter { it.copy(address = TWO) }

    @Test
    fun `AC5 a list read that answers after the key was changed is not shown`() =
        lateAnswerAfter { it.copy(readKey = box.seal(it.id, "another-read-key".encodeToByteArray())) }

    @Test
    fun `AC5 after a saved new address the late answer of the old one is not shown`() = syncTest {
        val pc = desk(started(OFFLINE_LIST))
        one.starter = offer(listOf(started("from-before")))
        two.starter = offer(listOf(started("from-after")))
        val late = CompletableDeferred<Unit>()
        one.hold = { if (it.path == "starter") late else null }
        run { refresh() }
        // As saving a PC with a new address does it.
        store.update(pc) { it.copy(address = TWO) }
        sync.forget(pc)
        settle()
        sync.wake()
        pass(1_000)
        assertEquals(listOf("from-after"), sessionIds(pc))
        late.complete(Unit)
        settle()
        assertEquals(listOf("from-after"), sessionIds(pc))
    }
}
