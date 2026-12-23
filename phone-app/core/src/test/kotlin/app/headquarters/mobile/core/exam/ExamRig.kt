package app.headquarters.mobile.core.exam

import java.io.Closeable
import java.io.File
import java.nio.file.Files
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertTrue

internal const val NOW = 1_800_000_000_000L

/** The section's model on virtual time, with content in memory and results in a temporary folder. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class ExamRig(private val test: TestScope, val content: Fixture, seed: Int) : Closeable {
    private val root: File = Files.createTempDirectory("hq-exam").toFile()
    val folder = File(root, "exam-practice")
    val file = File(folder, "${Fixture.EXAM}.json")
    var now = NOW
    private val dispatcher = StandardTestDispatcher(test.testScheduler)
    private val scope = CoroutineScope(dispatcher + SupervisorJob())
    val model = ExamModel(ExamContent(content), ResultStore(folder), scope, dispatcher, Random(seed)) { now }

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

    override fun close() {
        scope.cancel()
        root.deleteRecursively()
    }
}

internal fun examTest(content: Fixture = fixture(), seed: Int = 1, body: ExamRig.() -> Unit) = runTest {
    ExamRig(this, content, seed).use { it.body() }
}
