package app.headquarters.mobile.core

import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private const val VERSION = 1

/** `notify.json` (ADR 0020, rule 9). */
@Serializable
internal data class NotifySettings(
    val version: Int = VERSION,
    val on: Boolean = false,
    val textOnLockScreen: Boolean = false,
)

/**
 * What was notified of one PC, as ids of messages. [own] have a notification of their own, [summed]
 * are part of the summary.
 */
@Serializable
internal data class PcNotified(
    val own: List<String> = emptyList(),
    val summed: List<String> = emptyList(),
    val keyRejected: Boolean = false,
)

@Serializable
private class NotifiedFile(val version: Int, val pcs: Map<String, PcNotified>)

/**
 * The two small files of the notifications under [folder], replaced atomically. They hold no text,
 * name or address, so they are not encrypted. A later format has to read version 1: an update of the
 * app must not notify again.
 */
class NotifyStore(folder: File) {
    private val settingsFile = File(folder, "notify.json")
    private val notifiedFile = File(folder, "notified.json")

    /** A missing or damaged file means off. */
    internal fun settings(): NotifySettings =
        read(settingsFile) { text -> JSON.decodeFromString<NotifySettings>(text).takeIf { it.version == VERSION } }
            ?: NotifySettings()

    internal fun save(settings: NotifySettings) = write(settingsFile, JSON.encodeToString(settings))

    /** A missing or damaged file means that nothing was notified yet. */
    internal fun notified(): Map<PcId, PcNotified> =
        read(notifiedFile) { text -> JSON.decodeFromString<NotifiedFile>(text).takeIf { it.version == VERSION } }
            ?.pcs?.mapKeys { PcId(it.key) }
            .orEmpty()

    internal fun save(notified: Map<PcId, PcNotified>) =
        write(notifiedFile, JSON.encodeToString(NotifiedFile(VERSION, notified.mapKeys { it.key.value })))

    private fun <T> read(file: File, decode: (String) -> T?): T? =
        if (file.exists()) runCatching { decode(file.readText()) }.getOrNull() else null

    private fun write(file: File, text: String) {
        file.parentFile?.mkdirs()
        val temporary = File(file.path + ".tmp")
        FileOutputStream(temporary).use { out ->
            out.write(text.encodeToByteArray())
            out.fd.sync()
        }
        Files.move(temporary.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
    }

    private companion object {
        val JSON = Json {
            encodeDefaults = true
            ignoreUnknownKeys = true
        }
    }
}
