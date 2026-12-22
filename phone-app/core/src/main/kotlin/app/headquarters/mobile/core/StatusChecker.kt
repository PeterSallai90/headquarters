package app.headquarters.mobile.core

import kotlinx.coroutines.flow.StateFlow

sealed interface RelayStatus {
    data object Connected : RelayStatus
    data object Offline : RelayStatus
    data object KeyRejected : RelayStatus
    data class Locked(val minutes: Int) : RelayStatus
    data object CertificateError : RelayStatus
    data object NotARelay : RelayStatus
}

/** Checks PCs side by side, with one running check per PC. */
class StatusChecker internal constructor(
    private val store: PcStore,
    private val box: SecretBox,
    private val http: RelayHttp,
    private val now: () -> Long,
) {
    constructor(store: PcStore, box: SecretBox) : this(store, box, RelayHttp(), System::currentTimeMillis)

    /** The last known status of each PC; a PC without one is not in the map. */
    val statuses: StateFlow<Map<PcId, RelayStatus>>
        get() = TODO()

    /**
     * Returns when every check has ended.
     *
     * @param manual true for "Check connection", which always sends; an automatic check skips a PC
     *   whose key was rejected or that is still locked
     */
    suspend fun checkAll(manual: Boolean): Unit = TODO()
}
