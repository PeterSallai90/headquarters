package app.headquarters.mobile.core

import java.io.File

data class Pc(
    val id: PcId,
    val name: String,
    val address: String,
    val readKey: Sealed,
    val writeCode: Sealed?,
    val writeCodeLost: Boolean = false,
    val readKeyRejected: Boolean = false,
)

/** [damaged] is true when the file could not be read and was renamed to "<name>.bad". */
class StoredPcs(val pcs: List<Pc>, val damaged: Boolean)

/** The stored list in one JSON file, replaced atomically on every change. */
class PcStore(private val file: File) {
    fun load(): StoredPcs = TODO()

    /** Adds the PC, or replaces the stored one with the same id. */
    fun save(pc: Pc): Unit = TODO()

    fun remove(id: PcId): Unit = TODO()
}
