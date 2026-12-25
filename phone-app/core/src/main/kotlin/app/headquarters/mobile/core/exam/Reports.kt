package app.headquarters.mobile.core.exam

import app.headquarters.mobile.core.timeText
import java.text.BreakIterator
import java.time.ZoneId

/* The note of a report, the list "Reported items" and the text that leaves the app by hand. */

private const val MAX_NOTE = 500

/**
 * The note after [old] was changed to [new]: at most 500 characters. What is typed or pasted gets only
 * the room that is left where it goes in, so nothing that was there is pushed out. An emoji is never cut.
 */
internal fun noteOf(old: String, new: String): String {
    if (new.length <= MAX_NOTE) return new
    val shortest = minOf(old.length, new.length)
    var start = 0
    while (start < shortest && old[start] == new[start]) start++
    if (start > 0 && old[start - 1].isHighSurrogate()) start--
    var end = 0
    while (end < shortest - start && old[old.length - 1 - end] == new[new.length - 1 - end]) end++
    if (end > 0 && new[new.length - end].isLowSurrogate()) end--
    val added = new.substring(start, new.length - end)
    return new.take(start) + startOf(added, MAX_NOTE - start - end) + new.takeLast(end)
}

/** The first characters of [text] that fit into [room], cut only between two of them. */
private fun startOf(text: String, room: Int): String {
    if (room <= 0) return ""
    if (text.length <= room) return text
    val characters = BreakIterator.getCharacterInstance().apply { setText(text) }
    val cut = if (characters.isBoundary(room)) room else characters.preceding(room)
    return text.take(cut)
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
