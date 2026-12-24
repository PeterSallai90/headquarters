package app.headquarters.mobile.core.exam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NONE = "No mistakes to repeat"

/** "Repeat my mistakes" (#173, criteria 6 to 11). Mock questions stand in [mockFixture]. */
class RepeatMistakesTest {
    private fun mocks(body: ExamRig.() -> Unit) = examTest(mockFixture()) { body() }

    private fun q(domain: Int, n: Int) = questionId("skill-$domain-1", n)

    private fun c(domain: Int, n: Int) = cardId("skill-$domain-1", n)

    /** Five wrong questions in domains 1 and 2, one right one; four missed cards, one known. */
    private val wrong = listOf(q(1, 1), q(1, 2), q(1, 3), q(2, 1), q(2, 2))
    private val missedCards = listOf(c(1, 1), c(1, 2), c(3, 1), c(3, 2))

    private fun ExamRig.seedMisses() = seed(
        questions = wrong.associateWith { false } + (q(3, 1) to true),
        cards = mapOf(c(1, 1) to "unsure", c(1, 2) to "didnt-know", c(3, 1) to "unsure", c(3, 2) to "didnt-know") +
            (c(4, 1) to "knew"),
    )

    private fun ExamRig.startRepeatQuiz() {
        repeatQuizSetup()
        start()
    }

    private fun ExamRig.startRepeatCards() {
        repeatCardsSetup()
        start()
    }

    @Test
    fun `AC6 Quiz and Cards each name the number of items to repeat`() = mocks {
        seedMisses()
        setUpRepeat()
        assertEquals(RepeatOption(5, true, null), repeatChoice.quiz)
        assertEquals(RepeatOption(4, true, null), repeatChoice.cards)
        act { back() }
        assertTrue(screen is ExamScreen.Home)
    }

    @Test
    fun `AC6 a question checked wrong or shown is a miss, a right one is not`() = mocks {
        setUpQuiz()
        start()
        val checkedWrong = question.questionId
        answer(right = false)
        val shown = question.questionId
        showAnswer()
        next()
        answer()
        act { back() }
        act { leave() }
        assertEquals(2 to 0, missCounts())
        act { repeatQuiz() }
        start()
        assertEquals(setOf(checkedWrong, shown), playQuiz().toSet())
    }

    @Test
    fun `AC6 questions unanswered or unseen when the time runs out are misses`() = mocks {
        beginExam(minutes = 1)
        tickRight()
        pass(60_000)
        assertEquals(9 to 0, missCounts())
    }

    @Test
    fun `AC6 questions unanswered at Finish are misses`() = mocks {
        beginExam()
        tickRight()
        finish()
        assertEquals(9 to 0, missCounts())
    }

    @Test
    fun `AC6 a select two question with only one right tick is a miss`() = mocks {
        beginMock()
        var half: String? = null
        for (position in 1..70) {
            if (half == null && question.select == 2) {
                half = question.questionId
                tick(question.options.indexOfFirst { it.text == "Choice 1" })
            } else {
                tickRight()
            }
            if (position < 70) next()
        }
        finish()
        assertEquals(1 to 0, missCounts())
        act { repeatQuiz() }
        start()
        assertEquals(half, question.questionId)
    }

    @Test
    fun `AC6 a card rated Unsure or Didn't know is a miss, Knew it is not`() = mocks {
        setUp()
        start()
        val ratings = mutableMapOf<String, Rating>()
        play { id -> Rating.entries[ratings.size % 3].also { ratings[id] = it } }
        assertEquals(0 to 12, missCounts())
        act { repeatCards() }
        start()
        assertEquals(ratings.filterValues { it != Rating.Knew }.keys, play().toSet())
    }

    @Test
    fun `AC7 the quiz uses only the misses, all preselected, in Practice mode`() = mocks {
        seedMisses()
        repeatQuizSetup()
        assertTrue(quizSetup.allQuestions)
        assertNull(quizSetup.preset)
        assertEquals(5, quizSetup.available)
        assertEquals(5, quizSetup.roundSize)
        assertEquals(QuizMode.Practice, quizSetup.mode)
        start()
        assertEquals(QuizMode.Practice, question.mode)
        assertNull(question.mock)
        assertEquals(wrong.toSet(), playQuiz().toSet())
    }

    @Test
    fun `AC7 the ordinary quiz does not preselect all questions`() = mocks {
        setUpQuiz()
        assertFalse(quizSetup.allQuestions)
        assertEquals(10, quizSetup.preset)
    }

    @Test
    fun `AC7 Exam mode can be chosen`() = mocks {
        seedMisses()
        repeatQuizSetup()
        act { useMode(QuizMode.Exam) }
        start()
        assertEquals(QuizMode.Exam, question.mode)
        assertEquals(5, question.total)
    }

    @Test
    fun `AC7 topics and a smaller number can be chosen`() = mocks {
        seedMisses()
        repeatQuizSetup()
        only(1)
        assertEquals(3, quizSetup.roundSize)
        number("2")
        assertFalse(quizSetup.allQuestions)
        assertEquals(2, quizSetup.roundSize)
        start()
        val seen = playQuiz()
        assertEquals(2, seen.toSet().size)
        assertTrue(seen.all { it in wrong && domainOf(it) == 1 })
    }

    @Test
    fun `AC7 topics and a smaller number can be chosen for cards`() = mocks {
        seedMisses()
        repeatCardsSetup()
        assertTrue(setup.allCards)
        assertEquals(4, setup.roundSize)
        only(3)
        assertEquals(2, setup.available)
        number("1")
        start()
        val seen = play()
        assertEquals(1, seen.size)
        assertTrue(seen.single() == c(3, 1) || seen.single() == c(3, 2))
    }

    @Test
    fun `AC7 topics without a miss cannot start`() = mocks {
        seedMisses()
        repeatQuizSetup()
        only(6)
        assertFalse(quizSetup.startEnabled)
        assertEquals(NONE, quizSetup.note)
        repeatCardsSetup()
        only(6)
        assertFalse(setup.startEnabled)
        assertEquals(NONE, setup.note)
    }

    @Test
    fun `AC7 the misses are shuffled`() {
        val orders = (1..2).map { seed ->
            var order = emptyList<String>()
            examTest(mockFixture(), seed) {
                seed(questions = (1..10).associate { q(1, it) to false })
                startRepeatQuiz()
                order = playQuiz()
            }
            order
        }
        assertNotEquals(orders[0], orders[1])
    }

    @Test
    fun `AC8 a question answered right leaves the list and a wrong one stays`() = mocks {
        seedMisses()
        startRepeatQuiz()
        val right = question.questionId
        playQuiz { it == right }
        assertEquals(4 to 4, missCounts())
        act { repeatQuiz() }
        start()
        assertEquals(wrong.toSet() - right, playQuiz { false }.toSet())
        assertEquals(4 to 4, missCounts())
    }

    @Test
    fun `AC8 a card rated Knew it leaves the list, Unsure and Didn't know stay`() = mocks {
        seedMisses()
        startRepeatCards()
        var n = 0
        play { Rating.entries[n++.coerceAtMost(2)] }
        assertEquals(5 to 3, missCounts())
    }

    @Test
    fun `AC8 the latest result counts, whichever round gave it`() = mocks {
        seed(questions = mockIds(1).take(2).associateWith { false }, mocksTaken = listOf(1, 2))
        beginMock(1)
        finish()
        assertEquals(70 to 0, missCounts())
        beginMock(1)
        sitExam()
        assertEquals(0 to 0, missCounts())
    }

    @Test
    fun `AC8 a card known in an ordinary round leaves the list`() = mocks {
        seedMisses()
        setUp()
        start()
        play()
        assertEquals(5 to 0, missCounts())
    }

    @Test
    fun `AC9 without misses both are disabled with No mistakes to repeat`() = mocks {
        setUpRepeat()
        assertEquals(RepeatOption(0, false, NONE), repeatChoice.quiz)
        assertEquals(RepeatOption(0, false, NONE), repeatChoice.cards)
        act { repeatQuiz() }
        act { repeatCards() }
        assertTrue(screen is ExamScreen.RepeatChoice)
    }

    @Test
    fun `AC9 one kind can be disabled while the other is not`() = mocks {
        seed(cards = mapOf(c(1, 1) to "unsure"))
        setUpRepeat()
        assertEquals(RepeatOption(0, false, NONE), repeatChoice.quiz)
        assertEquals(RepeatOption(1, true, null), repeatChoice.cards)
    }

    @Test
    fun `AC9 results of items that are no longer in the content are no misses`() = mocks {
        seed(questions = mapOf("gone-q001" to false), cards = mapOf("gone-c001" to "unsure"))
        assertEquals(0 to 0, missCounts())
    }

    @Test
    fun `AC9 damaged results give no mistakes and a notice`() = mocks {
        folder.mkdirs()
        file.writeText("not json")
        assertEquals(0 to 0, missCounts())
        assertEquals("Earlier results could not be read. They start empty.", state.notice)
    }

    @Test
    fun `AC9 with 600 missed questions and 600 missed cards a round starts within 2 seconds`() {
        val content = fixture(List(6) { 100 })
        sixDomains().forEach { d ->
            content.questionFile(d.skills.first(), (1..100).map { question(d.skills.first(), it) })
        }
        examTest(content) {
            val questions = (1..6).flatMap { d -> (1..100).map { q(d, it) } }
            val cards = (1..6).flatMap { d -> (1..100).map { c(d, it) } }
            seed(questions.associateWith { false }, cards.associateWith { "unsure" })
            act { open() }

            var begin = System.nanoTime()
            startRepeatQuiz()
            var millis = (System.nanoTime() - begin) / 1_000_000
            assertEquals(600, question.total)
            assertTrue("$millis ms", millis < 2_000)

            act { back() }
            act { leave() }
            begin = System.nanoTime()
            startRepeatCards()
            millis = (System.nanoTime() - begin) / 1_000_000
            assertEquals(600, card.total)
            assertTrue("$millis ms", millis < 2_000)
        }
    }

    @Test
    fun `AC10 questions of a mock not yet taken never appear`() = mocks {
        val one = mockIds(1).first()
        val two = mockIds(2).first()
        seed(questions = mapOf(one to false, two to false, q(1, 1) to false), mocksTaken = listOf(2))
        assertEquals(2 to 0, missCounts())
        act { repeatQuiz() }
        start()
        assertEquals(setOf(two, q(1, 1)), playQuiz { false }.toSet())
    }

    @Test
    fun `AC10 a left mock adds no mistake`() = mocks {
        beginMock()
        tickWrong()
        next()
        act { back() }
        act { leave() }
        assertEquals(0 to 0, missCounts())
    }

    @Test
    fun `AC11 quiz and card results stored by earlier builds count`() = mocks {
        folder.mkdirs()
        // As #167 and #169 wrote it: no mock was taken.
        file.writeText(
            """{"version":1,"cards":{"${c(1, 1)}":{"rating":"didnt-know","at":5}},""" +
                """"questions":{"${q(1, 1)}":{"result":"wrong","at":6},"${q(1, 2)}":{"result":"right","at":7}},""" +
                """"mocksTaken":{}}""",
        )
        assertEquals(1 to 1, missCounts())
        assertNull(state.notice)
        setUpMock()
        assertEquals(listOf(1 to false), mockSetup.offers.map { it.number to it.seenBefore })
    }

    @Test
    fun `AC11 a file with card results only counts`() = mocks {
        folder.mkdirs()
        file.writeText("""{"version":1,"cards":{"${c(1, 1)}":{"rating":"unsure","at":5}}}""")
        assertEquals(0 to 1, missCounts())
        assertNull(state.notice)
    }
}
