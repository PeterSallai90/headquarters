package app.headquarters.mobile.core.exam

import java.io.File
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
internal enum class ReportKind {
    @SerialName("question")
    Question,

    @SerialName("card")
    Card,
}

/**
 * The owner's doubt about one item (ADR 0019, section 8): its id, the time of the last save and the
 * note. There is no text of the item in it.
 */
@Serializable
internal data class Report(val id: String, val kind: ReportKind, val at: Long, val note: String)

/** [damaged] is true when the file could not be read and was renamed to "<name>.bad". */
internal class StoredReports(val reports: List<Report>, val damaged: Boolean)

/** The reports, one file "<exam id>.reports.json" per exam in [folder], written like the results. */
class ReportStore(private val folder: File) {
    /** Exams whose file was unreadable; stays for this instance. */
    private val damaged = mutableSetOf<String>()

    private val files = JsonFile()

    internal fun load(examId: String): StoredReports = synchronized(JsonFile.LOCK) {
        stored(examId, read(examId))
    }

    /** Adds the report, in place of one with the same id. Throws when it cannot be written. */
    internal fun put(examId: String, report: Report): StoredReports =
        change(examId) { all -> all.filterNot { it.id == report.id } + report }

    /** Throws when it cannot be written. */
    internal fun remove(examId: String, id: String): StoredReports =
        change(examId) { all -> all.filterNot { it.id == id } }

    private fun change(examId: String, with: (List<Report>) -> List<Report>): StoredReports =
        synchronized(JsonFile.LOCK) {
            val reports = with(read(examId))
            files.write(file(examId), JSON.encodeToString(ReportFile(VERSION, reports)))
            stored(examId, reports)
        }

    private fun stored(examId: String, reports: List<Report>) = StoredReports(reports, examId in damaged)

    private fun file(examId: String): File {
        require(PLAIN_ID.matches(examId)) { "exam id" }
        return File(folder, "$examId.reports.json")
    }

    private fun read(examId: String): List<Report> {
        val file = file(examId)
        return runCatching {
            val text = files.read(file) ?: return emptyList()
            val read = JSON.decodeFromString<ReportFile>(text)
            require(read.version == VERSION)
            read.reports.distinctBy { it.id }
        }.getOrElse {
            damaged += examId
            files.setAside(file)
            emptyList()
        }
    }

    private companion object {
        const val VERSION = 1

        val JSON = Json {
            encodeDefaults = true
            ignoreUnknownKeys = true
        }
    }
}

@Serializable
private data class ReportFile(val version: Int, val reports: List<Report>)
