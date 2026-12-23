package app.headquarters.mobile.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** A project a PC offers to start a session for (#139). */
data class StarterProject(val id: String, val name: String)

/** What a PC says about a started session. */
internal enum class SessionState { Starting, Listening, NotListening, Busy }

/**
 * A session the PC started. [session] is its name in the threads, null when the PC does not say it; [model] is
 * null for "Default".
 */
internal data class StartedSession(
    val id: String,
    val project: String,
    val session: String?,
    val account: String,
    val model: String?,
    val state: SessionState,
    val started: String,
)

/**
 * An answer of `GET /starter`.
 *
 * @param configured starting sessions is set up on the PC
 * @param startFresh the PC's channel has "Start fresh"
 */
internal data class Starter(
    val configured: Boolean,
    val startFresh: Boolean,
    val projects: List<StarterProject>,
    val accounts: List<String>,
    val models: List<String>,
    val sessions: List<StartedSession>,
)

private const val ID_LENGTH = 64

private val STATES = mapOf(
    "starting" to SessionState.Starting,
    "listening" to SessionState.Listening,
    "started, not listening" to SessionState.NotListening,
    "busy" to SessionState.Busy,
)

/** Read field by field: a wrong type gives the default; an entry without a usable id is left out. */
internal fun starterOf(json: JsonObject): Starter = Starter(
    configured = json["configured"].isTrue(),
    startFresh = json["startFresh"].isTrue(),
    // An id is listed once: the screens tell entries apart by it.
    projects = json.objects("projects").mapNotNull(::projectOf).distinctBy { it.id },
    accounts = json.texts("accounts").filter { it in ACCOUNTS }.distinct(),
    models = json.texts("models").filter { it.isNotEmpty() }.distinct(),
    sessions = json.objects("sessions").mapNotNull(::sessionOf).distinctBy { it.id },
)

private fun projectOf(json: JsonObject): StarterProject? {
    val id = idOf(json) ?: return null
    return StarterProject(id, json["name"].string() ?: id)
}

private fun sessionOf(json: JsonObject): StartedSession? {
    val id = idOf(json) ?: return null
    val account = json["account"].string()?.takeIf { it in ACCOUNTS } ?: return null
    return StartedSession(
        id = id,
        project = json["project"].string().orEmpty(),
        session = json["session"].string(),
        account = account,
        model = json["model"].string(),
        state = STATES[json["state"].string()] ?: SessionState.Busy,
        started = json["started"].string().orEmpty(),
    )
}

private fun idOf(json: JsonObject): String? = json["id"].string()?.takeIf { it.length in 1..ID_LENGTH }

private fun JsonElement?.isTrue(): Boolean = (this as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull == true

private fun JsonObject.array(name: String): List<JsonElement> = (get(name) as? JsonArray).orEmpty()

private fun JsonObject.objects(name: String): List<JsonObject> = array(name).mapNotNull { it as? JsonObject }

private fun JsonObject.texts(name: String): List<String> = array(name).mapNotNull { it.string() }
