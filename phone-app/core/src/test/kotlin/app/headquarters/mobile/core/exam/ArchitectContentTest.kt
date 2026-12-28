package app.headquarters.mobile.core.exam

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

private const val ASSOCIATE = "claude-associate-foundations"
private const val ARCHITECT = "claude-architect-foundations"
private const val ARCHITECT_NAME = "Claude Certified Architect - Foundations"

/**
 * The second exam (#178) as it ships in the app: its definition and its 150 cards. The rules for the text of
 * a card are in `CardCountsTest`, which runs for every exam. Questions and mocks come with #195 and #196.
 */
class ArchitectContentTest {
    /** Domain id, name, weight and skills (id to name), from the public exam guide, version 1.0. */
    private val blueprint = listOf(
        Triple(
            "agentic-architecture-and-orchestration" to "Agentic Architecture & Orchestration",
            27,
            listOf(
                "agentic-loops" to "Design and implement agentic loops for autonomous task execution",
                "multi-agent-orchestration" to "Orchestrate multi-agent systems with coordinator-subagent patterns",
                "subagent-invocation-and-context" to "Configure subagent invocation, context passing, and spawning",
                "workflow-enforcement-and-handoff" to
                    "Implement multi-step workflows with enforcement and handoff patterns",
                "agent-sdk-hooks" to "Apply Agent SDK hooks for tool call interception and data normalization",
                "task-decomposition-strategies" to "Design task decomposition strategies for complex workflows",
                "session-state-and-forking" to "Manage session state, resumption, and forking",
            ),
        ),
        Triple(
            "tool-design-and-mcp-integration" to "Tool Design & MCP Integration",
            18,
            listOf(
                "tool-interface-design" to "Design effective tool interfaces with clear descriptions and boundaries",
                "mcp-error-responses" to "Implement structured error responses for MCP tools",
                "tool-distribution-and-choice" to
                    "Distribute tools appropriately across agents and configure tool choice",
                "mcp-server-integration" to "Integrate MCP servers into Claude Code and agent workflows",
                "built-in-tools" to "Select and apply built-in tools (Read, Write, Edit, Bash, Grep, Glob) effectively",
            ),
        ),
        Triple(
            "claude-code-configuration-and-workflows" to "Claude Code Configuration & Workflows",
            20,
            listOf(
                "claude-md-hierarchy" to
                    "Configure CLAUDE.md files with appropriate hierarchy, scoping, and modular organization",
                "slash-commands-and-skills" to "Create and configure custom slash commands and skills",
                "path-specific-rules" to "Apply path-specific rules for conditional convention loading",
                "plan-mode-or-direct-execution" to "Determine when to use plan mode vs direct execution",
                "iterative-refinement" to "Apply iterative refinement techniques for progressive improvement",
                "claude-code-in-ci-cd" to "Integrate Claude Code into CI/CD pipelines",
            ),
        ),
        Triple(
            "prompt-engineering-and-structured-output" to "Prompt Engineering & Structured Output",
            20,
            listOf(
                "explicit-criteria-prompts" to
                    "Design prompts with explicit criteria to improve precision and reduce false positives",
                "few-shot-prompting" to "Apply few-shot prompting to improve output consistency and quality",
                "structured-output-with-tool-use" to "Enforce structured output using tool use and JSON schemas",
                "validation-and-retry-loops" to
                    "Implement validation, retry, and feedback loops for extraction quality",
                "batch-processing" to "Design efficient batch processing strategies",
                "multi-pass-review" to "Design multi-instance and multi-pass review architectures",
            ),
        ),
        Triple(
            "context-management-and-reliability" to "Context Management & Reliability",
            15,
            listOf(
                "conversation-context" to
                    "Manage conversation context to preserve critical information across long interactions",
                "escalation-and-ambiguity" to "Design effective escalation and ambiguity resolution patterns",
                "error-propagation" to "Implement error propagation strategies across multi-agent systems",
                "large-codebase-context" to "Manage context effectively in large codebase exploration",
                "human-review-and-confidence" to "Design human review workflows and confidence calibration",
                "provenance-and-uncertainty" to
                    "Preserve information provenance and handle uncertainty in multi-source synthesis",
            ),
        ),
    )

    @Before
    fun shippedContentOnly() {
        assumeTrue("the content of -PexamContent is invented", System.getProperty("examContent") == null)
    }

    private fun exam(): Exam {
        val found = ExamContent().load().find { it.id == ARCHITECT }
        assertNotNull("no exam $ARCHITECT in the shipped content", found)
        return found!!
    }

    @Test
    fun `AC1 the Associate exam is listed first, then the Architect exam`() {
        assertEquals(listOf(ASSOCIATE, ARCHITECT), ExamContent().load().map { it.id })
    }

    @Test
    fun `AC2 the exam has its official name, 60 questions, 120 minutes and 2 mocks`() {
        val exam = exam()
        assertEquals(ARCHITECT_NAME, exam.name)
        assertEquals(Triple(60, 120, 2), Triple(exam.questionCount, exam.minutes, exam.mocks))
    }

    @Test
    fun `AC2 the exam has the five domains of the guide with their weights`() {
        assertEquals(
            blueprint.map { (domain, weight, _) -> Triple(domain.first, domain.second, weight) },
            exam().domains.map { Triple(it.id, it.name, it.weight) },
        )
    }

    @Test
    fun `AC2 the 30 task statements are the skills, with their ids and names`() {
        assertEquals(30, blueprint.sumOf { it.third.size })
        assertEquals(
            blueprint.map { it.third },
            exam().domains.map { domain -> domain.skills.map { it.id to it.name } },
        )
    }

    @Test
    fun `AC3a there are 150 cards, 5 for every skill`() {
        val exam = exam()
        assertEquals(150, exam.cards.size)
        val count = exam.cards.groupingBy { it.skill.id }.eachCount()
        val skills = blueprint.flatMap { it.third }.map { it.first }
        assertEquals(skills.associateWith { 5 }, skills.associateWith { count[it] ?: 0 })
    }

    @Test
    fun `AC3a the five domains have 35, 25, 30, 30 and 30 cards`() {
        val exam = exam()
        assertEquals(
            listOf(35, 25, 30, 30, 30),
            exam.domains.map { domain -> exam.cards.count { it.skill.domain.id == domain.id } },
        )
    }

    @Test
    fun `AC1 AC6 the section lists both exams and Cards of the second one offers its 150 cards`() = runTest {
        ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
            rig.act { open() }
            assertEquals(
                listOf("Claude Certified Associate - Foundations", ARCHITECT_NAME),
                rig.home.exams.map { it.name },
            )
            rig.act { openCards(ARCHITECT) }
            assertEquals(150, rig.setup.available)
        }
    }
}
