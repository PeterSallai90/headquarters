package app.headquarters.mobile.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ADDRESS = "https://machine.tailnet.ts.net"

class PcInputTest {
    private fun draft(
        name: String = "Desk",
        address: String = ADDRESS,
        readKey: String = READ_KEY,
        writeCode: String = WRITE_CODE,
    ) = PcDraft(name, address, readKey, writeCode)

    private fun valid(draft: PcDraft, others: List<String> = emptyList(), editing: Boolean = false): CheckedPc {
        val result = PcInput.check(draft, others, editing)
        val errors = (result as? InputResult.Invalid)?.errors
        assertTrue("expected valid, got errors $errors", result is InputResult.Valid)
        return (result as InputResult.Valid).pc
    }

    private fun errors(
        draft: PcDraft,
        others: List<String> = emptyList(),
        editing: Boolean = false,
        stored: Secret? = null,
    ): Map<Field, String> {
        val result = PcInput.check(draft, others, editing, stored)
        assertTrue("expected a refusal", result is InputResult.Invalid)
        return (result as InputResult.Invalid).errors
    }

    private fun refusedAt(field: Field, draft: PcDraft, others: List<String> = emptyList()) {
        val found = errors(draft, others)
        assertEquals(setOf(field), found.keys)
        assertTrue("a message at the field", found.getValue(field).isNotBlank())
    }

    @Test
    fun `AC4 good input is accepted`() {
        val pc = valid(draft())
        assertEquals("Desk", pc.name)
        assertEquals(ADDRESS, pc.address)
        assertEquals(READ_KEY, pc.readKey)
        assertEquals(WRITE_CODE, pc.writeCode)
    }

    @Test
    fun `AC4 surrounding spaces and line breaks are trimmed from every field`() {
        val pc = valid(
            draft("  Desk \n", "\r\n $ADDRESS \n", "\t $READ_KEY\r\n", "\n$WRITE_CODE  "),
        )
        assertEquals("Desk", pc.name)
        assertEquals(ADDRESS, pc.address)
        assertEquals(READ_KEY, pc.readKey)
        assertEquals(WRITE_CODE, pc.writeCode)
    }

    @Test
    fun `AC4 an empty name is refused at the name field`() {
        refusedAt(Field.Name, draft(name = ""))
        refusedAt(Field.Name, draft(name = "  \n "))
    }

    @Test
    fun `AC4 a name that is already used is refused, ignoring case`() {
        refusedAt(Field.Name, draft(name = "Desk"), listOf("Laptop", "Desk"))
        refusedAt(Field.Name, draft(name = " dESK "), listOf("Desk"))
    }

    @Test
    fun `AC4 a name has at most 40 characters`() {
        valid(draft(name = "n".repeat(40)))
        refusedAt(Field.Name, draft(name = "n".repeat(41)))
    }

    @Test
    fun `AC4 https addresses with host and optional port are accepted`() {
        for (address in listOf(ADDRESS, "$ADDRESS:8443", "https://127.0.0.1:5000")) {
            assertEquals(address, valid(draft(address = address)).address)
        }
    }

    @Test
    fun `AC4 an address that is not a valid https address is refused`() {
        val at = "@"
        val bad = listOf(
            "",
            "http://machine.tailnet.ts.net",
            "machine.tailnet.ts.net",
            "ftp://machine.tailnet.ts.net",
            "https://",
            "https:///events",
            "https://machine .tailnet.ts.net",
            "https://user${at}machine.tailnet.ts.net",
            "$ADDRESS/path",
            "$ADDRESS?q=1",
            "$ADDRESS#top",
            "$ADDRESS:99999",
            "$ADDRESS:port",
            "https://" + "a".repeat(260) + ".ts.net",
        )
        for (address in bad) refusedAt(Field.Address, draft(address = address))
    }

    @Test
    fun `AC4 keys of 16 to 256 printable characters are accepted`() {
        for (length in listOf(16, 256)) {
            valid(draft(readKey = "r".repeat(length), writeCode = "w".repeat(length)))
        }
        valid(draft(readKey = "!\"#\$%&'()*+,-./~", writeCode = WRITE_CODE))
    }

    @Test
    fun `AC4 a read key that is too short, too long, spaced or not printable is refused`() {
        for (key in badKeys() + "") refusedAt(Field.ReadKey, draft(readKey = key))
    }

    @Test
    fun `AC4 a write code that is too short, too long, spaced or not printable is refused`() {
        for (key in badKeys()) refusedAt(Field.WriteCode, draft(writeCode = key))
    }

    private fun badKeys() = listOf(
        "k".repeat(15),
        "k".repeat(257),
        "key with a space 1234",
        "line\nbreak-inside-12345",
        "tab\tinside-123456789",
        "non-ascii-é-1234567",
        "control-\u0001-123456789",
    )

    @Test
    fun `AC4 an equal read key and write code are refused`() {
        val found = errors(draft(readKey = READ_KEY, writeCode = " $READ_KEY "))
        assertTrue(found.keys.any { it == Field.ReadKey || it == Field.WriteCode })
    }

    @Test
    fun `AC4 a new write code equal to the stored read key is refused`() {
        val found = errors(
            draft(readKey = "", writeCode = READ_KEY),
            editing = true,
            stored = Secret(READ_KEY.encodeToByteArray()),
        )
        assertEquals(setOf(Field.WriteCode), found.keys)
    }

    @Test
    fun `AC3 the write code may be left empty`() {
        assertNull(valid(draft(writeCode = "")).writeCode)
        assertNull(valid(draft(writeCode = " \n")).writeCode)
    }

    @Test
    fun `AC3 when editing, empty keys keep the stored ones`() {
        val pc = valid(draft(readKey = "", writeCode = ""), editing = true)
        assertNull(pc.readKey)
        assertNull(pc.writeCode)
    }

    @Test
    fun `AC4 a 100 KB paste is refused quickly in every field`() {
        val paste = "x".repeat(100_000)
        val started = System.nanoTime()
        refusedAt(Field.Name, draft(name = paste))
        refusedAt(Field.Address, draft(address = "https://$paste"))
        refusedAt(Field.ReadKey, draft(readKey = paste))
        refusedAt(Field.WriteCode, draft(writeCode = paste))
        assertTrue("took too long", System.nanoTime() - started < 2_000_000_000L)
    }

    @Test
    fun `AC9 the input objects and their messages do not show what was typed`() {
        val secrets = listOf(READ_KEY, WRITE_CODE, "hidden-name", "hidden-host")
        val input = draft("hidden-name", "https://hidden-host.invalid")
        val texts = mutableListOf(input.toString(), valid(input).toString())
        texts += errors(draft("hidden-name", "http://hidden-host.invalid", "$READ_KEY x", "$WRITE_CODE x"), listOf("hidden-name")).values
        for (text in texts) for (secret in secrets) assertTrue("$secret in $text", secret !in text)
        assertEquals("***", Secret(READ_KEY.encodeToByteArray()).toString())
    }
}
