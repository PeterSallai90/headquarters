package app.headquarters.mobile.core.exam

import app.headquarters.mobile.core.timeText
import java.time.ZoneId

/* What the two history screens show of the stored rounds. No average, trend or prediction. */

private const val NO_HISTORY = "No history yet. It starts with quizzes and mock exams you finish from now on."
private const val NO_RESULTS = "No results yet"

private fun kindOf(round: HistoryRound) = when {
    round.repeat -> "Repeat"
    round.mock != null -> "Mock exam ${round.mock}" + if (round.seenBefore) ", seen before" else ""
    round.mode == QuizMode.Exam -> "Exam"
    else -> "Practice"
}

private fun rowOf(round: HistoryRound, correct: Int, total: Int, zone: ZoneId) = HistoryRow(
    date = timeText(round.at, zone),
    kind = kindOf(round),
    score = "$correct of $total (${percent(correct, total)} %)",
)

/**
 * By domain, in the order of the exam. Repeat rounds are left out: they hold only mistakes. A domain that
 * the exam no longer has gets no section.
 */
internal fun historyScreen(exam: Exam, rounds: List<HistoryRound>, zone: ZoneId): ExamScreen.History {
    if (rounds.isEmpty()) return ExamScreen.History(emptyList(), NO_HISTORY)
    val newest = rounds.filterNot { it.repeat }.sortedByDescending { it.at }
    val domains = exam.domains.map { domain ->
        val rows = newest.mapNotNull { round ->
            round.domains[domain.id]?.let { rowOf(round, it.correct, it.total, zone) }
        }
        HistoryDomain(domain.name, rows, NO_RESULTS.takeIf { rows.isEmpty() })
    }
    return ExamScreen.History(domains, null)
}

/** Every round, newest first. The totals count all its domains, also those the exam no longer has. */
internal fun historyRoundsScreen(rounds: List<HistoryRound>, zone: ZoneId) = ExamScreen.HistoryRounds(
    rounds.sortedByDescending { it.at }.map { round ->
        val scores = round.domains.values
        rowOf(round, scores.sumOf { it.correct }, scores.sumOf { it.total }, zone)
    },
)
