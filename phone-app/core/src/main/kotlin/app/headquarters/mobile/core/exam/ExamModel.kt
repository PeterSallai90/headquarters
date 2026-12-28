package app.headquarters.mobile.core.exam

import java.time.ZoneId
import kotlin.random.Random
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * @param confirmFinish the text of the "Finish" dialog while it is open
 * @param confirmDiscard the question before a saved round is thrown away
 * @param reportDialog the note of a report while it is open
 */
data class ExamState(
    val screen: ExamScreen,
    val notice: String? = null,
    val confirmLeave: Boolean = false,
    val confirmFinish: String? = null,
    val confirmDiscard: DiscardDialog? = null,
    val reportDialog: ReportDialog? = null,
)

/** [saved] when the item had a report already, so it can be removed. [error] after a save that failed. */
data class ReportDialog(val itemId: String, val note: String, val saved: Boolean, val error: String? = null)

/** One report in "Reported items": [kind] is "Question" or "Card". There is no text of the item in it. */
data class ReportRow(
    val examId: String,
    val exam: String,
    val kind: String,
    val id: String,
    val date: String,
    val note: String,
)

data class DiscardDialog(val title: String, val text: String, val confirm: String)

/**
 * A saved round on the first screen: [label] is "mock exam 1" or "quiz", [position] counts from 1,
 * [timeLeft] is null without a time limit.
 */
data class SavedOffer(val label: String, val position: Int, val total: Int, val timeLeft: String?)

/** The time limit of a quiz: none, as fast as in the exam, or minutes of one's own. */
enum class TimeLimit { None, ExamPace, Own }

data class OverviewItem(val position: Int, val answered: Boolean, val flagged: Boolean)

data class ExamEntry(val id: String, val name: String, val saved: SavedOffer? = null)

data class DomainChoice(val id: String, val name: String, val ticked: Boolean)

data class RatingRow(val rating: Rating, val count: Int, val percent: Int)

data class DomainResult(val name: String, val ratings: List<RatingRow>)

data class DomainScore(val name: String, val correct: Int, val total: Int, val percent: Int)

/** A mock exam that can be started. [seenBefore] when it was taken already. */
data class MockOffer(val number: Int, val seenBefore: Boolean)

/** How many mistakes of one kind there are to repeat. [note] says why it cannot be chosen. */
data class RepeatOption(val count: Int, val enabled: Boolean, val note: String?)

/** One round in the history: its end, its kind and "8 of 11 (73 %)". */
data class HistoryRow(val date: String, val kind: String, val score: String)

/** The rounds of one domain, newest first. [note] says that there are none. */
data class HistoryDomain(val name: String, val rounds: List<HistoryRow>, val note: String?)

/** An answer option in its shown place. [correct] and [reason] are null until the question is explained. */
data class AnswerOption(val text: String, val ticked: Boolean, val correct: Boolean?, val reason: String?)

/** [position] is the number of the question in the quiz, from 1. */
data class ReviewedQuestion(
    val questionId: String,
    val position: Int,
    val scenario: String,
    val options: List<AnswerOption>,
    val right: Boolean,
    val source: SourceLink,
    val checkedInTime: Boolean,
    val reported: Boolean = false,
)

sealed interface ExamScreen {
    data object Loading : ExamScreen

    data class Failed(val text: String) : ExamScreen

    /** [reports] counts the reported items of all exams. */
    data class Home(val exams: List<ExamEntry>, val reports: Int = 0) : ExamScreen

    /** "Reported items", newest first. */
    data class Reports(val rows: List<ReportRow>) : ExamScreen

    /** The results over time by domain. [domains] is empty before the first round, see [note]. */
    data class History(val domains: List<HistoryDomain>, val note: String?) : ExamScreen

    /** "All rounds" of the history, newest first. */
    data class HistoryRounds(val rounds: List<HistoryRow>) : ExamScreen

    /** Before a mock exam. There is nothing to choose; [offers] is empty when there is no mock, see [note]. */
    data class MockSetup(val offers: List<MockOffer>, val info: String, val note: String?) : ExamScreen

    /** "Repeat my mistakes": as a quiz or as cards. */
    data class RepeatChoice(val quiz: RepeatOption, val cards: RepeatOption) : ExamScreen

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
        /** The round repeats mistakes. */
        val repeat: Boolean,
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
        val reported: Boolean = false,
    ) : ExamScreen

    data class Result(
        val total: Int,
        val ratings: List<RatingRow>,
        val domains: List<DomainResult>,
        val weakSkills: List<SkillResult>,
    ) : ExamScreen

    /**
     * The choice before a quiz. [preset] is null for "Own number", then [number] is what was typed, and
     * for all questions ([allQuestions], only when mistakes are repeated).
     */
    data class QuizSetup(
        val domains: List<DomainChoice>,
        val preset: Int?,
        val number: String,
        val available: Int,
        val roundSize: Int,
        val note: String?,
        val startEnabled: Boolean,
        val mode: QuizMode,
        val timeLimit: TimeLimit,
        /** Typed for "Own minutes". */
        val minutes: String,
        /** What "Start" will use; null for no limit or a wrong own number. */
        val limitMinutes: Int?,
        val timeNote: String?,
        val allQuestions: Boolean,
        /** The quiz repeats mistakes. */
        val repeat: Boolean,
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
        val mode: QuizMode,
        val flagged: Boolean,
        /** Null without a time limit. */
        val timeLeft: String?,
        /** The number of the mock exam; null for any other quiz. */
        val mock: Int?,
        /** The mock exam was taken before, so leaving it changes nothing. */
        val mockTaken: Boolean,
        /** Only shown once the question is explained. */
        val reported: Boolean = false,
    ) : ExamScreen

    /** All questions of a running Exam mode quiz. [current] is the position of the one shown before. */
    data class Overview(val questions: List<OverviewItem>, val current: Int, val timeLeft: String?) : ExamScreen

    /** [domains] is empty when only one domain was chosen. */
    data class QuizResult(
        val total: Int,
        val correct: Int,
        val percent: Int,
        val domains: List<DomainScore>,
        val weakSkills: List<SkillResult>,
        val timeRanOut: Boolean,
    ) : ExamScreen

    /** [questions] are those shown; [total] is the number of questions of the quiz. */
    data class Review(val questions: List<ReviewedQuestion>, val onlyWrong: Boolean, val total: Int) : ExamScreen
}

private const val NOT_LOADED = "The exam practice content could not be loaded."
private const val DAMAGED = "Earlier results could not be read. They start empty."
private const val NOT_STORED = "This result could not be stored."
private const val NOT_SAVED = "This round could not be saved."
private const val HISTORY_DAMAGED = "The history could not be read. It starts empty."
private const val NOT_IN_HISTORY = "This round could not be added to the history."
private const val REPORTS_DAMAGED = "The reports could not be read. They start empty."
private const val REPORT_NOT_SAVED = "This report could not be saved."
private const val REPORT_NOT_REMOVED = "A report could not be removed."
private const val CHANGED = "The saved quiz cannot be continued because its questions changed."
private const val UNREADABLE = "The saved quiz could not be read and was set aside."
private const val MAX_DIGITS = 4
private const val MAX_MINUTES = 240
private const val WRONG_MINUTES = "Enter from 1 to 240 minutes."
private const val MINUTE_MILLIS = 60_000L
private const val NO_MOCK = "No mock exam yet."
private const val NO_MISTAKES = "No mistakes to repeat"

/** "m:ss", from one hour "h:mm:ss". A started second counts as whole. */
private fun clockText(millis: Long): String {
    val seconds = (millis.coerceAtLeast(0) + 999) / 1_000
    val hours = seconds / 3_600
    val minutes = seconds / 60 % 60
    val rest = "${seconds % 60}".padStart(2, '0')
    return if (hours > 0) "$hours:${"$minutes".padStart(2, '0')}:$rest" else "$minutes:$rest"
}

/** The numbers of questions that can be tapped; the first is chosen at the start. */
private val PRESETS = listOf(10, 20, 40)

/** The same warning that "Leave" gives for this kind of round. */
private fun discardDialog(running: QuizRound, confirm: String): DiscardDialog {
    val mock = running.mock
    val title = if (mock == null) "Discard the saved quiz?" else "Discard the saved mock exam?"
    val text = when {
        mock?.seenBefore == true -> "Nothing from this attempt is stored. The mock exam stays taken."
        mock != null -> "The questions you have seen are then no longer new. The mock exam stays not taken."
        running.mode == QuizMode.Exam -> "Nothing from this quiz is stored."
        else -> "The questions you checked stay stored."
    }
    return DiscardDialog(title, text, confirm)
}

/**
 * Screen state and actions of "Exam practice". It needs no PC, no key and no network. Used from the
 * main thread only; files are read and written on [work].
 *
 * [elapsed] is in milliseconds, counts through sleep and never jumps; only it measures a time limit.
 * [now] is the wall clock of the stored results. There is no timer here: the screen calls [tick].
 *
 * A running quiz is saved in [rounds] after every change, so that it can be continued after the app was
 * closed. [boot] changes with every start of the phone. An ended quiz is added to [history], whose dates
 * are shown in [zone].
 */
class ExamModel(
    private val content: ExamContent,
    private val results: ResultStore,
    private val rounds: RoundStore,
    private val history: HistoryStore,
    private val reports: ReportStore,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val random: Random = Random.Default,
    private val elapsed: () -> Long,
    private val boot: () -> Int,
    private val now: () -> Long,
    private val zone: ZoneId,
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
    private var unsaved = false
    private var historyDamaged = false
    private var unadded = false
    private var reportsDamaged = false

    /** "Remove" in the list failed after the list was left; said on the first screen. */
    private var unremoved = false

    /** The stored reports by exam id, as last read or written. */
    private val reported = mutableMapOf<String, List<Report>>()

    /** The exam and kind of the item whose note is open. */
    private var reporting: Pair<String, ReportKind>? = null

    /** A report is being written, so a second tap does nothing. */
    private var saving = false

    /** The two history screens while one of them is shown. */
    private var past: Pair<ExamScreen.History, ExamScreen.HistoryRounds>? = null

    /** The saved rounds that are not running now, by exam id. */
    private val saved = mutableMapOf<String, QuizRound>()

    /** What reading the saved rounds found; shown on the first screen until something is opened. */
    private var loadNotices = emptyList<String>()

    /** While the discard dialog is open: the exam, and the start that waits for the answer. */
    private var discarding: String? = null
    private var pendingStart: (() -> Unit)? = null

    /** The setup that is shown, and the card round or the quiz that runs. */
    private var setup: Choice? = null
    private var round: Pair<Exam, CardRound>? = null
    private var quiz: Pair<Exam, QuizRound>? = null

    /** What "Repeat my mistakes" found when it was opened. */
    private var misses: Misses? = null

    /** The exam whose "Mock exam" was opened. */
    private var mockExam: Exam? = null

    private class Misses(val exam: Exam, val questions: List<Question>, val cards: List<Card>)

    /** What only the setup of a quiz has. [preset] is null for "Own number". */
    private data class QuizChoice(
        val open: List<Question>,
        val answered: Set<String>,
        val preset: Int? = PRESETS.first(),
        val mode: QuizMode = QuizMode.Practice,
        val timeLimit: TimeLimit = TimeLimit.None,
        val minutes: String = "",
        val allQuestions: Boolean = false,
    )

    /**
     * @param quiz null for the setup of "Cards", which has [all] instead of a preset
     * @param cards those a card round may draw from
     * @param repeat only mistakes are asked
     */
    private data class Choice(
        val exam: Exam,
        val ticked: Set<String>,
        val all: Boolean = true,
        val number: String = "",
        val quiz: QuizChoice? = null,
        val cards: List<Card> = exam.cards,
        val repeat: Boolean = false,
    )

    /** Loads once. A running round is never reset: Android may recreate the screen at any time. */
    fun open() {
        if (exams != null) {
            // The section is opened again.
            refreshOffers()
            return
        }
        if (loading) return
        loading = true
        shown.value = ExamState(ExamScreen.Loading)
        scope.launch {
            val read = runCatching {
                withContext(work) {
                    val all = content.load()
                    val damagedResults = all.count { runCatching { results.load(it.id).damaged }.getOrDefault(true) }
                    val ended = all.map { loadRound(it) }
                    // After the rounds: adding one of them may find a damaged history.
                    val damagedHistory = all.any { runCatching { history.load(it.id).damaged }.getOrDefault(true) }
                    val stored = all.associate { it.id to runCatching { reports.load(it.id) }.getOrNull() }
                    Loaded(all, damagedResults > 0, damagedHistory, ended, stored)
                }
            }
            loading = false
            val loaded = read.getOrNull()
            if (loaded == null) {
                shown.value = ExamState(ExamScreen.Failed(NOT_LOADED))
            } else {
                exams = loaded.exams
                damaged = loaded.damaged
                historyDamaged = loaded.historyDamaged
                loaded.reports.forEach { (examId, stored) -> keep(examId, stored) }
                loaded.exams.zip(loaded.rounds).forEach { (exam, round) -> round.round?.let { saved[exam.id] = it } }
                loadNotices = loaded.rounds.mapNotNull { it.notice }.distinct()
                home()
            }
        }
    }

    /**
     * The first screen shows the time left now, and a saved round whose time is over ends. The screen
     * calls it when the app returns. Any other screen and an open dialog stay.
     */
    fun refreshOffers() {
        val all = exams ?: return
        if (shown.value.screen !is ExamScreen.Home || endOverdue()) return
        shown.value = shown.value.copy(screen = homeOf(all))
    }

    private class Loaded(
        val exams: List<Exam>,
        val damaged: Boolean,
        val historyDamaged: Boolean,
        val rounds: List<LoadedRound>,
        /** Null for an exam whose reports could not be read at all. */
        val reports: Map<String, StoredReports?>,
    )

    private class LoadedRound(val round: QuizRound? = null, val notice: String? = null)

    private fun reading() = ClockReading(elapsed(), now(), boot())

    /** Reads the saved round of one exam, on [work]. A round that had ended is finished off here. */
    private fun loadRound(exam: Exam): LoadedRound = runCatching {
        val kept = rounds.load(exam.id) ?: return LoadedRound()
        if (kept.ended != null) {
            // Never offered. When results or history cannot be written, the file stays for the next opening.
            val stored = runCatching { storeEnd(exam.id, kept, again = true) }.isSuccess
            val added = runCatching { addToHistory(exam.id, kept) }.isSuccess
            if (stored && added) runCatching { rounds.delete(exam.id) }
            return LoadedRound()
        }
        val clock = reading()
        when (val restored = restore(kept, exam, clock)) {
            is Restored.Running -> {
                // Saved again at once, so that the phone's time does not matter from now on.
                if (kept.clock != null && restarted(kept.clock, clock)) {
                    runCatching { rounds.save(exam.id, savedOf(restored.round, clock)) }
                }
                LoadedRound(restored.round)
            }
            Restored.Changed -> {
                runCatching { rounds.delete(exam.id) }
                LoadedRound(notice = CHANGED)
            }
            Restored.Damaged -> setAside(exam.id)
        }
    }.getOrElse { setAside(exam.id) }

    private fun setAside(examId: String): LoadedRound {
        runCatching { rounds.setAside(examId) }
        return LoadedRound(notice = UNREADABLE)
    }

    /**
     * The results of an ended round that are not stored yet, in one write. [again] is for a later try from
     * the round file: repeating it changes nothing, and a newer result stays.
     */
    private fun storeEnd(examId: String, kept: SavedRound, again: Boolean = false) {
        val end = kept.ended ?: return
        if (end.right.isEmpty() && kept.mock == null) return
        results.answerAll(examId, end.right, end.at, kept.mock, keepNewer = again)
    }

    /** Throws when an ended round cannot be added. Adding it again changes nothing. */
    private fun addToHistory(examId: String, kept: SavedRound) {
        historyOf(kept)?.let { history.add(examId, it) }
    }

    /** "History" of one exam, from the first screen. */
    fun openHistory(examId: String) {
        if (shown.value.screen !is ExamScreen.Home) return
        val exam = exams?.find { it.id == examId } ?: return
        scope.launch {
            // Behind the pending writes, so that a round that just ended is there. The rows are built
            // off the main thread too: there may be thousands.
            val read = withContext(writes) {
                runCatching {
                    val stored = history.load(exam.id)
                    val byDomain = historyScreen(exam, stored.rounds, zone)
                    Triple(byDomain, historyRoundsScreen(stored.rounds, zone), stored.damaged)
                }.getOrNull()
            }
            // Something else was opened meanwhile.
            if (shown.value.screen !is ExamScreen.Home) return@launch
            val (byDomain, all, unread) =
                read ?: Triple(historyScreen(exam, emptyList(), zone), historyRoundsScreen(emptyList(), zone), true)
            if (unread) historyDamaged = true
            forgetNotices()
            past = byDomain to all
            showHistory(byDomain)
        }
    }

    /** "All rounds", from a history that has rounds. */
    fun allRounds() {
        val byDomain = shown.value.screen as? ExamScreen.History ?: return
        if (byDomain.note != null) return
        past?.let { showHistory(it.second) }
    }

    private fun showHistory(screen: ExamScreen) {
        shown.value = ExamState(screen, HISTORY_DAMAGED.takeIf { historyDamaged })
    }

    /** "Continue" of the saved round. */
    fun continueRound(examId: String) {
        if (shown.value.screen !is ExamScreen.Home || shown.value.confirmDiscard != null) return
        if (overdue(examId)) return
        if (examId !in saved) return
        forgetNotices()
        resume(examId)
        showQuiz()
    }

    /** "Discard" of the saved round: asks first. */
    fun askDiscard(examId: String) {
        if (shown.value.screen !is ExamScreen.Home || overdue(examId)) return
        ask(examId, "Discard", null)
    }

    /** "Discard" or "Discard and start" in the dialog. */
    fun discardNow() {
        val examId = discarding ?: return
        if (shown.value.confirmDiscard == null || overdue(examId)) return
        val start = pendingStart
        discarding = null
        pendingStart = null
        saved.remove(examId)
        delete(examId)
        shown.value = shown.value.copy(confirmDiscard = null)
        if (start != null) start() else home()
    }

    private fun ask(examId: String, confirm: String, start: (() -> Unit)?) {
        val kept = saved[examId] ?: return
        discarding = examId
        pendingStart = start
        shown.value = shown.value.copy(confirmDiscard = discardDialog(kept, confirm))
    }

    /** Runs [start] at once, or asks first when the exam has a saved round. */
    private fun unlessSaved(exam: Exam, start: () -> Unit) {
        if (exam.id !in saved) start() else if (!overdue(exam.id)) ask(exam.id, "Discard and start", start)
    }

    private fun resume(examId: String) {
        val exam = exams?.find { it.id == examId } ?: return
        val kept = saved.remove(examId) ?: return
        setup = null
        round = null
        quiz = exam to kept
    }

    /** Ends the saved round of [examId] and shows its result when its time is over; true then. */
    private fun overdue(examId: String): Boolean {
        val deadline = saved[examId]?.deadline ?: return false
        if (elapsed() < deadline) return false
        resume(examId)
        end(ranOut = true)
        return true
    }

    private fun endOverdue() = saved.keys.toList().any { overdue(it) }

    private fun forgetNotices() {
        loadNotices = emptyList()
        unstored = false
        unsaved = false
        unadded = false
        unremoved = false
    }

    /** "Cards" of one exam: all its domains are ticked. */
    fun openCards(examId: String) {
        if (shown.value.screen !is ExamScreen.Home) return
        val exam = exams?.find { it.id == examId } ?: return
        forgetNotices()
        choose(Choice(exam, exam.domains.map { it.id }.toSet()))
    }

    /** "Quiz" of one exam: all its domains are ticked. The stored results are read first. */
    fun openQuiz(examId: String) = withResults(examId) { exam, stored ->
        val quizChoice = QuizChoice(openQuestions(exam, stored), stored.questions.keys)
        choose(Choice(exam, exam.domains.map { it.id }.toSet(), quiz = quizChoice))
    }

    /** "Mock exam" of one exam: the next mock not yet taken, or every one when all are taken. */
    fun openMock(examId: String) = withResults(examId) { exam, stored ->
        val numbers = exam.questionBank.mapNotNull { (it.pool as? Pool.Mock)?.number }.distinct().sorted()
        val next = numbers.firstOrNull { it.toString() !in stored.mocksTaken }
        val offers = if (next == null) numbers.map { MockOffer(it, true) } else listOf(MockOffer(next, false))
        mockExam = exam
        val info = "${exam.questionCount} questions, ${exam.minutes} minutes, no feedback until the end"
        show(ExamScreen.MockSetup(offers, info, NO_MOCK.takeIf { offers.isEmpty() }))
    }

    /** "Start" of a mock exam: all its questions in random order, in Exam mode with the exam's time. */
    fun startMock(number: Int) {
        val screen = shown.value.screen as? ExamScreen.MockSetup ?: return
        val offer = screen.offers.find { it.number == number } ?: return
        val exam = mockExam ?: return
        if (shown.value.confirmDiscard != null) return
        unlessSaved(exam) {
            val questions = exam.questionBank.filter { it.pool == Pool.Mock(number) }.shuffled(random)
            run(exam, exam.domains, questions, QuizMode.Exam, exam.minutes, offer)
        }
    }

    /** "Repeat my mistakes" of one exam. */
    fun openRepeat(examId: String) = withResults(examId) { exam, stored ->
        val found = Misses(
            exam,
            // Questions of a mock not yet taken never appear.
            openQuestions(exam, stored).filter { stored.questions[it.id]?.result == "wrong" },
            exam.cards.filter { card -> stored.cards[card.id].let { it != null && it.rating != Rating.Knew } },
        )
        misses = found
        fun option(count: Int) = RepeatOption(count, count > 0, NO_MISTAKES.takeIf { count == 0 })
        show(ExamScreen.RepeatChoice(option(found.questions.size), option(found.cards.size)))
    }

    /** "Quiz" of "Repeat my mistakes": all of them are chosen at the start. */
    fun repeatQuiz() {
        val found = misses ?: return
        if (shown.value.screen !is ExamScreen.RepeatChoice || found.questions.isEmpty()) return
        val quizChoice = QuizChoice(found.questions, emptySet(), preset = null, allQuestions = true)
        val all = found.exam.domains.map { it.id }.toSet()
        choose(Choice(found.exam, all, quiz = quizChoice, repeat = true))
    }

    /** "Cards" of "Repeat my mistakes". */
    fun repeatCards() {
        val found = misses ?: return
        if (shown.value.screen !is ExamScreen.RepeatChoice || found.cards.isEmpty()) return
        val all = found.exam.domains.map { it.id }.toSet()
        choose(Choice(found.exam, all, cards = found.cards, repeat = true))
    }

    /** Reads the stored results of one exam, then goes on if the first screen is still shown. */
    private fun withResults(examId: String, then: (Exam, StoredResults) -> Unit) {
        if (shown.value.screen !is ExamScreen.Home) return
        val exam = exams?.find { it.id == examId } ?: return
        scope.launch {
            // Behind the pending writes, so the latest answers count.
            val read = withContext(writes) { runCatching { results.load(exam.id) }.getOrNull() }
            // Something else was opened meanwhile.
            if (shown.value.screen !is ExamScreen.Home) return@launch
            val stored = read ?: StoredResults(emptyMap(), emptyMap(), emptyMap(), damaged = true)
            if (stored.damaged) damaged = true
            forgetNotices()
            then(exam, stored)
        }
    }

    fun toggleDomain(domainId: String) = change {
        it.copy(ticked = if (domainId in it.ticked) it.ticked - domainId else it.ticked + domainId)
    }

    /** All cards, or all mistakes of a quiz. */
    fun useAll() = change {
        val quiz = if (it.repeat) it.quiz?.copy(preset = null, allQuestions = true) else it.quiz
        it.copy(all = true, quiz = quiz)
    }

    fun usePreset(number: Int) = change {
        if (number in PRESETS) it.copy(quiz = it.quiz?.copy(preset = number, allQuestions = false)) else it
    }

    fun useOwnNumber() = change {
        it.copy(all = false, quiz = it.quiz?.copy(preset = null, allQuestions = false))
    }

    fun setNumber(text: String) = change { it.copy(number = digits(text)) }

    fun useMode(mode: QuizMode) = change { it.copy(quiz = it.quiz?.copy(mode = mode)) }

    fun useTimeLimit(limit: TimeLimit) = change { it.copy(quiz = it.quiz?.copy(timeLimit = limit)) }

    /** The number for "Own minutes". */
    fun setMinutes(text: String) = change { it.copy(quiz = it.quiz?.copy(minutes = digits(text))) }

    fun start() {
        val choice = setup ?: return
        if (shown.value.confirmDiscard != null) return
        val domains = choice.exam.domains.filter { it.id in choice.ticked }
        val asked = choice.quiz
        if (asked == null) {
            val cards = cardSetupOf(choice)
            if (!cards.startEnabled) return
            val drawn = draw(choice.cards, domains, cards.roundSize, random)
            setup = null
            round = choice.exam to CardRound(domains, drawn.items)
            showRound()
        } else {
            val shownSetup = quizSetupOf(choice, asked)
            if (!shownSetup.startEnabled) return
            unlessSaved(choice.exam) {
                val drawn = draw(asked.open, domains, shownSetup.roundSize, random) {
                    if (it.id in asked.answered) 1 else 0
                }
                run(choice.exam, domains, drawn.items, asked.mode, shownSetup.limitMinutes, repeat = choice.repeat)
            }
        }
    }

    /** Starts a quiz with these questions, apart from how they were chosen. The clock starts now. */
    private fun run(
        exam: Exam,
        domains: List<Domain>,
        questions: List<Question>,
        mode: QuizMode,
        minutes: Int?,
        mock: MockOffer? = null,
        repeat: Boolean = false,
    ) {
        setup = null
        val orders = questions.map { it.options.indices.shuffled(random) }
        val deadline = minutes?.let { elapsed() + it * MINUTE_MILLIS }
        val started = QuizRound(
            domains, questions, orders, mode = mode, deadline = deadline, mock = mock, repeat = repeat,
        )
        quiz = exam to started
        // First away with the old one, so that a failed save cannot bring it back.
        replaceOld(exam.id)
        save(exam.id, started)
        showQuiz()
    }

    /** A tap on the card. */
    fun turn() {
        val (exam, running) = round ?: return
        if (shown.value.confirmLeave || shown.value.reportDialog != null) return
        round = exam to running.turn()
        showRound()
    }

    /** Ignored unless [cardId] is the card shown and it is turned, so a double tap rates one card. */
    fun rate(cardId: String, rating: Rating) {
        val (exam, running) = round ?: return
        if (running.card?.id != cardId || !running.turned) return
        if (shown.value.confirmLeave || shown.value.reportDialog != null) return
        val at = now()
        store { results.rate(exam.id, cardId, rating, at) }
        round = exam to running.rate(rating)
        showRound()
    }

    /** Ignored unless [questionId] is the question shown, as are the actions on a question below. */
    fun toggleOption(questionId: String, index: Int) = answering(questionId) { _, running -> running.toggle(index) }

    fun check(questionId: String) = answering(questionId) { exam, running ->
        close(exam, running, running.check())
    }

    fun showAnswer(questionId: String) = answering(questionId) { exam, running ->
        close(exam, running, running.showAnswer())
    }

    fun next(questionId: String) = answering(questionId) { _, running -> running.next() }

    /** "Back" to the question before, in Exam mode. */
    fun previous(questionId: String) = answering(questionId) { _, running -> running.previous() }

    /** Flags the question, or removes the flag. */
    fun flag(questionId: String) = answering(questionId) { _, running -> running.flag() }

    /** To the list of all questions, in Exam mode. */
    fun overview() {
        if (timedOut() || dialogOpen()) return
        val (exam, running) = quiz ?: return
        if (running.question == null) return
        quiz = exam to running.overview()
        showQuiz()
    }

    /** From the overview to the question at [position], counted from 1. */
    fun jump(position: Int) {
        if (timedOut() || dialogOpen()) return
        val (exam, running) = quiz ?: return
        if (!running.inOverview) return
        val after = running.jump(position)
        quiz = exam to after
        saveIfChanged(exam.id, running, after)
        showQuiz()
    }

    /** "Finish" in Exam mode: asks first. */
    fun finish() {
        if (timedOut() || dialogOpen()) return
        val running = quiz?.second ?: return
        if (running.mode != QuizMode.Exam || running.question == null) return
        val unanswered = running.questions.indices.count { !running.isAnswered(it) }
        val flagged = running.answers.count { it.flagged }
        shown.value = shown.value.copy(confirmFinish = "Unanswered: $unanswered. Flagged: $flagged.")
    }

    /** "Finish" in the dialog. */
    fun finishNow() {
        if (timedOut() || shown.value.confirmFinish == null) return
        end(ranOut = false)
    }

    /** Looks at the clock and shows the time left. The screen calls it while a timed quiz runs. */
    fun tick() {
        if (timedOut()) return
        val running = quiz?.second ?: return
        if (running.question == null || running.deadline == null) return
        // Open dialogs stay.
        shown.value = shown.value.copy(screen = screenOf(running))
    }

    /** From the result of a quiz to all its questions. */
    fun review() {
        val running = quiz?.second ?: return
        if (shown.value.screen !is ExamScreen.QuizResult || shown.value.reportDialog != null) return
        shown.value = ExamState(reviewOf(running, onlyWrong = false), runNotice())
    }

    /** The filter of the review. */
    fun showOnlyWrong(on: Boolean) {
        val running = quiz?.second ?: return
        if (shown.value.screen !is ExamScreen.Review) return
        shown.value = shown.value.copy(screen = reviewOf(running, on))
    }

    /** One step back inside the section. A running round or quiz asks first. */
    fun back() {
        if (shown.value.reportDialog != null) return cancelReport()
        if (timedOut()) return
        val screen = shown.value.screen
        val running = quiz
        when {
            screen is ExamScreen.Overview && running != null -> {
                if (dialogOpen()) return
                quiz = running.first to running.second.closeOverview()
                showQuiz()
            }
            round?.second?.card != null || running?.second?.question != null -> {
                if (shown.value.confirmFinish == null) shown.value = shown.value.copy(confirmLeave = true)
            }
            screen is ExamScreen.Review -> showQuiz()
            screen is ExamScreen.HistoryRounds -> past?.let { showHistory(it.first) }
            screen is ExamScreen.History || screen is ExamScreen.Reports -> home()
            screen is ExamScreen.Setup || screen is ExamScreen.QuizSetup ||
                screen is ExamScreen.Result || screen is ExamScreen.QuizResult ||
                screen is ExamScreen.MockSetup || screen is ExamScreen.RepeatChoice -> home()
        }
    }

    /** "Leave" a round or quiz. What was rated or checked stays stored; Exam mode has stored nothing. */
    fun leave() {
        if (timedOut() || shown.value.reportDialog != null) return
        quiz?.let { (exam, running) -> if (running.question != null) delete(exam.id) }
        home()
    }

    /** "Keep going". */
    fun keepGoing() {
        if (timedOut()) return
        val asked = discarding
        if (shown.value.confirmDiscard != null && asked != null && overdue(asked)) return
        discarding = null
        pendingStart = null
        shown.value = shown.value.copy(confirmLeave = false, confirmFinish = null, confirmDiscard = null)
    }

    /** "Done" below a result. */
    fun done() {
        if (shown.value.reportDialog == null) home()
    }

    /**
     * "Report" or "Reported" of the turned card, the explained question or a question of "Review": opens
     * the note, with what was saved before. Any other item is ignored.
     */
    fun report(itemId: String) {
        if (timedOut() || dialogOpen()) return
        val (exam, kind) = shownItem(itemId) ?: return
        val old = reported[exam.id]?.find { it.id == itemId }
        reporting = exam.id to kind
        shown.value = shown.value.copy(reportDialog = ReportDialog(itemId, old?.note.orEmpty(), old != null))
    }

    private fun shownItem(itemId: String): Pair<Exam, ReportKind>? = when (val screen = shown.value.screen) {
        is ExamScreen.Card ->
            round?.first?.takeIf { screen.turned && screen.cardId == itemId }?.let { it to ReportKind.Card }
        is ExamScreen.Question ->
            quiz?.first?.takeIf { screen.explained && screen.questionId == itemId }?.let { it to ReportKind.Question }
        is ExamScreen.Review ->
            quiz?.first?.takeIf { screen.questions.any { it.questionId == itemId } }?.let { it to ReportKind.Question }
        else -> null
    }

    fun setReportNote(text: String) {
        val dialog = shown.value.reportDialog ?: return
        if (!saving) shown.value = shown.value.copy(reportDialog = dialog.copy(note = noteOf(dialog.note, text)))
    }

    /** Also when the time of the quiz is over: the quiz ends then, and the note is still saved. */
    fun saveReport() {
        timedOut()
        val dialog = shown.value.reportDialog ?: return
        val (examId, kind) = reporting ?: return
        val report = Report(dialog.itemId, kind, now(), dialog.note)
        writeReport(examId) { reports.put(examId, report) }
    }

    /** "Remove" of the open note. */
    fun removeReport() {
        timedOut()
        val dialog = shown.value.reportDialog ?: return
        val (examId, _) = reporting ?: return
        if (dialog.saved) writeReport(examId) { reports.remove(examId, dialog.itemId) }
    }

    /** "Cancel" of the open note. */
    fun cancelReport() {
        if (saving || shown.value.reportDialog == null) return
        reporting = null
        shown.value = shown.value.copy(reportDialog = null)
    }

    /** "Reported items" of the first screen. */
    fun openReports() {
        val home = shown.value.screen as? ExamScreen.Home ?: return
        if (home.reports == 0 || shown.value.confirmDiscard != null) return
        forgetNotices()
        showReports(null)
    }

    /** "Remove" in the list. */
    fun removeFromList(examId: String, id: String) {
        val screen = shown.value.screen as? ExamScreen.Reports ?: return
        if (screen.rows.none { it.examId == examId && it.id == id }) return
        writeReport(examId) { reports.remove(examId, id) }
    }

    /** What "Copy all" and "Share" give; null unless the list is shown and has reports. */
    fun reportText(appVersion: String): String? {
        val rows = (shown.value.screen as? ExamScreen.Reports)?.rows
        return rows?.takeIf { it.isNotEmpty() }?.let { textOf(it, appVersion) }
    }

    private fun showReports(failure: String?) {
        val notices = listOfNotNull(REPORTS_DAMAGED.takeIf { reportsDamaged }, failure)
        val rows = reportRows(exams.orEmpty(), reported, zone)
        shown.value = ExamState(ExamScreen.Reports(rows), notices.joinToString(" ").ifEmpty { null })
    }

    private fun keep(examId: String, stored: StoredReports?) {
        if (stored == null || stored.damaged) reportsDamaged = true
        reported[examId] = stored?.reports.orEmpty()
    }

    private fun isReported(examId: String?, id: String) = reported[examId].orEmpty().any { it.id == id }

    /** One change of the reports, from the open note or from the list. */
    private fun writeReport(examId: String, change: () -> StoredReports) {
        if (saving) return
        saving = true
        // Else from "Remove" in the list; a note may be open by the time that write ends.
        val fromNote = shown.value.reportDialog != null
        scope.launch {
            val stored = withContext(writes) { runCatching(change).getOrNull() }
            saving = false
            if (stored != null) keep(examId, stored)
            val dialog = shown.value.reportDialog
            if (fromNote && dialog != null) {
                if (stored == null) {
                    shown.value = shown.value.copy(reportDialog = dialog.copy(error = REPORT_NOT_SAVED))
                } else {
                    reporting = null
                    shown.value = shown.value.copy(screen = marked(shown.value.screen), reportDialog = null)
                }
            } else if (!fromNote) {
                listChanged(failed = stored == null)
            }
        }
    }

    /** After "Remove" in the list, on whatever is shown by then. */
    private fun listChanged(failed: Boolean) {
        val screen = shown.value.screen
        if (screen is ExamScreen.Reports) return showReports(REPORT_NOT_SAVED.takeIf { failed })
        if (failed) unremoved = true
        val all = exams ?: return
        shown.value = if (screen is ExamScreen.Home) {
            val notices = listOfNotNull(shown.value.notice, REPORT_NOT_REMOVED.takeIf { failed })
            shown.value.copy(screen = homeOf(all), notice = notices.joinToString(" ").ifEmpty { null })
        } else {
            shown.value.copy(screen = marked(screen))
        }
    }

    /** [screen] with "Reported" as it is stored now for the exam of the item it shows. */
    private fun marked(screen: ExamScreen): ExamScreen = when (screen) {
        is ExamScreen.Card -> screen.copy(reported = screen.turned && isReported(round?.first?.id, screen.cardId))
        is ExamScreen.Question -> screen.copy(reported = screen.explained && isReported(quiz?.first?.id, screen.questionId))
        is ExamScreen.Review -> screen.copy(
            questions = screen.questions.map { it.copy(reported = isReported(quiz?.first?.id, it.questionId)) },
        )
        else -> screen
    }

    private fun home() {
        val all = exams ?: return
        setup = null
        round = null
        quiz = null
        mockExam = null
        misses = null
        past = null
        discarding = null
        pendingStart = null
        if (endOverdue()) return
        val notices = listOfNotNull(
            DAMAGED.takeIf { damaged },
            HISTORY_DAMAGED.takeIf { historyDamaged },
            REPORTS_DAMAGED.takeIf { reportsDamaged },
            REPORT_NOT_REMOVED.takeIf { unremoved },
        ) + loadNotices
        shown.value = ExamState(homeOf(all), notices.joinToString(" ").ifEmpty { null })
    }

    private fun homeOf(all: List<Exam>) =
        ExamScreen.Home(
            all.map { ExamEntry(it.id, it.name, saved[it.id]?.let(::offerOf)) },
            all.sumOf { reported[it.id].orEmpty().size },
        )

    private fun offerOf(kept: QuizRound) = SavedOffer(
        label = kept.mock?.let { "mock exam ${it.number}" } ?: "quiz",
        position = kept.index + 1,
        total = kept.questions.size,
        timeLeft = kept.deadline?.let { clockText(it - elapsed()) },
    )

    private fun change(with: (Choice) -> Choice) {
        setup?.let { choose(with(it)) }
    }

    private fun choose(choice: Choice) {
        setup = choice
        show(choice.quiz?.let { quizSetupOf(choice, it) } ?: cardSetupOf(choice))
    }

    /** A screen before a round or quiz. */
    private fun show(screen: ExamScreen) {
        shown.value = ExamState(screen, DAMAGED.takeIf { damaged })
    }

    private fun domainChoices(choice: Choice) =
        choice.exam.domains.map { DomainChoice(it.id, it.name, it.id in choice.ticked) }

    private fun quizSetupOf(choice: Choice, quizChoice: QuizChoice): ExamScreen.QuizSetup {
        val domains = choice.exam.domains.filter { it.id in choice.ticked }
        val perDomain = quizChoice.open.groupingBy { it.skill.domain.id }.eachCount()
        val room = domains.map { perDomain[it.id] ?: 0 }
        val available = room.sum()
        val asked = if (quizChoice.allQuestions) {
            available
        } else {
            quizChoice.preset ?: choice.number.toIntOrNull() ?: 0
        }
        val size = minOf(asked, available)
        // A chosen domain without any question counts as too few, too.
        // Mistakes are spread as they are, so nothing is said about that.
        val filledUp = !choice.repeat && size > 0 &&
            (0 in room || draw(quizChoice.open, domains, size, Random(0)).filledUp)
        val note = when {
            choice.ticked.isEmpty() -> "Tick at least one domain."
            available == 0 -> if (choice.repeat) NO_MISTAKES else "No question available for this choice."
            asked == 0 -> "Enter how many questions you want."
            asked > available ->
                "Only $available ${if (available == 1) "question" else "questions"} for this choice. " +
                    "The quiz has $available."
            filledUp -> "Some chosen domains have too few questions. The others fill up."
            else -> null
        }
        val minutes = when (quizChoice.timeLimit) {
            TimeLimit.None -> null
            // Rounded up to whole minutes.
            TimeLimit.ExamPace -> with(choice.exam) {
                ((size.toLong() * this.minutes + questionCount - 1) / questionCount).toInt()
            }.takeIf { it > 0 }
            TimeLimit.Own -> quizChoice.minutes.toIntOrNull()?.takeIf { it in 1..MAX_MINUTES }
        }
        val timeNote = WRONG_MINUTES.takeIf { quizChoice.timeLimit == TimeLimit.Own && minutes == null }
        return ExamScreen.QuizSetup(
            domains = domainChoices(choice),
            preset = quizChoice.preset,
            number = choice.number,
            available = available,
            roundSize = size,
            note = note,
            startEnabled = size > 0 && timeNote == null,
            mode = quizChoice.mode,
            timeLimit = quizChoice.timeLimit,
            minutes = quizChoice.minutes,
            limitMinutes = minutes,
            timeNote = timeNote,
            allQuestions = quizChoice.allQuestions,
            repeat = choice.repeat,
        )
    }

    private fun cardSetupOf(choice: Choice): ExamScreen.Setup {
        val available = choice.cards.count { it.skill.domain.id in choice.ticked }
        val own = choice.number.toIntOrNull() ?: 0
        val size = if (choice.all) available else minOf(own, available)
        val note = when {
            choice.ticked.isEmpty() -> "Tick at least one domain."
            available == 0 -> if (choice.repeat) NO_MISTAKES else "No cards for this choice yet"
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
            repeat = choice.repeat,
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
                reported = running.turned && isReported(round?.first?.id, card.id),
            )
        }
        shown.value = ExamState(screen, runNotice())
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

    private fun digits(text: String) = text.filter { it in '0'..'9' }.take(MAX_DIGITS)

    private fun dialogOpen() =
        shown.value.run { confirmLeave || confirmFinish != null || reportDialog != null }

    /**
     * True when the time of the running quiz is over; it is then ended, and the action that asked is
     * not done. Every action of a quiz asks first.
     */
    private fun timedOut(): Boolean {
        val running = quiz?.second ?: return false
        val deadline = running.deadline ?: return false
        if (running.question == null || elapsed() < deadline) return false
        end(ranOut = true)
        return true
    }

    /**
     * Ends the quiz. In one job: the round is marked as ended, the results that are not stored yet are
     * stored in one write, the round is added to the history, the round file is deleted. A mock counts
     * as taken now.
     */
    private fun end(ranOut: Boolean) {
        val (exam, running) = quiz ?: return
        val ended = running.end(ranOut)
        // In Practice mode a checked question was stored when it was checked.
        val right = running.questions.indices.filter { !running.answers[it].explained }
            .associate { running.questions[it].id to ended.isRight(it) }
        val writesResults = right.isNotEmpty() || running.mock != null
        val score = running.questions.indices.groupBy { running.questions[it].skill.domain.id }
            .mapValues { (_, own) -> RoundScore(own.count { ended.isRight(it) }, own.size) }
        val last = savedOf(running, reading(), SavedEnd(now(), ranOut, right, score))
        unsaved = false
        unadded = false
        scope.launch {
            val (stored, added) = withContext(writes) {
                val marked = runCatching { rounds.save(exam.id, last) }.isSuccess
                val stored = runCatching { storeEnd(exam.id, last) }.isSuccess
                val added = runCatching { addToHistory(exam.id, last) }.isSuccess
                // Without the mark the file would offer the round again, so the history keeps nothing back.
                if (stored && (added || !marked)) runCatching { rounds.delete(exam.id) }
                stored to added
            }
            unsaved = false
            if (writesResults) unstored = !stored
            unadded = !added
            refreshNotice()
        }
        quiz = exam to ended
        showQuiz()
    }

    private fun answering(questionId: String, step: (Exam, QuizRound) -> QuizRound) {
        if (timedOut() || dialogOpen()) return
        val (exam, running) = quiz ?: return
        if (running.question?.id != questionId || running.inOverview) return
        val after = step(exam, running)
        // The last "Next" of a Practice quiz ends it.
        if (after.question == null) return end(ranOut = false)
        quiz = exam to after
        saveIfChanged(exam.id, running, after)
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
        // The note stays open when the time of the quiz runs out under it.
        shown.value = ExamState(screenOf(running), runNotice(), reportDialog = shown.value.reportDialog)
    }

    /** The question, the overview or, when the quiz is over, the result. */
    private fun screenOf(running: QuizRound): ExamScreen {
        val question = running.question ?: return quizResultOf(running)
        val timeLeft = running.deadline?.let { clockText(it - elapsed()) }
        if (running.inOverview) {
            val items = running.answers.mapIndexed { i, answer ->
                OverviewItem(i + 1, running.isAnswered(i), answer.flagged)
            }
            return ExamScreen.Overview(items, running.index + 1, timeLeft)
        }
        val answer = running.answers[running.index]
        return ExamScreen.Question(
            questionId = question.id,
            position = running.index + 1,
            total = running.questions.size,
            scenario = question.scenario,
            select = question.select,
            options = optionsOf(running, running.index),
            checkEnabled = running.canCheck,
            explained = answer.explained,
            right = if (answer.explained) running.isRight(running.index) else null,
            source = question.source.takeIf { answer.explained },
            mode = running.mode,
            flagged = answer.flagged,
            timeLeft = timeLeft,
            mock = running.mock?.number,
            mockTaken = running.mock?.seenBefore == true,
            reported = answer.explained && isReported(quiz?.first?.id, question.id),
        )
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
            timeRanOut = running.timeRanOut,
        )
    }

    private fun reviewOf(running: QuizRound, onlyWrong: Boolean) = ExamScreen.Review(
        questions = running.questions.indices
            .filter { !onlyWrong || !running.isRight(it) }
            .map {
                val question = running.questions[it]
                ReviewedQuestion(
                    question.id,
                    it + 1,
                    question.scenario,
                    optionsOf(running, it),
                    running.isRight(it),
                    question.source,
                    running.answers[it].checkedInTime,
                    reported = isReported(quiz?.first?.id, question.id),
                )
            },
        onlyWrong = onlyWrong,
        total = running.questions.size,
    )

    private fun store(write: () -> Unit) {
        scope.launch {
            val stored = withContext(writes) { runCatching(write).isSuccess }
            unstored = !stored
            refreshNotice()
        }
    }

    /** The overview is not saved, so opening or closing it changes nothing. */
    private fun saveIfChanged(examId: String, before: QuizRound, after: QuizRound) {
        if (before.copy(inOverview = false) != after.copy(inOverview = false)) save(examId, after)
    }

    /** The round and the clocks are taken now; writing happens behind the pending writes. */
    private fun save(examId: String, running: QuizRound) {
        val snapshot = savedOf(running, reading())
        scope.launch {
            unsaved = !withContext(writes) { runCatching { rounds.save(examId, snapshot) }.isSuccess }
            refreshNotice()
        }
    }

    private fun delete(examId: String) {
        scope.launch {
            withContext(writes) { runCatching { rounds.delete(examId) } }
        }
    }

    /**
     * Deletes the round file before a new round is saved. An ended round is still in it when its results or
     * its history entry could not be written: they get one more try, in the same job.
     */
    private fun replaceOld(examId: String) {
        scope.launch {
            withContext(writes) {
                runCatching { rounds.load(examId) }.getOrNull()?.let { old ->
                    runCatching { storeEnd(examId, old, again = true) }
                    runCatching { addToHistory(examId, old) }
                }
                runCatching { rounds.delete(examId) }
            }
        }
    }

    /** What could not be written during a round. */
    private fun runNotice(): String? = listOfNotNull(
        NOT_SAVED.takeIf { unsaved },
        NOT_STORED.takeIf { unstored },
        // Only below a result: there is no round and no open question.
        NOT_IN_HISTORY.takeIf { unadded && round == null && quiz?.second?.question == null },
    ).joinToString(" ").ifEmpty { null }

    private fun refreshNotice() {
        when (shown.value.screen) {
            is ExamScreen.Card, is ExamScreen.Result, is ExamScreen.Question,
            is ExamScreen.Overview, is ExamScreen.QuizResult, is ExamScreen.Review,
            -> shown.value = shown.value.copy(notice = runNotice())
            else -> {}
        }
    }
}
