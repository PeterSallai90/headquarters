package app.headquarters.mobile.core.exam

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Practice explains each question at once; Exam only after the quiz. */
@Serializable
enum class QuizMode {
    @SerialName("practice")
    Practice,

    @SerialName("exam")
    Exam,
}

/**
 * What the owner did with one question of a running quiz.
 *
 * @param ticked places of the ticked options in the content file, not in the shown order
 * @param explained the answer is closed and the explanation is shown
 * @param gaveUp it counts as not right whatever is ticked: "Show answer", or time-out before "Check"
 * @param checkedInTime false only for a Practice question still open when the time ran out
 * @param flagged marked to look at again, in Exam mode
 */
internal data class Answer(
    val ticked: Set<Int> = emptySet(),
    val explained: Boolean = false,
    val gaveUp: Boolean = false,
    val flagged: Boolean = false,
    val checkedInTime: Boolean = true,
)

/**
 * One quiz. It never changes: every step gives a new one.
 *
 * @param domains the chosen domains
 * @param orders for each question the shown order of its options, as places in the content file
 * @param answers one per question
 * @param index of the question shown now; the size of [questions] when the quiz is over
 * @param deadline when the time is over, on the clock that measures it; null without a time limit
 * @param inOverview the list of all questions is shown instead of the question
 * @param mock the mock exam this quiz is, null for any other quiz
 * @param repeat the quiz repeats mistakes
 */
internal data class QuizRound(
    val domains: List<Domain>,
    val questions: List<Question>,
    val orders: List<List<Int>>,
    val answers: List<Answer> = List(questions.size) { Answer() },
    val index: Int = 0,
    val mode: QuizMode = QuizMode.Practice,
    val deadline: Long? = null,
    val timeRanOut: Boolean = false,
    val inOverview: Boolean = false,
    val mock: MockOffer? = null,
    val repeat: Boolean = false,
) {
    /** The question shown now, null when the quiz is over. */
    val question: Question? get() = questions.getOrNull(index)

    /** Only for a closed answer: exactly the right options, without "Show answer". */
    fun isRight(i: Int): Boolean {
        val answer = answers[i]
        val correct = questions[i].options.indices.filter { questions[i].options[it].correct }.toSet()
        return !answer.gaveUp && answer.ticked == correct
    }

    /** A tap on the option at [shown]. With "select 1" the tick moves; otherwise a full choice stays. */
    fun toggle(shown: Int): QuizRound {
        val select = question?.select ?: return this
        val option = orders[index].getOrNull(shown) ?: return this
        return change { answer ->
            val ticked = answer.ticked
            when {
                answer.explained -> answer
                option in ticked -> answer.copy(ticked = ticked - option)
                select == 1 -> answer.copy(ticked = setOf(option))
                ticked.size < select -> answer.copy(ticked = ticked + option)
                else -> answer
            }
        }
    }

    /** A question is answered when it has exactly the stated number of ticks. */
    fun isAnswered(i: Int) = answers[i].ticked.size == questions[i].select

    /** True when "Check" may be tapped. */
    val canCheck: Boolean
        get() {
            val answer = answers.getOrNull(index) ?: return false
            return mode == QuizMode.Practice && !answer.explained && isAnswered(index)
        }

    fun check() = if (canCheck) change { it.copy(explained = true) } else this

    fun showAnswer() = change {
        if (mode == QuizMode.Exam || it.explained) it else it.copy(explained = true, gaveUp = true)
    }

    /** In Exam mode it needs no answer and stays on the last question. */
    fun next(): QuizRound = when (mode) {
        QuizMode.Practice -> if (answers.getOrNull(index)?.explained == true) copy(index = index + 1) else this
        QuizMode.Exam -> if (index < questions.lastIndex) copy(index = index + 1) else this
    }

    /** "Back", only in Exam mode. */
    fun previous() = if (mode == QuizMode.Exam && index > 0) copy(index = index - 1) else this

    fun flag() = if (mode == QuizMode.Exam) change { it.copy(flagged = !it.flagged) } else this

    fun overview() = if (mode == QuizMode.Exam) copy(inOverview = true) else this

    fun closeOverview() = copy(inOverview = false)

    /** To the question at [position], counted from 1. */
    fun jump(position: Int) =
        if (position - 1 in questions.indices) copy(index = position - 1, inOverview = false) else this

    /**
     * The quiz is over and every answer is closed. In Practice mode what was not checked counts as not
     * right; in Exam mode the ticks count.
     */
    fun end(ranOut: Boolean) = copy(
        answers = answers.map {
            val missed = mode == QuizMode.Practice
            if (it.explained) it else it.copy(explained = true, gaveUp = missed, checkedInTime = !missed)
        },
        index = questions.size,
        inOverview = false,
        timeRanOut = ranOut,
    )

    private fun change(with: (Answer) -> Answer): QuizRound {
        val answer = answers.getOrNull(index) ?: return this
        return copy(answers = answers.toMutableList().also { it[index] = with(answer) })
    }
}

/** The questions a quiz may draw from: the ordinary pool and the mocks that were taken. */
internal fun openQuestions(exam: Exam, results: StoredResults): List<Question> =
    exam.questionBank.filter {
        when (val pool = it.pool) {
            Pool.Ordinary -> true
            is Pool.Mock -> pool.number.toString() in results.mocksTaken
        }
    }
