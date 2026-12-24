package app.headquarters.mobile.core.exam

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

/* What the tests of the history (#174) share. The contract is in ExamFixtures.kt. */

internal const val NO_HISTORY = "No history yet. It starts with quizzes and mock exams you finish from now on."
internal const val NO_RESULTS = "No results yet"
internal const val HISTORY_DAMAGED = "The history could not be read. It starts empty."
internal const val NOT_IN_HISTORY = "This round could not be added to the history."

/** NOW in the rig's time zone. */
internal const val NOW_TEXT = "2027-01-15 13:30"

internal val ExamRig.historyFile: File get() = File(folder, "${Fixture.EXAM}.history.json")

/** The stored rounds as they are in the file; empty without a file. */
internal fun ExamRig.stored174(): List<JsonObject> =
    if (!historyFile.exists()) {
        emptyList()
    } else {
        Json.parseToJsonElement(historyFile.readText()).jsonObject.getValue("rounds").jsonArray.map { it.jsonObject }
    }

internal fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

internal val JsonObject.at: Long get() = getValue("at").jsonPrimitive.long

/** Correct to total by domain id. */
internal val JsonObject.scores: Map<String, Pair<Int, Int>>
    get() = getValue("domains").jsonObject.mapValues { (_, score) ->
        val entry = score.jsonObject
        entry.getValue("correct").jsonPrimitive.int to entry.getValue("total").jsonPrimitive.int
    }

/** The counts that these fixture questions must give. */
internal fun expected(ids: List<String>, right: (String) -> Boolean): Map<String, Pair<Int, Int>> =
    ids.groupBy { "domain-${domainOf(it)}" }.mapValues { (_, part) -> part.count(right) to part.size }

/** One stored round in the documented format. */
internal fun entry(
    at: Long,
    domains: Map<String, Pair<Int, Int>>,
    mode: String = "practice",
    mock: Int? = null,
    seenBefore: Boolean = false,
    repeat: Boolean = false,
): String {
    val scores = domains.entries.joinToString(",") {
        """"${it.key}":{"correct":${it.value.first},"total":${it.value.second}}"""
    }
    return """{"at":$at,"mode":"$mode","mock":$mock,"seenBefore":$seenBefore,"repeat":$repeat,""" +
        """"timeRanOut":false,"domains":{$scores}}"""
}

internal fun ExamRig.seedHistory(entries: List<String>) {
    folder.mkdirs()
    historyFile.writeText("""{"version":1,"rounds":[${entries.joinToString(",")}]}""")
}

internal val ExamRig.history: ExamScreen.History get() = screen as ExamScreen.History

internal val ExamRig.historyRounds: ExamScreen.HistoryRounds get() = screen as ExamScreen.HistoryRounds

internal fun ExamRig.openTheHistory() {
    toHome()
    act { openHistory(Fixture.EXAM) }
}

internal fun ExamRig.openAllRounds() {
    openTheHistory()
    act { allRounds() }
}

/** A Practice quiz of the preset 10, answered to the end. Returns the ids. */
internal fun ExamRig.practiceRound(right: (String) -> Boolean = { true }): List<String> {
    toHome()
    act { openQuiz(Fixture.EXAM) }
    start()
    return playQuiz(right)
}
