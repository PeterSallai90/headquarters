package app.headquarters.mobile.core.exam

import java.io.File

/* What the tests of the reports (#176) share. The contract is in ExamFixtures.kt. */

internal const val REPORTS_DAMAGED = "The reports could not be read. They start empty."
internal const val REPORT_NOT_SAVED = "This report could not be saved."
internal const val VERSION = "1.2.3"

internal fun ExamRig.reportsFile(exam: String = Fixture.EXAM) = File(folder, "$exam.reports.json")

internal val ExamRig.reports: ExamScreen.Reports get() = screen as ExamScreen.Reports

/** One stored report in the documented format; [note] is JSON text without the quotes. */
internal fun report(id: String, at: Long = NOW, note: String = "", kind: String = "question") =
    """{"id":"$id","kind":"$kind","at":$at,"note":"$note"}"""

internal fun ExamRig.seedReports(entries: List<String>, exam: String = Fixture.EXAM) {
    folder.mkdirs()
    reportsFile(exam).writeText("""{"version":1,"reports":[${entries.joinToString(",")}]}""")
}

internal fun ExamRig.openTheReports() {
    toHome()
    act { openReports() }
}

/** A card round with the first card turned; returns its id. */
internal fun ExamRig.turnedCard(): String {
    setUp()
    start()
    turn()
    return card.cardId
}

/** A Practice quiz with the first question explained; returns its id. */
internal fun ExamRig.explainedQuestion(minutes: Int? = null): String {
    setUpQuiz()
    if (minutes != null) limit(minutes)
    start()
    tickRight()
    check()
    return question.questionId
}

/** Opens the note of [id], types [note] and saves. */
internal fun ExamRig.reportNow(id: String, note: String = "") {
    act { report(id) }
    act { setReportNote(note) }
    act { saveReport() }
}
