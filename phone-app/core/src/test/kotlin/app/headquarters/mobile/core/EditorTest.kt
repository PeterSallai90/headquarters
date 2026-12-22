package app.headquarters.mobile.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EditorTest {
    @Test
    fun `the text of an editor never holds a typed key`() {
        val editor = Editor(PcId("1"), "Desk", readKey = "typed-read-key", writeCode = "typed-write-code")
        for (text in listOf(editor.toString(), AppState(editor = editor).toString())) {
            assertFalse(text.contains("typed-read-key"))
            assertFalse(text.contains("typed-write-code"))
            assertTrue(text.contains("readKey=***"))
            assertTrue(text.contains("writeCode=***"))
        }
    }

    @Test
    fun `a typed key counts as unsaved`() {
        assertFalse(Editor(PcId("1"), "Desk").unsavedKeys)
        assertEquals(true, Editor(PcId("1"), readKey = "k").unsavedKeys)
        assertEquals(true, Editor(PcId("1"), writeCode = "c").unsavedKeys)
    }
}
