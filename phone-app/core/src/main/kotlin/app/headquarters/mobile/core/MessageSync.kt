package app.headquarters.mobile.core

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow

/** Keeps the messages of every stored PC up to date (ADR 0017). */
class MessageSync internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val checker: StatusChecker,
    private val cache: MessageCache,
    private val relay: RelayReads,
    private val scope: CoroutineScope,
    private val work: CoroutineDispatcher,
    private val now: () -> Long,
) {
    /** A later entry for a PC, to the earlier one. */
    val samePc: StateFlow<Map<PcId, PcId>> get() = TODO()

    fun show(): Unit = TODO()

    fun hide(): Unit = TODO()

    fun wake(): Unit = TODO()

    fun refresh(): Unit = TODO()

    fun forget(id: PcId): Unit = TODO()
}
