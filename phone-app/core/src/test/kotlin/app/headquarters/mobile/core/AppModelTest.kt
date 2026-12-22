package app.headquarters.mobile.core

import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ADDRESS = "https://machine.tailnet.ts.net"
private const val NEW_KEY = "another-key-Wb3nMk6PqR1sTz8D"

class AppModelTest {
    private val rig = Rig()
    private val relay = FakeRelay { request ->
        if (request.method == "POST") acceptedReply() else connectedReply()
    }

    @After
    fun close() {
        relay.close()
        val crashes = rig.crashes.toList()
        rig.close()
        assertTrue("work of the screen model crashed: $crashes", crashes.isEmpty())
    }

    private suspend fun opened(): AppModel = rig.model().also { model ->
        model.open()
        model.await("the list") { it.pcs.isNotEmpty() || it.emptyText != null }
    }

    private suspend fun AppModel.added(name: String, address: String = relay.address, writeCode: String = "") {
        addPc()
        await("the Add PC screen") { it.editor != null }
        fill(name, address, writeCode = writeCode)
        await("$name in the list") { s -> s.editor == null && s.pcs.any { it.name == name } }
    }

    private suspend fun AppModel.edit(id: PcId): Editor {
        editPc(id)
        return await("the PC screen") { it.editor?.id == id }.editor!!
    }

    private suspend fun AppModel.result(): String {
        checkWriteCode()
        return await("a result") { it.editor?.result != null }.editor!!.result!!
    }

    private fun only() = PcStore(rig.file).load().pcs.single()

    @Test
    fun `AC3 with no PCs the app shows No PCs yet`() = test {
        val state = opened().state.value
        assertEquals("No PCs yet", state.emptyText)
        assertTrue(state.pcs.isEmpty())
        assertNull(state.message)
        assertNull(state.editor)
    }

    @Test
    fun `AC3 Add PC opens empty fields, and Cancel saves nothing`() = test {
        val model = opened()
        model.addPc()
        val editor = model.await("the Add PC screen") { it.editor != null }.editor!!
        assertEquals(Editor(id = null), editor)
        model.input(Field.Name, "Desk")
        model.close()
        model.await("the list") { it.editor == null }
        assertTrue(PcStore(rig.file).load().pcs.isEmpty())
    }

    @Test
    fun `AC3 two PCs can be added and are there after a restart`() = test {
        val model = opened()
        model.added("Desk", writeCode = WRITE_CODE)
        model.added("Laptop", ADDRESS)
        assertEquals(listOf("Desk", "Laptop"), model.state.value.pcs.map { it.name })
        assertNull(model.state.value.emptyText)
        val restarted = opened()
        assertEquals(listOf("Desk", "Laptop"), restarted.state.value.pcs.map { it.name })
        val stored = PcStore(rig.file).load().pcs
        assertNotEquals(stored[0].id, stored[1].id)
        assertNotNull(stored[0].writeCode)
        assertNull(stored[1].writeCode)
    }

    @Test
    fun `AC3 a PC without a write code shows No write code`() = test {
        val model = opened()
        model.added("Desk")
        model.added("Laptop", writeCode = WRITE_CODE)
        val rows = model.state.value.pcs.associateBy { it.name }
        assertEquals("No write code", rows.getValue("Desk").note)
        assertNotEquals("No write code", rows.getValue("Laptop").note)
        assertEquals("only the PC with a code asks", 1, rig.vault.seals.size)
    }

    @Test
    fun `AC3 editing changes name and address and keeps the stored keys`() = test {
        val id = rig.add("a", ADDRESS, name = "Desk")
        val before = rig.stored(id)
        val model = opened()
        val editor = model.edit(id)
        assertEquals("Desk", editor.name)
        assertEquals(ADDRESS, editor.address)
        model.input(Field.Name, "Office")
        model.input(Field.Address, "$ADDRESS:8443")
        model.save()
        model.await("the new name") { s -> s.editor == null && s.pcs.single().name == "Office" }
        val after = rig.stored(id)
        assertEquals("$ADDRESS:8443", after.address)
        assertArrayEquals(before.readKey.ct, after.readKey.ct)
        assertArrayEquals(before.writeCode!!.ct, after.writeCode!!.ct)
        assertEquals("no fingerprint for this", 0, rig.vault.seals.size + rig.vault.opens.size)
    }

    @Test
    fun `AC3 a new read key or write code replaces only that key`() = test {
        val id = rig.add("a", ADDRESS, name = "Desk")
        val model = opened()
        val before = rig.stored(id)
        model.edit(id)
        model.input(Field.ReadKey, NEW_KEY)
        model.save()
        model.await("the list") { it.editor == null }
        assertFalse(before.readKey.ct.contentEquals(rig.stored(id).readKey.ct))
        assertArrayEquals(before.writeCode!!.ct, rig.stored(id).writeCode!!.ct)
        model.edit(id)
        model.input(Field.WriteCode, NEW_KEY.reversed())
        model.save()
        model.await("the list") { it.editor == null }
        assertEquals(1, rig.vault.seals.size)
        assertFalse(before.writeCode!!.ct.contentEquals(rig.stored(id).writeCode!!.ct))
    }

    @Test
    fun `AC3 a cancelled fingerprint keeps the old write code`() = test {
        val id = rig.add("a", ADDRESS)
        val before = rig.stored(id).writeCode!!.ct
        val model = opened()
        model.edit(id)
        rig.vault.sealAnswer = SealResult.Cancelled
        model.input(Field.WriteCode, NEW_KEY)
        model.save()
        until("the prompt") { rig.vault.seals.size == 1 }
        delay(300)
        assertArrayEquals(before, rig.stored(id).writeCode!!.ct)
    }

    @Test
    fun `AC3 Remove PC asks first, and cancelling keeps the PC`() = test {
        val id = rig.add("a", ADDRESS)
        val model = opened()
        model.edit(id)
        model.remove()
        model.await("the question") { it.editor?.confirmRemove == true }
        assertEquals(1, PcStore(rig.file).load().pcs.size)
        assertTrue(rig.vault.deleted.isEmpty())
        model.cancelRemove()
        model.await("the question to close") { it.editor?.confirmRemove == false }
        assertEquals(1, PcStore(rig.file).load().pcs.size)
    }

    @Test
    fun `AC3 confirming removes the PC and deletes its secrets`() = test {
        val id = rig.add("first-pc", ADDRESS, name = "Desk")
        val cached = rig.cacheFile(id).apply { parentFile!!.mkdirs(); writeText("cached messages") }
        val model = opened()
        model.edit(id)
        model.remove()
        model.confirmRemove()
        model.await("the empty list") { it.editor == null && it.pcs.isEmpty() }
        until("the cache file to be deleted") { !cached.exists() }
        assertEquals("No PCs yet", model.state.value.emptyText)
        assertEquals(listOf(id), rig.vault.deleted.toList())
        assertFalse("first-pc" in rig.file.readText())
    }

    @Test
    fun `AC3 a hundred PCs are listed`() = test {
        repeat(100) { rig.add("id-$it", relay.address) }
        val model = opened()
        model.await("all connected") { s -> s.pcs.size == 100 && s.pcs.all { it.status == "connected" } }
    }

    @Test
    fun `AC3 a damaged list is reported and does not crash`() = test {
        rig.file.writeText("not json")
        val model = rig.model()
        model.open()
        val state = model.await("the message") { it.message != null }
        assertTrue(state.message!!.isNotBlank())
        assertTrue(state.pcs.isEmpty())
    }

    @Test
    fun `AC4 refused input shows messages at the fields and saves nothing`() = test {
        rig.add("a", ADDRESS, name = "Desk")
        val model = opened()
        model.addPc()
        model.await("the Add PC screen") { it.editor != null }
        model.fill("desk", "http://machine.tailnet.ts.net", "short", "also short")
        val editor = model.await("the errors") { it.editor?.errors?.isNotEmpty() == true }.editor!!
        assertEquals(setOf(Field.Name, Field.Address, Field.ReadKey, Field.WriteCode), editor.errors.keys)
        assertEquals("no prompt for refused input", 0, rig.vault.seals.size)
        assertEquals(1, PcStore(rig.file).load().pcs.size)
    }

    @Test
    fun `AC4 a PC may keep its own name when edited`() = test {
        val id = rig.add("a", ADDRESS, name = "Desk")
        val model = opened()
        model.edit(id)
        model.input(Field.Name, "desk")
        model.save()
        model.await("saved") { s -> s.editor == null && s.pcs.single().name == "desk" }
    }

    @Test
    fun `AC4 pasted text with spaces and line breaks is stored trimmed`() = test {
        val model = opened()
        model.addPc()
        model.await("the Add PC screen") { it.editor != null }
        model.fill("  Desk\n", " $ADDRESS\r\n", "\n $READ_KEY \n")
        model.await("saved") { s -> s.editor == null && s.pcs.singleOrNull()?.name == "Desk" }
        assertEquals(ADDRESS, only().address)
        assertEquals(READ_KEY, rig.box.open(only().id, only().readKey)!!.bytes.decodeToString())
    }

    @Test
    fun `AC4 a 100 KB paste is dropped with Too long and never reaches the state`() = test {
        val model = opened()
        model.addPc()
        model.await("the Add PC screen") { it.editor != null }
        val paste = "x".repeat(100_000)
        for (field in Field.entries) {
            val started = System.nanoTime()
            model.input(field, paste)
            val editor = model.await("Too long at $field") { it.editor?.errors?.get(field) == "Too long" }.editor!!
            assertTrue("froze", System.nanoTime() - started < 2_000_000_000L)
            assertTrue(listOf(editor.name, editor.address, editor.readKey, editor.writeCode).all { it.length <= 4096 })
        }
        model.input(Field.Name, "y".repeat(4096))
        model.await("4096 characters are kept") { it.editor?.name?.length == 4096 }
    }

    @Test
    fun `AC5 the list shows the status text of each PC`() = test {
        val certificate = FakeRelay(TestCerts.selfSigned) { connectedReply() }
        val rejected = FakeRelay { Reply(401) }
        val locked = FakeRelay { Reply(429, headers = mapOf("Retry-After" to "600")) }
        val other = FakeRelay { Reply(500) }
        try {
            rig.add("1", relay.address, name = "good")
            rig.add("2", "https://no-such-host.invalid", name = "off")
            rig.add("3", rejected.address, name = "rejected")
            rig.add("4", locked.address, name = "locked")
            rig.add("5", certificate.address, name = "certificate")
            rig.add("6", other.address, name = "other")
            val model = opened()
            val expected = mapOf(
                "good" to "connected",
                "off" to "offline",
                "rejected" to "key rejected",
                "locked" to "locked, try again in 10 minutes",
                "certificate" to "certificate error",
                "other" to "not a channel relay",
            )
            model.await("all statuses") { s -> s.pcs.associate { it.name to it.status } == expected }
        } finally {
            listOf(certificate, rejected, locked, other).forEach { it.close() }
        }
    }

    @Test
    fun `AC5 the status is checked when the screen opens and on Check connection`() = test {
        rig.add("a", relay.address, name = "Desk")
        val model = opened()
        model.awaitStatus("Desk", "connected")
        assertEquals(1, relay.requests.size)
        relay.handler = { Reply(500) }
        model.checkConnection()
        model.awaitStatus("Desk", "not a channel relay")
        assertEquals(2, relay.requests.size)
    }

    @Test
    fun `AC6 opening the screen again does not send a rejected key, Check connection does`() = test {
        relay.handler = { Reply(401) }
        rig.add("a", relay.address, name = "Desk")
        val model = opened()
        model.awaitStatus("Desk", "key rejected")
        val restarted = opened()
        restarted.awaitStatus("Desk", "key rejected")
        delay(300)
        assertEquals(1, relay.requests.size)
        restarted.checkConnection()
        until("the request") { relay.requests.size == 2 }
        delay(300)
        assertEquals(2, relay.requests.size)
    }

    /**
     * Saves with the app visible, as on the phone: the sync runs, and the list checks its PCs when it
     * is back. The relay answers slowly, so requests sent together are both on the way.
     */
    private suspend fun attemptsOfSaving(existing: Boolean): Int {
        FakeRelay {
            Thread.sleep(500)
            Reply(401, """{"error":"unauthorized"}""")
        }.use { refusing ->
            val id = if (existing) rig.add("a", refusing.address, name = "Desk") else null
            if (id != null) rig.store.update(id) { it.copy(readKeyRejected = true) }
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
            try {
                val http = RelayHttp(TestCerts.trust, 5_000)
                val checker = rig.checker
                val sync = MessageSync(rig.store, rig.box, checker, rig.cache, http, scope, Dispatchers.IO) { rig.time }
                val model = AppModel(rig.store, rig.box, rig.vault, checker, rig.writer, scope, sync)
                withContext(scope.coroutineContext) { sync.show() }
                // What opening the app does is over before anything is typed.
                until("the sync to have read the list") {
                    sync.state.value.read &&
                        sync.state.value.pcs.all { it.status == RelayStatus.KeyRejected }
                }
                if (id == null) {
                    model.addPc()
                    model.await("the Add PC screen") { it.editor != null }
                    model.fill("Desk", refusing.address, readKey = NEW_KEY)
                } else {
                    model.editPc(id)
                    model.await("the PC screen") { it.editor?.id == id }
                    model.input(Field.ReadKey, NEW_KEY)
                    model.save()
                }
                model.await("the list") { s -> s.editor == null && s.pcs.isNotEmpty() }
                model.open()
                model.awaitStatus("Desk", "key rejected")
                delay(1_500)
                return refusing.requests.size
            } finally {
                scope.cancel()
            }
        }
    }

    @Test
    fun `AC9 adding a PC with a wrong read key uses one of the relay's attempts`() = test {
        assertEquals(1, attemptsOfSaving(existing = false))
    }

    @Test
    fun `AC9 saving another wrong read key uses one of the relay's attempts`() = test {
        assertEquals(1, attemptsOfSaving(existing = true))
    }

    @Test
    fun `AC6 editing the read key clears the rejection`() = test {
        relay.handler = { Reply(401) }
        val id = rig.add("a", relay.address, name = "Desk")
        val model = opened()
        model.awaitStatus("Desk", "key rejected")
        model.edit(id)
        model.input(Field.ReadKey, NEW_KEY)
        model.save()
        model.await("saved") { it.editor == null }
        assertFalse(rig.stored(id).readKeyRejected)
    }

    @Test
    fun `AC8 the stored file holds no key in clear`() = test {
        val model = opened()
        model.added("Desk", writeCode = WRITE_CODE)
        val text = rig.file.readText()
        for (secret in listOf(READ_KEY, WRITE_CODE)) {
            assertFalse(secret in text)
            assertFalse(Base64.getEncoder().encodeToString(secret.encodeToByteArray()) in text)
        }
    }

    @Test
    fun `AC8 saved secrets are never shown again`() = test {
        val model = opened()
        model.added("Desk", writeCode = WRITE_CODE)
        assertFalse(READ_KEY in model.state.value.toString())
        assertFalse(WRITE_CODE in model.state.value.toString())
        val editor = model.edit(only().id)
        assertEquals("", editor.readKey)
        assertEquals("", editor.writeCode)
        model.result()
        assertFalse(READ_KEY in model.state.value.toString())
        assertFalse(WRITE_CODE in model.state.value.toString())
        assertEquals("", model.state.value.editor!!.writeCode)
    }

    @Test
    fun `AC11 Check write code shows Write code accepted`() = test {
        val id = rig.add("a", relay.address)
        val model = opened()
        model.edit(id)
        assertEquals("Write code accepted", model.result())
        assertEquals(1, relay.requests.count { it.method == "POST" })
        assertEquals(1, rig.vault.opens.size)
    }

    @Test
    fun `AC11 Check write code shows the text of each answer`() = test {
        val cases = listOf(
            Reply(403) to "Write code rejected",
            Reply(401) to "key rejected",
            Reply(500) to "not a channel relay",
            Reply(429, headers = mapOf("Retry-After" to "300")) to "locked, try again in 5 minutes",
        )
        val id = rig.add("a", relay.address)
        val model = opened()
        for ((reply, text) in cases) {
            relay.handler = { reply }
            model.edit(id)
            assertEquals(text, model.result())
            model.close()
            model.await("the list") { it.editor == null }
        }
    }

    @Test
    fun `AC11 Check write code shows offline and certificate error`() = test {
        val certificate = FakeRelay(TestCerts.wrongName) { acceptedReply() }
        certificate.use {
            val off = rig.add("1", "https://no-such-host.invalid", name = "off")
            val bad = rig.add("2", certificate.address, name = "bad")
            val model = opened()
            model.edit(off)
            assertEquals("offline", model.result())
            model.close()
            model.edit(bad)
            assertEquals("certificate error", model.result())
            assertEquals(0, certificate.requests.size)
        }
    }

    @Test
    fun `AC10 a cancelled fingerprint sends nothing and shows no success`() = test {
        val id = rig.add("a", relay.address)
        val model = opened()
        model.edit(id)
        rig.vault.openAnswer = OpenResult.Cancelled
        model.checkWriteCode()
        until("the prompt") { rig.vault.opens.size == 1 }
        delay(300)
        assertEquals(0, relay.requests.count { it.method == "POST" })
        val result = model.state.value.editor?.result
        assertFalse(result == "Write code accepted" || result == "Write code rejected")
    }

    @Test
    fun `AC12 with no fingerprint enrolled a write code cannot be saved and the app says so`() = test {
        rig.vault.availability = FingerprintAvailability.NoneEnrolled
        rig.vault.sealAnswer = SealResult.NoneEnrolled
        val model = opened()
        model.addPc()
        model.await("the Add PC screen") { it.editor != null }
        model.fill("Desk", relay.address, writeCode = WRITE_CODE)
        val editor = model.await("the message") {
            it.editor?.result != null || it.editor?.errors?.isNotEmpty() == true
        }.editor!!
        val message = editor.result ?: editor.errors.getValue(Field.WriteCode)
        assertTrue(message, "fingerprint" in message.lowercase())
        assertTrue(PcStore(rig.file).load().pcs.isEmpty())
    }

    @Test
    fun `AC12 with no fingerprint enrolled reading still works`() = test {
        rig.vault.availability = FingerprintAvailability.NoneEnrolled
        val model = opened()
        model.added("Desk")
        model.checkConnection()
        model.awaitStatus("Desk", "connected")
    }

    @Test
    fun `AC12 changed fingerprints show Enter the write code again, also after a restart`() = test {
        val id = rig.add("a", relay.address)
        val model = opened()
        model.edit(id)
        rig.vault.openAnswer = OpenResult.MustReenter
        assertEquals("Enter the write code again", model.result())
        assertEquals(0, relay.requests.count { it.method == "POST" })
        val restarted = opened()
        val note = restarted.state.value.pcs.single().note
        val shown = note.takeIf { it == "Enter the write code again" } ?: restarted.edit(id).result
        assertEquals("Enter the write code again", shown)
    }
}
