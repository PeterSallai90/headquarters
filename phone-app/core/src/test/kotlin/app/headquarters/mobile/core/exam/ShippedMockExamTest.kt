package app.headquarters.mobile.core.exam

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

private const val SHIPPED = "claude-associate-foundations"

/** The shipped mocks (#173, criteria 1 and 2). No message here may show a text of the content. */
class ShippedMockExamTest {
    @Test
    fun `AC1 AC2 the shipped mock 1 is offered first and runs its own 70 questions`() = runTest {
        val expected = ExamContent().load().single { it.id == SHIPPED }.questionBank
            .filter { it.pool == Pool.Mock(1) }.map { it.id }.toSet()
        ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
            rig.act { open() }
            rig.act { openMock(SHIPPED) }
            assertEquals(listOf(1), rig.mockSetup.offers.map { it.number })
            assertEquals("70 questions, 120 minutes, no feedback until the end", rig.mockSetup.info)
            rig.act { startMock(1) }
            val seen = mutableSetOf<String>()
            repeat(70) {
                seen += rig.question.questionId
                rig.next()
            }
            assertEquals(70, rig.question.total)
            assertEquals(expected, seen)
        }
    }
}
