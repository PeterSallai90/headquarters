package app.headquarters.mobile.core

import java.io.File

/** What the file of one PC holds. [messages] are oldest first. */
internal class CachedMessages(
    val machineId: String?,
    val cursor: String?,
    val updatedAt: Long,
    val messages: List<Message>,
)

/** The encrypted files `messages/<PC id>.bin` under [folder] (ADR 0017). */
class MessageCache(private val folder: File, private val box: SecretBox) {
    /** Null when there is no readable file; an unreadable one is deleted. */
    internal fun load(pc: PcId): CachedMessages? = TODO()

    internal fun save(pc: PcId, data: CachedMessages): Unit = TODO()

    fun delete(pc: PcId): Unit = TODO()

    /** Deletes files of PCs that are not in [stored], and temporary files. */
    fun cleanUp(stored: Set<PcId>): Unit = TODO()
}
