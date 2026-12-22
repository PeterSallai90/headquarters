package app.headquarters.mobile.core

import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SECRET_TEXT = "the-hidden-text-Zq7"
private const val SESSION = "Hidden-Session-Kv2"
private const val MACHINE = "abcdefab-1234-5678-9abc-abcdefabcdef"

/** The file format and encryption of ADR 0017. */
class MessageCacheTest {
    private val folder: File = Files.createTempDirectory("hq-cache").toFile()
    private val box = StubBox()
    private val cache = MessageCache(folder, box)
    private val pc = PcId("pc-one")
    private val file = File(folder, "messages/pc-one.bin")

    @After
    fun close() {
        folder.deleteRecursively()
    }

    private val messages = listOf(
        message("m1", SESSION, "$SECRET_TEXT one árvíz \uD83D\uDE00", kind = "question", choices = listOf("$SECRET_TEXT choice")),
        message("m2", SESSION, "$SECRET_TEXT two", state = "answered", kind = "question", account = null,
            answer = Answer(PrivateText("$SECRET_TEXT answer"), "phone", created(5))),
        message("m3", SESSION, "$SECRET_TEXT three", kind = null),
    )

    private fun data(cursor: String? = "v1.cursor-Wm4.", list: List<Message> = messages) =
        CachedMessages(MACHINE, cursor, 1_800_000_000_000L, list)

    private fun contains(bytes: ByteArray, text: String): Boolean =
        String(bytes, Charsets.ISO_8859_1).contains(String(text.encodeToByteArray(), Charsets.ISO_8859_1))

    /** The parts of a file: the start up to the end of the sealed data key, then the records. */
    private fun split(bytes: ByteArray): Pair<ByteArray, List<ByteArray>> {
        val input = DataInputStream(bytes.inputStream())
        val magic = ByteArray(4).also(input::readFully)
        assertEquals("HQM1", String(magic))
        val iv = ByteArray(input.readUnsignedByte()).also(input::readFully)
        val sealedKey = ByteArray(input.readUnsignedShort()).also(input::readFully)
        val head = 4 + 1 + iv.size + 2 + sealedKey.size
        val records = mutableListOf<ByteArray>()
        while (input.available() > 0) records.add(ByteArray(input.readInt()).also(input::readFully))
        return bytes.copyOf(head) to records
    }

    private fun join(head: ByteArray, records: List<ByteArray>): ByteArray {
        val out = ByteArrayOutputStream()
        DataOutputStream(out).apply {
            write(head)
            records.forEach { writeInt(it.size); write(it) }
            flush()
        }
        return out.toByteArray()
    }

    private fun assertNoCache(what: String) {
        assertNull(what, cache.load(pc))
        assertFalse("$what: the file is deleted", file.exists())
    }

    @Test
    fun `AC8 what is saved is loaded again unchanged`() {
        cache.save(pc, data())
        val loaded = cache.load(pc)!!
        assertEquals(MACHINE, loaded.machineId)
        assertEquals("v1.cursor-Wm4.", loaded.cursor)
        assertEquals(1_800_000_000_000L, loaded.updatedAt)
        assertEquals(messages, loaded.messages)
    }

    @Test
    fun `AC7 a file without messages or cursor, and 2000 messages, can be stored`() {
        cache.save(pc, CachedMessages(null, null, 0, emptyList()))
        assertNull(cache.load(pc)!!.cursor)
        assertNull(cache.load(pc)!!.machineId)
        val many = (1..2_000).map { message("m$it", text = "árvíz $it") }
        cache.save(pc, data(list = many))
        assertEquals(many, cache.load(pc)!!.messages)
    }

    @Test
    fun `AC8 the file holds no readable message text, session name, PC id or cursor`() {
        cache.save(pc, data())
        val bytes = file.readBytes()
        for (text in listOf(SECRET_TEXT, SESSION, MACHINE, "cursor-Wm4", "pc-one", "answered")) {
            assertFalse(text, contains(bytes, text))
        }
    }

    @Test
    fun `AC8 the file starts as ADR 0017 says and has one record per message and one for the header`() {
        cache.save(pc, data())
        assertEquals(1 + messages.size, split(file.readBytes()).second.size)
    }

    @Test
    fun `AC8 two saves use different data keys`() {
        cache.save(pc, data())
        val first = split(file.readBytes())
        cache.save(pc, data())
        val second = split(file.readBytes())
        assertNotEquals(first.first.toList(), second.first.toList())
        assertNotEquals(first.second[1].toList(), second.second[1].toList())
    }

    @Test
    fun `AC8 the plain data key is 32 bytes and is overwritten after use`() {
        val seen = mutableListOf<ByteArray>()
        val recording = object : SecretBox {
            var copy = ByteArray(0)
            override fun seal(pc: PcId, plain: ByteArray): Sealed {
                seen.add(plain)
                copy = plain.copyOf()
                return box.seal(pc, plain)
            }

            override fun open(pc: PcId, s: Sealed): Secret? = box.open(pc, s)
        }
        MessageCache(folder, recording).save(pc, data())
        assertEquals(32, seen.single().size)
        assertTrue(recording.copy.any { it != 0.toByte() })
        assertTrue("wiped", seen.single().all { it == 0.toByte() })
    }

    @Test
    fun `AC8 a changed byte anywhere means no cache`() {
        cache.save(pc, data())
        val good = file.readBytes()
        for (at in listOf(0, 4, 6, good.size / 3, good.size / 2, good.size - 1)) {
            file.writeBytes(good.copyOf().also { it[at] = (it[at].toInt() xor 1).toByte() })
            assertNoCache("byte $at")
        }
    }

    @Test
    fun `AC8 a cut file, extra bytes and a huge record length mean no cache`() {
        cache.save(pc, data())
        val good = file.readBytes()
        for (size in listOf(0, 3, 5, 20, good.size - 1)) {
            file.writeBytes(good.copyOf(size))
            assertNoCache("cut to $size")
        }
        file.writeBytes(good + byteArrayOf(1, 2, 3))
        assertNoCache("extra bytes")
        val (head, records) = split(good)
        val out = ByteArrayOutputStream()
        DataOutputStream(out).apply { write(head); writeInt(Int.MAX_VALUE); write(records[0]); flush() }
        file.writeBytes(out.toByteArray())
        assertNoCache("huge length")
    }

    @Test
    fun `AC8 swapped, missing and repeated records mean no cache`() {
        cache.save(pc, data())
        val (head, records) = split(file.readBytes())
        val cases = mapOf(
            "swapped" to listOf(records[0], records[2], records[1], records[3]),
            "last left out" to records.dropLast(1),
            "repeated" to records + records.last(),
        )
        for ((what, changed) in cases) {
            file.writeBytes(join(head, changed))
            assertNoCache(what)
        }
    }

    @Test
    fun `AC8 the file of another PC means no cache`() {
        // A box that ignores the PC: only the records themselves can tell.
        val anyPc = object : SecretBox {
            override fun seal(pc: PcId, plain: ByteArray) = box.seal(PcId("any"), plain)
            override fun open(pc: PcId, s: Sealed) = box.open(PcId("any"), s)
        }
        val shared = MessageCache(folder, anyPc)
        shared.save(pc, data())
        val other = File(folder, "messages/pc-two.bin")
        file.copyTo(other)
        assertNull(shared.load(PcId("pc-two")))
        assertFalse(other.exists())
        assertNotNull(shared.load(pc))
    }

    @Test
    fun `AC8 a replaced Keystore key means no cache, without a crash`() {
        cache.save(pc, data())
        box.broken = true
        assertNoCache("key replaced")
    }

    @Test
    fun `AC8 delete removes the file, and deleting nothing is fine`() {
        cache.save(pc, data())
        assertTrue(file.exists())
        cache.delete(pc)
        assertFalse(file.exists())
        cache.delete(pc)
        assertNull(cache.load(pc))
    }

    @Test
    fun `AC8 cleaning up deletes files without a stored PC and temporary files`() {
        cache.save(pc, data())
        cache.save(PcId("gone"), data())
        val temporary = File(folder, "messages/pc-one.bin.tmp").apply { writeText("half") }
        cache.cleanUp(setOf(pc))
        assertTrue(file.exists())
        assertFalse(File(folder, "messages/gone.bin").exists())
        assertFalse(temporary.exists())
    }

    @Test
    fun `AC8 a save leaves only the one file`() {
        cache.save(pc, data())
        cache.save(pc, data())
        assertEquals(listOf("pc-one.bin"), File(folder, "messages").list()!!.toList())
    }

    @Test
    fun `AC8 an id that is no plain name gets no cache file`() {
        val inner = File(folder, "inner").apply { mkdirs() }
        val cache = MessageCache(inner, box)
        for (id in listOf("../../escape", "..", "a/b", "a\\b", "", "a".repeat(65))) {
            cache.save(PcId(id), data())
            assertNull(id, cache.load(PcId(id)))
        }
        assertEquals(listOf("inner"), folder.list()!!.toList())
        assertTrue(inner.walkTopDown().none { it.isFile })
    }
}
