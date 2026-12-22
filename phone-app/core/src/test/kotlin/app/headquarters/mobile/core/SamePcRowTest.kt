package app.headquarters.mobile.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.job
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** The PC list and the sync work together. */
class SamePcRowTest {
    private fun SyncRig.pcList(test: TestScope): AppModel {
        shown()
        val scope = CoroutineScope(
            StandardTestDispatcher(test.testScheduler) + SupervisorJob(test.backgroundScope.coroutineContext.job),
        )
        val http = RelayHttp()
        val checker = StatusChecker(store, box, http) { now() }
        val vault = FakeVault()
        return AppModel(store, box, vault, checker, RelayWriter(store, box, vault, http) { now() }, scope, sync)
    }

    @Test
    fun `AC11 the second entry of one PC shows Same PC as the first`() = runTest {
        SyncRig(this).use { rig ->
            rig.add("a", ONE, "Desk")
            rig.add("b", TWO, "Desk 2")
            rig.two.machineId = rig.one.machineId
            val model = rig.pcList(this)
            rig.until("the note", 10_000) {
                model.state.value.pcs.map { it.note } == listOf("No write code", "No write code · Same PC as Desk")
            }
            assertEquals(2, model.state.value.pcs.size)
        }
    }

    @Test
    fun `AC11 a changed address discards the cache and the new one is read`() = runTest {
        SyncRig(this).use { rig ->
            val pc = rig.add("a", ONE, "Desk")
            rig.one.put(message("x", "Alpha"))
            rig.two.put(message("y", "Beta"))
            val model = rig.pcList(this)
            rig.until("the first messages") { rig.cached(pc) == listOf("x") }
            model.editPc(pc)
            model.input(Field.Address, TWO)
            model.save()
            rig.until("only the new messages", 30_000) {
                rig.rows().map { it.title } == listOf("Beta") && rig.cached(pc) == listOf("y")
            }
        }
    }

    @Test
    fun `AC2 a PC added while the app is visible is read at once`() = runTest {
        SyncRig(this).use { rig ->
            rig.one.put(message("x", "Alpha"))
            val model = rig.pcList(this)
            rig.settle()
            model.addPc()
            model.fill("Desk", ONE)
            rig.until("its messages", 5_000) { rig.rows().map { it.title } == listOf("Alpha") }
        }
    }
}
