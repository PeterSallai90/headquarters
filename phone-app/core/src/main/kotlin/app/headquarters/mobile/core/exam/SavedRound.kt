package app.headquarters.mobile.core.exam

import java.security.MessageDigest
import kotlinx.serialization.Serializable

/** The phone's clocks at one moment. [boot] changes with every start of the phone; -1 when unknown. */
data class ClockReading(val elapsed: Long, val wall: Long, val boot: Int)

/*
 * The saved round: a running quiz as it is written to the phone (ADR 0019, section 6). It holds ids and
 * places in the content, never question or answer text.
 */

internal const val ROUND_VERSION = 1

@Serializable
internal data class SavedRound(
    val version: Int,
    val mode: QuizMode,
    val mock: Int? = null,
    val seenBefore: Boolean = false,
    val repeat: Boolean = false,
    val domains: List<String>,
    val index: Int,
    val optionsHash: String,
    val questions: List<SavedQuestion>,
    val clock: SavedClock? = null,
    val ended: SavedEnd? = null,
)

/** [order] and [ticked] are places of options in the content file. */
@Serializable
internal data class SavedQuestion(
    val id: String,
    val order: List<Int>,
    val ticked: List<Int> = emptyList(),
    val explained: Boolean = false,
    val gaveUp: Boolean = false,
    val flagged: Boolean = false,
)

/** [left] is the time left at the save, the other three are the clocks of that moment. */
@Serializable
internal data class SavedClock(val left: Long, val elapsed: Long, val at: Long, val boot: Int)

/**
 * A round that is over. [right] holds the results that are not stored yet, by question id. [score] counts
 * all questions of the round by domain id, so that the history needs no content; it is empty in a round
 * that ended before there was a history.
 */
@Serializable
internal data class SavedEnd(
    val at: Long,
    val timeRanOut: Boolean,
    val right: Map<String, Boolean>,
    val score: Map<String, RoundScore> = emptyMap(),
)

/** What the history keeps of an ended round; null when there is nothing to add. */
internal fun historyOf(saved: SavedRound): HistoryRound? {
    val end = saved.ended?.takeIf { it.score.isNotEmpty() } ?: return null
    return HistoryRound(end.at, saved.mode, saved.mock, saved.seenBefore, saved.repeat, end.timeRanOut, end.score)
}

/** What a saved round turns out to be against the content of today. */
internal sealed interface Restored {
    class Running(val round: QuizRound) : Restored

    /** A question of it is gone or has other options. */
    data object Changed : Restored

    /** It does not fit together. */
    data object Damaged : Restored
}

internal fun savedOf(running: QuizRound, clock: ClockReading, ended: SavedEnd? = null) = SavedRound(
    version = ROUND_VERSION,
    mode = running.mode,
    mock = running.mock?.number,
    seenBefore = running.mock?.seenBefore == true,
    repeat = running.repeat,
    domains = running.domains.map { it.id },
    index = running.index,
    optionsHash = optionsHash(running.questions),
    questions = running.questions.mapIndexed { i, question ->
        val answer = running.answers[i]
        SavedQuestion(
            question.id,
            running.orders[i],
            answer.ticked.sorted(),
            answer.explained,
            answer.gaveUp,
            answer.flagged,
        )
    },
    clock = running.deadline?.let {
        SavedClock((it - clock.elapsed).coerceAtLeast(0), clock.elapsed, clock.wall, clock.boot)
    },
    ended = ended,
)

/** True when the phone was started again after [saved]. */
internal fun restarted(saved: SavedClock, now: ClockReading) = now.boot != saved.boot || now.elapsed < saved.elapsed

/**
 * The time left now, never more than at the save. Without a restart only the clock since the start of the
 * phone counts; after one the wall clock, but at least the time the phone has been up.
 */
internal fun timeLeft(saved: SavedClock, now: ClockReading): Long = saved.left -
    if (restarted(saved, now)) maxOf(now.wall - saved.at, now.elapsed, 0) else now.elapsed - saved.elapsed

/** SHA-256 over ids, "select" and the options. Each part has its length in front, so none run together. */
internal fun optionsHash(questions: List<Question>): String {
    val digest = MessageDigest.getInstance("SHA-256")
    fun add(text: String) = digest.update("${text.length}:$text".encodeToByteArray())
    for (question in questions) {
        add(question.id)
        add("${question.select}")
        add("${question.options.size}")
        for (option in question.options) {
            add(option.text)
            add("${option.correct}")
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}

/** The running round that [saved] describes. A changed question is found before anything else. */
internal fun restore(saved: SavedRound, exam: Exam, now: ClockReading): Restored {
    val bank = exam.questionBank.associateBy { it.id }
    val questions = saved.questions.map { bank[it.id] ?: return Restored.Changed }
    val domains = saved.domains.map { id -> exam.domains.find { it.id == id } ?: return Restored.Changed }
    if (optionsHash(questions) != saved.optionsHash) return Restored.Changed
    val fits = domains.isNotEmpty() && saved.index in questions.indices &&
        saved.questions.zip(questions).all { (kept, question) ->
            kept.order.sorted() == question.options.indices.toList() &&
                kept.ticked.all { it in question.options.indices }
        }
    if (!fits) return Restored.Damaged
    return Restored.Running(
        QuizRound(
            domains = domains,
            questions = questions,
            orders = saved.questions.map { it.order },
            answers = saved.questions.map {
                Answer(it.ticked.toSet(), explained = it.explained, gaveUp = it.gaveUp, flagged = it.flagged)
            },
            index = saved.index,
            mode = saved.mode,
            deadline = saved.clock?.let { now.elapsed + timeLeft(it, now) },
            mock = saved.mock?.let { MockOffer(it, saved.seenBefore) },
            repeat = saved.repeat,
        ),
    )
}
