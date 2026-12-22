package app.headquarters.mobile.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Test

/** The list's status check and a PC's message loop share their first request (technical plan 2.7). */
class SharedFirstRequestTest {
    /** How often a first request reached the PC. */
    private fun SyncRig.first() = one.count("info") + one.count("check")

    /** Starts the loop and the check while the first request of the one that came first is held. */
    private fun SyncRig.together(loopFirst: Boolean, answer: ReadAnswer.Failed?): PcId {
        val pc = add("a", ONE, "Desk")
        val gate = CompletableDeferred<Unit>()
        one.hold = { gate }
        one.fail = { answer }
        start()
        if (loopFirst) {
            model.show()
            settle()
            scope.launch { checker.checkAll(manual = false) }
        } else {
            scope.launch { checker.checkAll(manual = false) }
            settle()
            model.show()
        }
        settle()
        gate.complete(Unit)
        settle()
        return pc
    }

    private fun shared(status: RelayStatus, loopFirst: Boolean) = syncTest {
        val pc = together(loopFirst, ReadAnswer.Failed(status))
        assertEquals("$status, loop first: $loopFirst", 1, first())
        assertEquals(status, checker.statuses.value[pc])
        until("the notice") { state.notices == listOf("Desk: ${statusText(status)}") }
    }

    @Test
    fun `AC shared a rejected key costs one request, whoever comes first`() {
        shared(RelayStatus.KeyRejected, loopFirst = true)
        shared(RelayStatus.KeyRejected, loopFirst = false)
    }

    @Test
    fun `AC shared offline and locked cost one request, whoever comes first`() {
        for (loopFirst in listOf(true, false)) {
            shared(RelayStatus.Offline, loopFirst)
            shared(RelayStatus.Locked(10), loopFirst)
        }
    }

    private fun connected(loopFirst: Boolean) = syncTest {
        one.put(message("a1"))
        val pc = together(loopFirst, null)
        // With the check first, only its own request is counted: the loop may still ask who the PC is.
        assertEquals(1, if (loopFirst) first() else one.count("check"))
        assertEquals(RelayStatus.Connected, checker.statuses.value[pc])
        until("the loop goes on") { rows().size == 1 }
    }

    @Test
    fun `AC shared a connected answer is taken over and the loop goes on`() {
        connected(loopFirst = true)
        connected(loopFirst = false)
    }

    @Test
    fun `AC shared when an old relay tells nothing, the check sends its own`() = syncTest {
        one.machineId = null
        val pc = together(loopFirst = true, answer = null)
        assertEquals(1, one.count("info"))
        assertEquals(1, one.count("check"))
        assertEquals(RelayStatus.Connected, checker.statuses.value[pc])
    }

    @Test
    fun `AC shared when the first one is cancelled, the second sends its own`() = syncTest {
        val pc = add("a", ONE, "Desk")
        one.hold = { if (it.path == "info") CompletableDeferred() else null }
        shown()
        settle()
        scope.launch { checker.checkAll(manual = false) }
        settle()
        assertEquals("the check waits for the loop", 0, one.count("check"))
        model.hide()
        settle()
        assertEquals(1, one.count("check"))
        assertEquals(RelayStatus.Connected, checker.statuses.value[pc])
    }
}
