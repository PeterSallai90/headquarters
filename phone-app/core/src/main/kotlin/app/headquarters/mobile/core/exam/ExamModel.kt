package app.headquarters.mobile.core.exam

import kotlin.random.Random
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class ExamState(val screen: ExamScreen, val notice: String? = null, val confirmLeave: Boolean = false)

data class ExamEntry(val id: String, val name: String)

data class DomainChoice(val id: String, val name: String, val ticked: Boolean)

data class RatingRow(val rating: Rating, val count: Int, val percent: Int)

data class DomainResult(val name: String, val ratings: List<RatingRow>)

data class DomainScore(val name: String, val correct: Int, val total: Int, val percent: Int)

/** An answer option in its shown place. [correct] and [reason] are null until the question is explained. */
data class AnswerOption(val text: String, val ticked: Boolean, val correct: Boolean?, val reason: String?)

data class ReviewedQuestion(
    val questionId: String,
    val scenario: String,
    val options: List<AnswerOption>,
    val right: Boolean,
    val source: SourceLink,
)

sealed interface ExamScreen {
    data object Loading : ExamScreen

    data class Failed(val text: String) : ExamScreen

    data class Home(val exams: List<ExamEntry>) : ExamScreen

    /**
     * The choice before a card round. [number] is what was typed for "Own number", [available] the
     * cards of the ticked domains, [note] why the round is not as asked.
     */
    data class Setup(
        val domains: List<DomainChoice>,
        val allCards: Boolean,
        val number: String,
        val available: Int,
        val roundSize: Int,
        val note: String?,
        val startEnabled: Boolean,
    ) : ExamScreen

    /** [position] counts from 1. */
    data class Card(
        val cardId: String,
        val position: Int,
        val total: Int,
        val front: String,
        val back: String,
        val skill: String,
        val source: SourceLink,
        val turned: Boolean,
    ) : ExamScreen

    data class Result(
        val total: Int,
        val ratings: List<RatingRow>,
        val domains: List<DomainResult>,
        val weakSkills: List<SkillResult>,
    ) : ExamScreen

    /** The choice before a quiz. [preset] is null for "Own number", then [number] is what was typed. */
    data class QuizSetup(
        val domains: List<DomainChoice>,
        val preset: Int?,
        val number: String,
        val available: Int,
        val roundSize: Int,
        val note: String?,
        val startEnabled: Boolean,
    ) : ExamScreen

    /** [position] counts from 1. [right] and [source] are null until the question is [explained]. */
    data class Question(
        val questionId: String,
        val position: Int,
        val total: Int,
        val scenario: String,
        val select: Int,
        val options: List<AnswerOption>,
        val checkEnabled: Boolean,
        val explained: Boolean,
        val right: Boolean?,
        val source: SourceLink?,
    ) : ExamScreen

    /** [domains] is empty when only one domain was chosen. */
    data class QuizResult(
        val total: Int,
        val correct: Int,
        val percent: Int,
        val domains: List<DomainScore>,
        val weakSkills: List<SkillResult>,
    ) : ExamScreen

    data class Review(val questions: List<ReviewedQuestion>) : ExamScreen
}

private const val NOT_LOADED = "The exam practice content could not be loaded."
private const val DAMAGED = "Earlier results could not be read. They start empty."
private const val NOT_STORED = "This result could not be stored."
private const val MAX_DIGITS = 4

/** The numbers of questions that can be tapped; the first is chosen at the start. */
private val PRESETS = listOf(10, 20, 40)

/**
 * Screen state and actions of "Exam practice". It needs no PC, no key and no network. Used from the
 * main thread only; files are read and written on [work].
 */
class ExamModel(
    private val content: ExamContent,
    private val results: ResultStore,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val random: Random = Random.Default,
    private val now: () -> Long,
) {
    /** One write at a time, in the order of the answers. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private val writes = work.limitedParallelism(1)
    private val shown = MutableStateFlow(ExamState(ExamScreen.Loading))

    val state: StateFlow<ExamState> = shown.asStateFlow()

    /** Null until the first opening has read it. */
    private var exams: List<Exam>? = null
    private var loading = false
    private var damaged = false
    private var unstored = false

    /** The setup that is shown, and the card round or the quiz that runs. */
    private var setup: Choice? = null
    private var round: Pair<Exam, CardRound>? = null
    private var quiz: Pair<Exam, QuizRound>? = null

    /** What only the setup of a quiz has. [preset] is null for "Own number". */
    private data class QuizChoice(val open: List<Question>, val answered: Set<String>, val preset: Int? = PRESETS.first())

    /** @param quiz null for the setup of "Cards", which has [all] instead of a preset */
    private data class Choice(
        val exam: Exam,
        val ticked: Set<String>,
        val all: Boolean = true,
        val number: String = "",
        val quiz: QuizChoice? = null,
    )

    /** Loads once. A running round is never reset: Android may recreate the screen at any time. */
    fun open() {
        if (exams != null || loading) return
        loading = true
        shown.value = ExamState(ExamScreen.Loading)
        scope.launch {
            val read = runCatching {
                withContext(work) {
                    val all = content.load()
                    all to all.count { runCatching { results.load(it.id).damaged }.getOrDefault(true) }
                }
            }
            loading = false
            val loaded = read.getOrNull()
            if (loaded == null) {
                shown.value = ExamState(ExamScreen.Failed(NOT_LOADED))
            } else {
                exams = loaded.first
                damaged = loaded.second > 0
                home()
            }
        }
    }

    /** "Cards" of one exam: all its domains are ticked. */
    fun openCards(examId: String) {
        if (shown.value.screen !is ExamScreen.Home) return
        val exam = exams?.find { it.id == examId } ?: return
        unstored = false
        choose(Choice(exam, exam.domains.map { it.id }.toSet()))
    }

    /** "Quiz" of one exam: all its domains are ticked. The stored results are read first. */
    fun openQuiz(examId: String) {
        if (shown.value.screen !is ExamScreen.Home) return
        val exam = exams?.find { it.id == examId } ?: return
        scope.launch {
            // Behind the pending writes, so the latest answers count.
            val read = withContext(writes) { runCatching { results.load(exam.id) }.getOrNull() }
            // Something else was opened meanwhile.
            if (shown.value.screen !is ExamScreen.Home) return@launch
            val stored = read ?: StoredResults(emptyMap(), emptyMap(), emptyMap(), damaged = true)
            if (stored.damaged) damaged = true
            unstored = false
            val quizChoice = QuizChoice(openQuestions(exam, stored), stored.questions.keys)
            choose(Choice(exam, exam.domains.map { it.id }.toSet(), quiz = quizChoice))
        }
    }

    fun toggleDomain(domainId: String) = change {
        it.copy(ticked = if (domainId in it.ticked) it.ticked - domainId else it.ticked + domainId)
    }

    fun useAll() = change { it.copy(all = true) }

    fun usePreset(number: Int) = change {
        if (number in PRESETS) it.copy(quiz = it.quiz?.copy(preset = number)) else it
    }

    fun useOwnNumber() = change { it.copy(all = false, quiz = it.quiz?.copy(preset = null)) }

    fun setNumber(text: String) = change { it.copy(number = text.filter { c -> c in '0'..'9' }.take(MAX_DIGITS)) }

    fun start() {
        val choice = setup ?: return
        val domains = choice.exam.domains.filter { it.id in choice.ticked }
        val asked = choice.quiz
        if (asked == null) {
            val cards = cardSetupOf(choice)
            if (!cards.startEnabled) return
            val drawn = draw(choice.exam.cards, domains, cards.roundSize, random)
            setup = null
            round = choice.exam to CardRound(domains, drawn.items)
            showRound()
        } else {
            val shownSetup = quizSetupOf(choice, asked)
            if (!shownSetup.startEnabled) return
            val drawn = draw(asked.open, domains, shownSetup.roundSize, random) {
                if (it.id in asked.answered) 1 else 0
            }
            setup = null
            val orders = drawn.items.map { it.options.indices.shuffled(random) }
            quiz = choice.exam to QuizRound(domains, drawn.items, orders)
            showQuiz()
        }
    }

    /** A tap on the card. */
    fun turn() {
        val (exam, running) = round ?: return
        if (shown.value.confirmLeave) return
        round = exam to running.turn()
        showRound()
    }

    /** Ignored unless [cardId] is the card shown and it is turned, so a double tap rates one card. */
    fun rate(cardId: String, rating: Rating) {
        val (exam, running) = round ?: return
        if (running.card?.id != cardId || !running.turned || shown.value.confirmLeave) return
        val at = now()
        store { results.rate(exam.id, cardId, rating, at) }
        round = exam to running.rate(rating)
        showRound()
    }

    /** Ignored unless [questionId] is the question shown, as are the three actions below. */
    fun toggleOption(questionId: String, index: Int) = answering(questionId) { _, running -> running.toggle(index) }

    fun check(questionId: String) = answering(questionId) { exam, running ->
        close(exam, running, running.check())
    }

    fun showAnswer(questionId: String) = answering(questionId) { exam, running ->
        close(exam, running, running.showAnswer())
    }

    fun next(questionId: String) = answering(questionId) { _, running -> running.next() }

    /** From the result of a quiz to all its questions. */
    fun review() {
        val running = quiz?.second ?: return
        if (shown.value.screen !is ExamScreen.QuizResult) return
        shown.value = ExamState(reviewOf(running), NOT_STORED.takeIf { unstored })
    }

    /** One step back inside the section. A running round or quiz asks first. */
    fun back() {
        val screen = shown.value.screen
        when {
            round?.second?.card != null || quiz?.second?.question != null ->
                shown.value = shown.value.copy(confirmLeave = true)
            screen is ExamScreen.Review -> showQuiz()
            screen is ExamScreen.Setup || screen is ExamScreen.QuizSetup ||
                screen is ExamScreen.Result || screen is ExamScreen.QuizResult -> home()
        }
    }

    /** "Leave" a round or quiz. What was rated or checked stays stored. */
    fun leave() = home()

    /** "Keep going". */
    fun keepGoing() {
        shown.value = shown.value.copy(confirmLeave = false)
    }

    /** "Done" below a result. */
    fun done() = home()

    private fun home() {
        val all = exams ?: return
        setup = null
        round = null
        quiz = null
        shown.value = ExamState(ExamScreen.Home(all.map { ExamEntry(it.id, it.name) }), DAMAGED.takeIf { damaged })
    }

    private fun change(with: (Choice) -> Choice) {
        setup?.let { choose(with(it)) }
    }

    private fun choose(choice: Choice) {
        setup = choice
        val screen = choice.quiz?.let { quizSetupOf(choice, it) } ?: cardSetupOf(choice)
        shown.value = ExamState(screen, DAMAGED.takeIf { damaged })
    }

    private fun domainChoices(choice: Choice) =
        choice.exam.domains.map { DomainChoice(it.id, it.name, it.id in choice.ticked) }

    private fun quizSetupOf(choice: Choice, quizChoice: QuizChoice): ExamScreen.QuizSetup {
        val domains = choice.exam.domains.filter { it.id in choice.ticked }
        val perDomain = quizChoice.open.groupingBy { it.skill.domain.id }.eachCount()
        val room = domains.map { perDomain[it.id] ?: 0 }
        val available = room.sum()
        val asked = quizChoice.preset ?: choice.number.toIntOrNull() ?: 0
        val size = minOf(asked, available)
        // A chosen domain without any question counts as too few, too.
        val filledUp = size > 0 &&
            (0 in room || draw(quizChoice.open, domains, size, Random(0)).filledUp)
        val note = when {
            choice.ticked.isEmpty() -> "Tick at least one domain."
            available == 0 -> "No question available for this choice."
            asked == 0 -> "Enter how many questions you want."
            asked > available ->
                "Only $available ${if (available == 1) "question" else "questions"} for this choice. " +
                    "The quiz has $available."
            filledUp -> "Some chosen domains have too few questions. The others fill up."
            else -> null
        }
        return ExamScreen.QuizSetup(
            domains = domainChoices(choice),
            preset = quizChoice.preset,
            number = choice.number,
            available = available,
            roundSize = size,
            note = note,
            startEnabled = size > 0,
        )
    }

    private fun cardSetupOf(choice: Choice): ExamScreen.Setup {
        val available = choice.exam.cards.count { it.skill.domain.id in choice.ticked }
        val own = choice.number.toIntOrNull() ?: 0
        val size = if (choice.all) available else minOf(own, available)
        val note = when {
            choice.ticked.isEmpty() -> "Tick at least one domain."
            available == 0 -> "No cards for this choice yet"
            !choice.all && own == 0 -> "Enter how many cards you want."
            !choice.all && own > available ->
                "Only $available ${if (available == 1) "card" else "cards"} for this choice. The round has $available."
            else -> null
        }
        return ExamScreen.Setup(
            domains = domainChoices(choice),
            allCards = choice.all,
            number = choice.number,
            available = available,
            roundSize = size,
            note = note,
            startEnabled = size > 0,
        )
    }

    private fun showRound() {
        val running = round?.second ?: return
        val card = running.card
        val screen = if (card == null) {
            resultOf(running)
        } else {
            ExamScreen.Card(
                card.id,
                running.ratings.size + 1,
                running.cards.size,
                card.front,
                card.back,
                card.skill.name,
                card.source,
                running.turned,
            )
        }
        shown.value = ExamState(screen, NOT_STORED.takeIf { unstored })
    }

    private fun resultOf(running: CardRound): ExamScreen.Result {
        val rated = running.cards.zip(running.ratings)
        fun rows(part: List<Pair<Card, Rating>>) = Rating.entries.map { rating ->
            val count = part.count { it.second == rating }
            RatingRow(rating, count, percent(count, part.size))
        }
        return ExamScreen.Result(
            total = rated.size,
            ratings = rows(rated),
            domains = perDomain(rated, running.domains) { it.first.skill }
                .map { (domain, part) -> DomainResult(domain.name, rows(part)) },
            weakSkills = weakSkills(rated.map { Outcome(it.first.skill, it.second == Rating.Knew) }, running.domains),
        )
    }

    private fun answering(questionId: String, step: (Exam, QuizRound) -> QuizRound) {
        val (exam, running) = quiz ?: return
        if (running.question?.id != questionId || shown.value.confirmLeave) return
        quiz = exam to step(exam, running)
        showQuiz()
    }

    /** Stores the result when this step closed the answer. */
    private fun close(exam: Exam, before: QuizRound, after: QuizRound): QuizRound {
        val index = after.index
        val question = after.question
        if (question != null && !before.answers[index].explained && after.answers[index].explained) {
            val right = after.isRight(index)
            val at = now()
            store { results.answer(exam.id, question.id, right, at) }
        }
        return after
    }

    private fun showQuiz() {
        val running = quiz?.second ?: return
        val question = running.question
        val screen = if (question == null) {
            quizResultOf(running)
        } else {
            val explained = running.answers[running.index].explained
            ExamScreen.Question(
                questionId = question.id,
                position = running.index + 1,
                total = running.questions.size,
                scenario = question.scenario,
                select = question.select,
                options = optionsOf(running, running.index),
                checkEnabled = running.canCheck,
                explained = explained,
                right = if (explained) running.isRight(running.index) else null,
                source = question.source.takeIf { explained },
            )
        }
        shown.value = ExamState(screen, NOT_STORED.takeIf { unstored })
    }

    private fun optionsOf(running: QuizRound, index: Int): List<AnswerOption> {
        val answer = running.answers[index]
        return running.orders[index].map { place ->
            val option = running.questions[index].options[place]
            AnswerOption(
                option.text,
                place in answer.ticked,
                option.correct.takeIf { answer.explained },
                option.reason.takeIf { answer.explained },
            )
        }
    }

    private fun quizResultOf(running: QuizRound): ExamScreen.QuizResult {
        val answered = running.questions.indices.map { Outcome(running.questions[it].skill, running.isRight(it)) }
        val correct = answered.count { it.known }
        return ExamScreen.QuizResult(
            total = answered.size,
            correct = correct,
            percent = percent(correct, answered.size),
            domains = perDomain(answered, running.domains) { it.skill }.map { (domain, part) ->
                val right = part.count { it.known }
                DomainScore(domain.name, right, part.size, percent(right, part.size))
            },
            weakSkills = weakSkills(answered, running.domains),
        )
    }

    private fun reviewOf(running: QuizRound) = ExamScreen.Review(
        running.questions.mapIndexed { i, question ->
            ReviewedQuestion(question.id, question.scenario, optionsOf(running, i), running.isRight(i), question.source)
        },
    )

    private fun store(write: () -> Unit) {
        scope.launch {
            val stored = withContext(writes) { runCatching(write).isSuccess }
            unstored = !stored
            when (shown.value.screen) {
                is ExamScreen.Card, is ExamScreen.Result, is ExamScreen.Question,
                is ExamScreen.QuizResult, is ExamScreen.Review,
                -> shown.value = shown.value.copy(notice = NOT_STORED.takeIf { unstored })
                else -> {}
            }
        }
    }
}
