package app.headquarters.mobile.core.exam

import app.headquarters.mobile.core.Screen
import app.headquarters.mobile.core.syncTest
import org.junit.Assert.assertEquals
import org.junit.Test

class ExamEntryTest {
    @Test
    fun `AC1 Exam practice opens with no PC added, without a fingerprint or a request, and back returns`() = syncTest {
        shown()
        pass(1_000)
        model.openExam()
        settle()
        assertEquals(Screen.Exam, state.screen)
        assertEquals(0, one.count("starter"))
        model.back()
        settle()
        assertEquals(Screen.Messages, state.screen)
    }
}
