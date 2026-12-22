package app.headquarters.mobile.core

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PcStoreTest {
    private val folder: File = Files.createTempDirectory("hq-store").toFile()
    private val file = File(folder, "pcs.json")

    @After
    fun remove() {
        folder.deleteRecursively()
    }

    private fun pc(id: String, name: String = "PC $id", writeCode: Boolean = true) = Pc(
        PcId(id),
        name,
        "https://machine.tailnet.ts.net",
        Sealed(byteArrayOf(1, 2, 3), byteArrayOf(-1, 0, 127)),
        if (writeCode) Sealed(byteArrayOf(4, 5), byteArrayOf(6, -128)) else null,
    )

    @Test
    fun `AC3 without a file there are no PCs and nothing is damaged`() {
        val loaded = PcStore(file).load()
        assertTrue(loaded.pcs.isEmpty())
        assertFalse(loaded.damaged)
    }

    @Test
    fun `AC3 two PCs are still there after a restart`() {
        val store = PcStore(file)
        store.save(pc("a", "Desk"))
        store.save(pc("b", "Laptop", writeCode = false))
        val loaded = PcStore(file).load().pcs
        assertEquals(listOf("Desk", "Laptop"), loaded.map { it.name })
        assertArrayEquals(byteArrayOf(1, 2, 3), loaded[0].readKey.iv)
        assertArrayEquals(byteArrayOf(-1, 0, 127), loaded[0].readKey.ct)
        assertArrayEquals(byteArrayOf(6, -128), loaded[0].writeCode!!.ct)
        assertNull(loaded[1].writeCode)
        assertEquals("https://machine.tailnet.ts.net", loaded[1].address)
    }

    @Test
    fun `AC3 saving a stored id replaces that PC only`() {
        val store = PcStore(file)
        store.save(pc("a", "Desk"))
        store.save(pc("b", "Laptop"))
        store.save(pc("a", "Office"))
        assertEquals(listOf("Office", "Laptop"), PcStore(file).load().pcs.map { it.name })
    }

    @Test
    fun `AC3 a removed PC and its secrets are gone from the file`() {
        val store = PcStore(file)
        store.save(pc("first-pc", "Desk"))
        store.save(pc("second-pc", "Laptop"))
        store.remove(PcId("first-pc"))
        assertEquals(listOf("Laptop"), PcStore(file).load().pcs.map { it.name })
        val text = file.readText()
        assertFalse("first-pc" in text)
        assertFalse("Desk" in text)
    }

    @Test
    fun `AC6 the rejected key, the lock and the lost write code are stored`() {
        PcStore(file).save(
            pc("a").copy(writeCode = null, writeCodeLost = true, readKeyRejected = true, lockedUntil = 1_800_000_600_000L),
        )
        val loaded = PcStore(file).load().pcs.single()
        assertTrue(loaded.writeCodeLost)
        assertTrue(loaded.readKeyRejected)
        assertEquals(1_800_000_600_000L, loaded.lockedUntil)
    }

    @Test
    fun `AC3 a hundred PCs are stored and no temporary file stays`() {
        val store = PcStore(file)
        repeat(100) { store.save(pc("id-$it")) }
        assertEquals(100, PcStore(file).load().pcs.size)
        assertEquals(listOf("pcs.json"), folder.list()!!.toList())
    }

    @Test
    fun `AC3 an unreadable file is kept as pcs json bad and reported`() {
        val large = "x".repeat(1_000_000)
        val damaged = listOf("", "not json", "{\"version\":1,\"pcs\":[{\"id\":", "{\"version\":2,\"pcs\":[]}", large)
        for (content in damaged) {
            val bad = File(folder, "pcs.json.bad")
            bad.delete()
            file.writeText(content)
            val loaded = PcStore(file).load()
            assertTrue("damaged: ${content.take(20)}", loaded.damaged)
            assertTrue(loaded.pcs.isEmpty())
            assertEquals(content, bad.readText())
            PcStore(file).save(pc("new"))
            assertEquals("the damaged content is not overwritten", content, bad.readText())
            assertEquals(1, PcStore(file).load().pcs.size)
            file.delete()
        }
    }

    @Test
    fun `AC8 the file has the documented format`() {
        PcStore(file).save(pc("a", writeCode = false))
        val text = file.readText().filterNot { it.isWhitespace() }
        assertTrue(text, "\"version\":1" in text)
        assertTrue(text, "\"pcs\":[" in text)
        assertTrue(text, "\"iv\":\"AQID\"" in text)
    }
}
