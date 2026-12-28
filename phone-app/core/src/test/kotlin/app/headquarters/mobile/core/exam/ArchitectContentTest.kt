package app.headquarters.mobile.core.exam

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

private const val ASSOCIATE = "claude-associate-foundations"
private const val ARCHITECT = "claude-architect-foundations"
private const val ARCHITECT_NAME = "Claude Certified Architect - Foundations"

/**
 * The second exam (#178) as it ships in the app: its definition, its 150 cards, its 60 ordinary questions
 * (#195) and its two mock exams of 60 questions (#196). The rules for the text of a card are in
 * `CardCountsTest` and those for the text of a question in `OrdinaryQuestionCountsTest` and
 * `MockQuestionCountsTest`; all run for every exam. Running a mock is in `ShippedMockExamTest`.
 *
 * Questions of one mock may share their options and differ in the right answer (matched pairs): no rule here
 * or there looks for repeated options, only for repeated scenarios.
 * No message here may show a text of the content.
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

    private fun ordinary() = exam().questionBank.filter { it.pool == Pool.Ordinary }

    @Test
    fun `AC3b there are 60 ordinary questions, 2 for every skill`() {
        val questions = ordinary()
        assertEquals(60, questions.size)
        val count = questions.groupingBy { it.skill.id }.eachCount()
        val skills = blueprint.flatMap { it.third }.map { it.first }
        assertEquals(skills.associateWith { 2 }, skills.associateWith { count[it] ?: 0 })
    }

    @Test
    fun `AC3b the five domains have 14, 10, 12, 12 and 12 ordinary questions`() {
        val questions = ordinary()
        assertEquals(
            listOf(14, 10, 12, 12, 12),
            exam().domains.map { domain -> questions.count { it.skill.domain.id == domain.id } },
        )
    }

    @Test
    fun `AC3b at least 9 ordinary questions are select two`() {
        val two = ordinary().count { it.select == 2 }
        assertTrue("only $two are select two", two >= 9)
    }

    @Test
    fun `AC3b a quiz that asks for more of a domain than it holds is filled up by the others and says so`() =
        runTest {
            // Of 55 questions the first domain, 27 %, would get 15 and holds 14.
            val domainOf = ordinary().associate { it.id to it.skill.domain.id }
            val first = exam().domains.first().id
            ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
                rig.act { open() }
                rig.act { openQuiz(ARCHITECT) }
                assertEquals(60, rig.quizSetup.available)
                rig.number("55")
                assertEquals("Some chosen domains have too few questions. The others fill up.", rig.quizSetup.note)
                rig.start()
                val seen = mutableListOf<String>()
                while (rig.screen is ExamScreen.Question) {
                    assertTrue("the quiz does not end", seen.size < 100)
                    seen += rig.question.questionId
                    rig.showAnswer()
                    rig.next()
                }
                assertEquals(55, seen.toSet().size)
                assertEquals(14, seen.count { domainOf[it] == first })
            }
        }

    @Test
    fun `AC6 after a quiz of the second exam, Repeat my mistakes and History have it`() = runTest {
        ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
            rig.act { open() }
            rig.act { openQuiz(ARCHITECT) }
            rig.start()
            assertTrue("no quiz started", rig.screen is ExamScreen.Question)
            while (rig.screen is ExamScreen.Question) {
                rig.showAnswer()
                rig.next()
            }
            rig.toHome()
            rig.act { openRepeat(ARCHITECT) }
            assertEquals(10, rig.repeatChoice.quiz.count)
            rig.act { done() }
            rig.act { openHistory(ARCHITECT) }
            assertNull((rig.screen as ExamScreen.History).note)
        }
    }

    private fun mock(number: Int) = exam().questionBank.filter { it.pool == Pool.Mock(number) }

    private val skillIds = blueprint.flatMap { it.third }.map { it.first }

    @Test
    fun `AC3c each of the two mocks has 60 questions`() {
        assertEquals(listOf(60, 60), listOf(1, 2).map { mock(it).size })
    }

    @Test
    fun `AC3c the five domains have 16, 11, 12, 12 and 9 questions in each mock`() {
        for (number in 1..2) {
            val questions = mock(number)
            assertEquals(
                "mock $number",
                listOf(16, 11, 12, 12, 9),
                exam().domains.map { domain -> questions.count { it.skill.domain.id == domain.id } },
            )
        }
    }

    @Test
    fun `AC3c every skill is at least once in each mock`() {
        for (number in 1..2) {
            val found = mock(number).map { it.skill.id }.toSet()
            assertEquals("mock $number", emptyList<String>(), skillIds.filterNot { it in found })
        }
    }

    @Test
    fun `AC3c over both mocks a skill has 4 or 5 questions in domains 1 and 2, 4 in 3 and 4, 3 in 5`() {
        val count = (mock(1) + mock(2)).groupingBy { it.skill.id }.eachCount()
        val allowed = listOf(4..5, 4..5, 4..4, 4..4, 3..3)
        val wrong = blueprint.zip(allowed).flatMap { (domain, range) ->
            domain.third.map { (skill, _) -> Triple(skill, count[skill] ?: 0, range) }
        }.filterNot { (_, found, range) -> found in range }
        assertEquals(emptyList<Triple<String, Int, IntRange>>(), wrong)
    }

    @Test
    fun `AC3c at least 9 questions of each mock are select two`() {
        val two = listOf(1, 2).map { number -> mock(number).count { it.select == 2 } }
        assertTrue("select two in mock 1 and 2: $two", two.all { it >= 9 })
    }

    @Test
    fun `AC3c mock questions stay out of an ordinary quiz until their mock is taken`() = runTest {
        ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
            rig.act { open() }
            rig.act { openQuiz(ARCHITECT) }
            assertEquals(60, rig.quizSetup.available)
            rig.toHome()
            rig.act { openMock(ARCHITECT) }
            assertEquals(listOf(1), rig.mockSetup.offers.map { it.number })
            rig.act { startMock(1) }
            rig.finish()
            rig.toHome()
            rig.act { openQuiz(ARCHITECT) }
            assertEquals("mock 1 is taken, mock 2 is not", 120, rig.quizSetup.available)
        }
    }

    @Test
    fun `AC3c an ordinary quiz of all its questions has no mock question before a mock is taken`() = runTest {
        val mockIds = (mock(1) + mock(2)).map { it.id }.toSet()
        assertEquals("no mock questions to keep out", 120, mockIds.size)
        ExamRig(this, Fixture(), 1, ExamContent()).use { rig ->
            rig.act { open() }
            rig.act { openQuiz(ARCHITECT) }
            rig.number("60")
            rig.start()
            val seen = mutableSetOf<String>()
            while (rig.screen is ExamScreen.Question) {
                assertTrue("the quiz does not end", seen.size <= 60)
                seen += rig.question.questionId
                rig.showAnswer()
                rig.next()
            }
            assertEquals(60, seen.size)
            assertEquals(emptyList<String>(), seen.filter { it in mockIds })
        }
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
