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
}

private const val NOT_LOADED = "The exam practice content could not be loaded."
private const val DAMAGED = "Earlier results could not be read. They start empty."
private const val NOT_STORED = "This result could not be stored."
private const val MAX_DIGITS = 4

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
    /** One write at a time, in the order of the ratings. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private val writes = work.limitedParallelism(1)
    private val shown = MutableStateFlow(ExamState(ExamScreen.Loading))

    val state: StateFlow<ExamState> = shown.asStateFlow()

    /** Null until the first opening has read it. */
    private var exams: List<Exam>? = null
    private var loading = false
    private var damaged = false
    private var unstored = false

    /** The setup that is shown, and the round that runs. */
    private var setup: Choice? = null
    private var round: Pair<Exam, CardRound>? = null

    private data class Choice(val exam: Exam, val ticked: Set<String>, val all: Boolean = true, val number: String = "")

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

    fun toggleDomain(domainId: String) = change {
        it.copy(ticked = if (domainId in it.ticked) it.ticked - domainId else it.ticked + domainId)
    }

    fun useAll() = change { it.copy(all = true) }

    fun useOwnNumber() = change { it.copy(all = false) }

    fun setNumber(text: String) = change { it.copy(number = text.filter { c -> c in '0'..'9' }.take(MAX_DIGITS)) }

    fun start() {
        val choice = setup ?: return
        val asked = setupOf(choice)
        if (!asked.startEnabled) return
        val domains = choice.exam.domains.filter { it.id in choice.ticked }
        val drawn = draw(choice.exam.cards, domains, asked.roundSize, random)
        setup = null
        round = choice.exam to CardRound(domains, drawn.items)
        showRound()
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
        store(exam.id, cardId, rating, now())
        round = exam to running.rate(rating)
        showRound()
    }

    /** One step back inside the section. A running round asks first. */
    fun back() {
        if (round?.second?.card != null) {
            shown.value = shown.value.copy(confirmLeave = true)
        } else if (shown.value.screen is ExamScreen.Setup || shown.value.screen is ExamScreen.Result) {
            home()
        }
    }

    /** "Leave" a round. The ratings already given stay stored. */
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
        shown.value = ExamState(ExamScreen.Home(all.map { ExamEntry(it.id, it.name) }), DAMAGED.takeIf { damaged })
    }

    private fun change(with: (Choice) -> Choice) {
        setup?.let { choose(with(it)) }
    }

    private fun choose(choice: Choice) {
        setup = choice
        shown.value = ExamState(setupOf(choice), DAMAGED.takeIf { damaged })
    }

    private fun setupOf(choice: Choice): ExamScreen.Setup {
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
            domains = choice.exam.domains.map { DomainChoice(it.id, it.name, it.id in choice.ticked) },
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

    private fun store(examId: String, cardId: String, rating: Rating, at: Long) {
        scope.launch {
            val stored = withContext(writes) { runCatching { results.rate(examId, cardId, rating, at) }.isSuccess }
            if (!stored) {
                unstored = true
                val screen = shown.value.screen
                if (screen is ExamScreen.Card || screen is ExamScreen.Result) {
                    shown.value = shown.value.copy(notice = NOT_STORED)
                }
            }
        }
    }
}
