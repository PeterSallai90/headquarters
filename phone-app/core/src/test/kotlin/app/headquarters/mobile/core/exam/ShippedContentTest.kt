package app.headquarters.mobile.core.exam

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The content that ships in the app. Gradle runs the tests in phone-app/core. */
class ShippedContentTest {
    private val folder = File("../content")

    private fun exams() = ExamContent().load()

    private fun associate() = exams().single { it.id == "claude-associate-foundations" }

    @Test
    fun `AC4 the Associate exam has the six domains with their weights and 21 skills`() {
        val exam = associate()
        assertEquals("Claude Certified Associate - Foundations", exam.name)
        assertEquals(
            listOf(
                "Task Definition and Prompting" to 15,
                "Output Evaluation and Quality Control" to 20,
                "Capability, Model, and Context Selection" to 15,
                "Workflow Design and Integration" to 18,
                "Configuration and Knowledge Management" to 15,
                "Responsible Use, Data Protection, and Governance" to 17,
            ),
            exam.domains.map { it.name to it.weight },
        )
        assertEquals(
            listOf(
                "prompt-construction task-decomposition-and-sequencing prompt-diagnosis-and-iteration",
                "output-evaluation-and-fitness hallucination-detection-and-verification review-depth-and-escalation " +
                    "output-adaptation-and-format",
                "capability-selection model-and-effort-selection context-and-memory-management",
                "end-to-end-deliverable-workflows delegation-and-workflow-redesign repeatable-workflow-design " +
                    "capability-communication",
                "project-configuration connector-and-knowledge-management persistent-instruction-design " +
                    "configuration-lifecycle-and-degradation",
                "use-case-appropriateness data-protection-in-practice policy-ethics-and-diligence",
            ),
            exam.domains.map { d -> d.skills.joinToString(" ") { it.id } },
        )
        assertEquals(
            listOf(
                "task-definition-and-prompting",
                "output-evaluation-and-quality-control",
                "capability-model-and-context-selection",
                "workflow-design-and-integration",
                "configuration-and-knowledge-management",
                "responsible-use-data-protection-and-governance",
            ),
            exam.domains.map { it.id },
        )
    }

    @Test
    fun `AC6 the shipped content has no problem`() {
        for (exam in exams()) assertEquals(exam.id, emptyList<String>(), problemsOf(exam))
    }

    @Test
    fun `AC7 there are cards in every domain, so that the screens can be used`() {
        for (exam in exams()) {
            for (domain in exam.domains) {
                assertTrue("no card in ${domain.name}", exam.cards.any { it.skill.domain.id == domain.id })
            }
        }
    }

    @Test
    fun `AC6 every file of the content folder is one the app reads`() {
        val root = File(folder, "exams")
        assertTrue("no folder ${root.path}", root.isDirectory)
        val allowed = mutableSetOf("exams.json")
        for (exam in exams()) {
            allowed += "${exam.id}/exam.json"
            for (skill in exam.domains.flatMap { it.skills }) {
                allowed += "${exam.id}/cards/${skill.id}.json"
                for (pool in listOf("ordinary", "mock-1", "mock-2")) {
                    allowed += "${exam.id}/questions/$pool/${skill.id}.json"
                }
            }
        }
        val found = root.walk().filter { it.isFile }.map { it.relativeTo(root).invariantSeparatorsPath }.toList()
        assertEquals(emptyList<String>(), found.filterNot { it in allowed })
    }

    @Test
    fun `AC3 the content folder is packaged with the code`() {
        for (path in listOf("exams/exams.json") + exams().map { "exams/${it.id}/exam.json" }) {
            assertNotNull(path, javaClass.classLoader!!.getResource(path))
        }
    }
}
