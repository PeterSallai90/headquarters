package app.headquarters.mobile.core.exam

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

private const val ASSOCIATE = "claude-associate-foundations"
private const val ARCHITECT = "claude-architect-foundations"

/** The shipped mocks (#173, criteria 1 and 2; #196). No message here may show a text of the content. */
class ShippedMockExamTest {
    @Test
    fun `AC1 AC2 the shipped mock 1 is offered first and runs its own 70 questions`() = runsItsMocks(ASSOCIATE, 70, 1)

    @Test
    fun `AC3c Mock exam of the Architect exam shows 60 questions and 120 minutes and runs mock 1 then 2`() =
        runsItsMocks(ARCHITECT, 60, 2)

    /** Takes the first [mocks] mocks one after the other; each runs its own [size] questions. */
    private fun runsItsMocks(examId: String, size: Int, mocks: Int) = runTest {
        val bank = ExamContent().load().single { it.id == examId }.questionBank
        ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
            rig.act { open() }
            for (number in 1..mocks) {
                rig.toHome()
                rig.act { openMock(examId) }
                assertEquals(listOf(number), rig.mockSetup.offers.map { it.number })
                assertEquals("$size questions, 120 minutes, no feedback until the end", rig.mockSetup.info)
                rig.act { startMock(number) }
                val seen = mutableSetOf<String>()
                repeat(size) {
                    seen += rig.question.questionId
                    rig.next()
                }
                assertEquals(size, rig.question.total)
                assertEquals(bank.filter { it.pool == Pool.Mock(number) }.map { it.id }.toSet(), seen)
                rig.finish()
            }
        }
    }
}
