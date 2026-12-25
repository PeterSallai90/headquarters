package app.headquarters.mobile.core.exam

import java.io.Closeable
import java.io.File
import java.nio.file.Files
import java.time.ZoneId
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertTrue

internal const val NOW = 1_800_000_000_000L

/** The section's model on virtual time, with content in memory and results in a temporary folder. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class ExamRig(
    private val test: TestScope,
    val content: Fixture,
    seed: Int,
    private val source: ExamContent = ExamContent(content),
) : Closeable {
    private val root: File = Files.createTempDirectory("hq-exam").toFile()
    val folder = File(root, "exam-practice")
    val file = File(folder, "${Fixture.EXAM}.json")
    var now = NOW
    var elapsed = 5_000L

    /** The number of the phone's start. */
    var boot = 7

    /** The phone's time zone; a change counts for the next model. Neither UTC nor a whole hour off. */
    var zone: ZoneId = ZoneId.of("Asia/Kolkata")
    private var randomSeed = seed
    private val dispatcher = StandardTestDispatcher(test.testScheduler)
    private var scope = newScope()
    var model = newModel()
        private set

    private fun newScope() = CoroutineScope(dispatcher + SupervisorJob())

    private fun newModel() = ExamModel(
        content = source,
        results = ResultStore(folder),
        rounds = RoundStore(folder),
        history = HistoryStore(folder),
        reports = ReportStore(folder),
        scope = scope,
        work = dispatcher,
        random = Random(randomSeed),
        elapsed = { elapsed },
        boot = { boot },
        now = { now },
        zone = zone,
    )

    val state: ExamState get() = model.state.value
    val screen: ExamScreen get() = state.screen
    val setup: ExamScreen.Setup get() = screen as ExamScreen.Setup
    val card: ExamScreen.Card get() = screen as ExamScreen.Card
    val result: ExamScreen.Result get() = screen as ExamScreen.Result

    fun act(body: ExamModel.() -> Unit) {
        model.body()
        test.testScheduler.advanceUntilIdle()
    }

    /** Opens the section and the setup of "Cards". */
    fun setUp() {
        act { open() }
        act { openCards(Fixture.EXAM) }
    }

    /** Leaves only the given domains ticked. */
    fun only(vararg domains: Int) {
        for (n in 1..6) if (n !in domains) act { toggleDomain("domain-$n") }
    }

    fun number(text: String) {
        act { useOwnNumber() }
        act { setNumber(text) }
    }

    fun start() = act { start() }

    fun turn() = act { turn() }

    fun rate(rating: Rating) {
        if (!card.turned) turn()
        val id = card.cardId
        act { rate(id, rating) }
    }

    fun stored() = ResultStore(folder).load(Fixture.EXAM).cards

    /** Rates every card of the running round and returns the ids in the order shown. */
    fun play(rating: (String) -> Rating = { Rating.Knew }): List<String> {
        val seen = mutableListOf<String>()
        while (screen is ExamScreen.Card) {
            assertTrue("the round does not end", seen.size < 5_000)
            seen += card.cardId
            rate(rating(card.cardId))
        }
        return seen
    }

    // ---- Quiz (#169) ----

    val quizSetup: ExamScreen.QuizSetup get() = screen as ExamScreen.QuizSetup
    val question: ExamScreen.Question get() = screen as ExamScreen.Question
    val quizResult: ExamScreen.QuizResult get() = screen as ExamScreen.QuizResult
    val review: ExamScreen.Review get() = screen as ExamScreen.Review

    /** Opens the section (once) and the setup of "Quiz". */
    fun setUpQuiz() {
        act { open() }
        act { openQuiz(Fixture.EXAM) }
    }

    fun tick(index: Int) {
        val id = question.questionId
        act { toggleOption(id, index) }
    }

    /** Ticks exactly the options of a fixture question that are right: "Choice 1" (and "Choice 2"). */
    fun tickRight() {
        for (i in 0 until question.options.size) {
            if (question.options[i].text in rightTexts()) tick(i)
        }
    }

    /** Ticks the stated number of options, at least one of them wrong. */
    fun tickWrong() {
        val wrongFirst = question.options.indices.sortedBy { question.options[it].text in rightTexts() }
        wrongFirst.take(question.select).forEach { tick(it) }
    }

    fun rightTexts() = (1..question.select).map { "Choice $it" }.toSet()

    fun check() {
        val id = question.questionId
        act { check(id) }
    }

    fun showAnswer() {
        val id = question.questionId
        act { showAnswer(id) }
    }

    fun next() {
        val id = question.questionId
        act { next(id) }
    }

    /** Answers the current question and goes on. */
    fun answer(right: Boolean = true) {
        if (right) tickRight() else tickWrong()
        check()
        next()
    }

    /** Answers every question of the running quiz and returns the ids in the order shown. */
    fun playQuiz(right: (String) -> Boolean = { true }): List<String> {
        val seen = mutableListOf<String>()
        while (screen is ExamScreen.Question) {
            assertTrue("the quiz does not end", seen.size < 5_000)
            seen += question.questionId
            answer(right(question.questionId))
        }
        return seen
    }

    fun storedQuestions() = ResultStore(folder).load(Fixture.EXAM).questions

    // ---- Exam mode and time limit (#170) ----

    val overview: ExamScreen.Overview get() = screen as ExamScreen.Overview

    /** Opens the setup of "Quiz" and starts an Exam mode quiz; [minutes] is an own time limit. */
    fun beginExam(minutes: Int? = null) {
        setUpQuiz()
        act { useMode(QuizMode.Exam) }
        if (minutes != null) limit(minutes)
        start()
    }

    /** "Own minutes" with this number, in the setup. */
    fun limit(minutes: Int) {
        act { useTimeLimit(TimeLimit.Own) }
        act { setMinutes("$minutes") }
    }

    /** Time goes by on both clocks while the screen does not run. */
    fun away(millis: Long) {
        elapsed += millis
        now += millis
    }

    /** Time goes by and the screen looks at the clock. */
    fun pass(millis: Long) {
        away(millis)
        act { tick() }
    }

    fun flag() {
        val id = question.questionId
        act { flag(id) }
    }

    fun previous() {
        val id = question.questionId
        act { previous(id) }
    }

    fun jump(position: Int) {
        act { overview() }
        act { jump(position) }
    }

    fun finish() {
        act { finish() }
        act { finishNow() }
    }

    // ---- Mock exam and "Repeat my mistakes" (#173) ----

    val mockSetup: ExamScreen.MockSetup get() = screen as ExamScreen.MockSetup
    val repeatChoice: ExamScreen.RepeatChoice get() = screen as ExamScreen.RepeatChoice

    /** Opens the section, or goes back to its first screen from a setup, a choice or a result. */
    fun toHome() {
        if (screen is ExamScreen.Loading) act { open() }
        if (screen is ExamScreen.Review) act { back() }
        if (screen !is ExamScreen.Home) act { done() }
    }

    fun setUpMock() {
        toHome()
        act { openMock(Fixture.EXAM) }
    }

    fun beginMock(number: Int = 1) {
        setUpMock()
        act { startMock(number) }
    }

    /** Ticks each question of a running Exam mode quiz (null: no answer), then finishes. */
    fun sitExam(right: (String) -> Boolean? = { true }): List<String> {
        val seen = mutableListOf<String>()
        val total = question.total
        for (position in 1..total) {
            assertTrue("the quiz does not go on", question.position == position)
            seen += question.questionId
            when (right(question.questionId)) {
                true -> tickRight()
                false -> tickWrong()
                null -> {}
            }
            if (position < total) next()
        }
        finish()
        return seen
    }

    fun setUpRepeat() {
        toHome()
        act { openRepeat(Fixture.EXAM) }
    }

    /** The setup of the repeat quiz. */
    fun repeatQuizSetup() {
        setUpRepeat()
        act { repeatQuiz() }
    }

    fun repeatCardsSetup() {
        setUpRepeat()
        act { repeatCards() }
    }

    /** The numbers that "Repeat my mistakes" names, as quiz to cards. */
    fun missCounts(): Pair<Int, Int> {
        setUpRepeat()
        return repeatChoice.quiz.count to repeatChoice.cards.count
    }

    /** A results file as it is stored since the first build. */
    fun seed(
        questions: Map<String, Boolean> = emptyMap(),
        cards: Map<String, String> = emptyMap(),
        mocksTaken: List<Int> = emptyList(),
    ) {
        folder.mkdirs()
        val q = questions.entries.joinToString(",") {
            """"${it.key}":{"result":"${if (it.value) "right" else "wrong"}","at":1}"""
        }
        val c = cards.entries.joinToString(",") { """"${it.key}":{"rating":"${it.value}","at":1}""" }
        val m = mocksTaken.joinToString(",") { """"$it":1""" }
        file.writeText("""{"version":1,"cards":{$c},"questions":{$q},"mocksTaken":{$m}}""")
    }

    fun mocksTaken() = ResultStore(folder).load(Fixture.EXAM).mocksTaken

    // ---- The saved round (#175) ----

    val roundFile = File(folder, "${Fixture.EXAM}.round.json")

    val home: ExamScreen.Home get() = screen as ExamScreen.Home

    /** What the first screen offers for the fixture exam. */
    val offer: SavedOffer? get() = home.exams.first { it.id == Fixture.EXAM }.saved

    /** The app is gone; a new one stands on the same files and content. Nothing is opened yet. */
    fun reopen() {
        scope.cancel()
        test.testScheduler.advanceUntilIdle()
        // Another seed: what is kept must come from the file, not from the same random numbers.
        randomSeed += 1_000
        scope = newScope()
        model = newModel()
    }

    /** The app is gone and "Exam practice" is opened again. */
    fun relaunch() {
        reopen()
        act { open() }
    }

    /** The phone was off for [off] milliseconds and has been up for [up] when the app is opened again. */
    fun restart(off: Long, up: Long = 30_000L) {
        now += off
        boot += 1
        elapsed = up
        reopen()
    }

    fun resume() = act { continueRound(Fixture.EXAM) }

    /** Relaunches and taps "Continue". */
    fun comeBack() {
        relaunch()
        resume()
    }

    fun askDiscard() = act { askDiscard(Fixture.EXAM) }

    fun discardNow() = act { discardNow() }

    /** "Leave" with its dialog. */
    fun leaveNow() {
        act { back() }
        act { leave() }
    }

    fun savedJson(): JsonObject = Json.parseToJsonElement(roundFile.readText()).jsonObject

    /** A folder in the place of the temporary file, so that writing [target] fails. */
    fun block(target: File) {
        File(target.path + ".tmp/in-the-way").mkdirs()
    }

    fun unblock(target: File) {
        File(target.path + ".tmp").deleteRecursively()
    }

    override fun close() {
        scope.cancel()
        root.deleteRecursively()
    }
}

internal fun examTest(content: Fixture = fixture(), seed: Int = 1, body: ExamRig.() -> Unit) = runTest {
    ExamRig(this, content, seed).use { it.body() }
}
