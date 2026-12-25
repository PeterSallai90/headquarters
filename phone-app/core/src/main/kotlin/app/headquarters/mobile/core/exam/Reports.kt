package app.headquarters.mobile.core.exam

import app.headquarters.mobile.core.timeText
import java.time.ZoneId

/* The note of a report, the list "Reported items" and the text that leaves the app by hand. */

private const val MAX_NOTE = 500

/** At most 500 characters, and never half of one that takes two places. */
internal fun noteOf(text: String): String {
    val cut = text.take(MAX_NOTE)
    return if (cut.length < text.length && cut.last().isHighSurrogate()) cut.dropLast(1) else cut
}

/** Over all exams, newest first. */
internal fun reportRows(exams: List<Exam>, reports: Map<String, List<Report>>, zone: ZoneId): List<ReportRow> =
    exams.flatMap { exam -> reports[exam.id].orEmpty().map { exam to it } }
        .sortedByDescending { it.second.at }
        .map { (exam, report) ->
            ReportRow(exam.id, exam.name, report.kind.name, report.id, timeText(report.at, zone), report.note)
        }

/** Ids, dates and notes only; no text of a question or card. */
internal fun textOf(rows: List<ReportRow>, appVersion: String): String =
    "App version $appVersion\n\n" + rows.joinToString("\n\n") { row ->
        val head = "${row.examId} | ${row.id} | ${row.kind.lowercase()} | ${row.date}"
        val note = if (row.note.isEmpty()) emptyList() else row.note.lines().map { "  $it" }
        (listOf(head) + note).joinToString("\n")
    }
