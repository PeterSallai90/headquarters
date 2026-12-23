package app.headquarters.mobile.core

/** How long a write may take: what the PC does for it differs. */
internal enum class WriteTime { Check, Message, Start, StartFresh }

/** The one call that changes something on a relay, so that tests run without sockets. */
internal interface RelayWrites {
    /** Sent at most once. [time] chooses its time limit. */
    suspend fun post(
        address: String,
        readKey: Secret,
        writeCode: Secret,
        path: String,
        json: String,
        time: WriteTime = WriteTime.Check,
    ): PostAnswer
}

/** The request of the status check. */
internal interface RelayCheck {
    suspend fun events(address: String, readKey: Secret): RelayStatus
}
