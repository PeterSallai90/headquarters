package app.headquarters.mobile.core

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class SessionNameTest {
    /** Exactly what JavaScript counts as white space. */
    private val spaces: List<Char> = (
        (0x09..0x0D) + 0x20 + 0xA0 + 0x1680 + (0x2000..0x200A) + 0x2028 + 0x2029 + 0x202F + 0x205F + 0x3000 + 0xFEFF
        ).map { it.toChar() }

    @Test
    fun `AC14 four spellings of one name are one thread`() {
        for (name in listOf("Project C", " project   c ", "PROJECT C (phone)", "Project  C  (laptop)")) {
            assertEquals(name, "project c", sessionKey(name))
        }
    }

    @Test
    fun `AC14 other names stay apart`() {
        assertEquals("project p", sessionKey("Project P"))
        assertEquals("project (old) c", sessionKey("Project (old) C"))
        assertEquals("project c (a)", sessionKey("Project C (a) (b)"))
    }

    @Test
    fun `AC14 accented names are compared without case`() {
        assertEquals("árvíz c", sessionKey("Árvíz  C"))
        assertEquals("árvíz c", sessionKey("árvíz c"))
    }

    @Test
    fun `AC14 an empty name and a name of brackets only are the same`() {
        assertEquals("", sessionKey(""))
        assertEquals("", sessionKey("(test)"))
        assertEquals("", sessionKey("   "))
    }

    @Test
    fun `AC14 every white space of JavaScript counts, at the ends and inside`() {
        for (s in spaces) {
            val code = "U+%04X".format(s.code)
            assertEquals(code, "a b", sessionKey("${s}A$s${s}B$s"))
            assertEquals(code, "a", sessionKey("A$s$s(x)$s"))
        }
    }

    @Test
    fun `AC14 what Java counts as white space and JavaScript does not is kept`() {
        for (code in listOf(0x1C, 0x1D, 0x1E, 0x1F, 0x85, 0x180E, 0x200B)) {
            val name = "a${code.toChar()}"
            assertEquals("U+%04X".format(code), name, sessionKey(name))
        }
    }

    @Test
    fun `AC14 brackets are dropped as the desk drops them`() {
        assertEquals("a", sessionKey("a(b)"))
        assertEquals("a )", sessionKey("a )"))
        assertEquals(")", sessionKey(")"))
        // /\s*\([^)]*\)$/ starts at the first "(" after the last earlier ")".
        assertEquals("a", sessionKey("a (b (c)"))
        assertEquals("x) a", sessionKey("x) a (b (c)"))
        // The last earlier ")" is directly before the last one: no "(" is left to start at.
        assertEquals("a (b))", sessionKey("a (b))"))
    }

    @Test
    fun `AC14 a very long name is handled at once`() {
        val spaces = " ".repeat(100_000)
        assertEquals("a b", sessionKey("a${spaces}b"))
        assertEquals("", sessionKey(spaces))
        assertEquals("(".repeat(100_000), sessionKey("(".repeat(100_000)))
    }

    @Test
    fun `AC14 lower case does not depend on the phone's language`() {
        val before = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"))
            assertEquals("title", sessionKey("TITLE"))
            assertNotEquals("t\u0131tle", sessionKey("TITLE"))
        } finally {
            Locale.setDefault(before)
        }
    }
}
