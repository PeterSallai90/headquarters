package app.headquarters.mobile.core.exam

/**
 * What the owner did with one question of a running quiz.
 *
 * @param ticked places of the ticked options in the content file, not in the shown order
 * @param explained the answer is closed and the explanation is shown
 * @param gaveUp "Show answer" closed it
 */
internal data class Answer(
    val ticked: Set<Int> = emptySet(),
    val explained: Boolean = false,
    val gaveUp: Boolean = false,
)

/**
 * One running quiz in Practice mode. It never changes: every step gives a new one.
 *
 * @param domains the chosen domains
 * @param orders for each question the shown order of its options, as places in the content file
 * @param answers one per question
 * @param index of the question shown now; the size of [questions] when the quiz is over
 */
internal data class QuizRound(
    val domains: List<Domain>,
    val questions: List<Question>,
    val orders: List<List<Int>>,
    val answers: List<Answer> = List(questions.size) { Answer() },
    val index: Int = 0,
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

    /** True when "Check" may be tapped. */
    val canCheck: Boolean
        get() {
            val answer = answers.getOrNull(index) ?: return false
            return !answer.explained && answer.ticked.size == question?.select
        }

    fun check() = if (canCheck) change { it.copy(explained = true) } else this

    fun showAnswer() = change { if (it.explained) it else it.copy(explained = true, gaveUp = true) }

    fun next() = if (answers.getOrNull(index)?.explained == true) copy(index = index + 1) else this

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
