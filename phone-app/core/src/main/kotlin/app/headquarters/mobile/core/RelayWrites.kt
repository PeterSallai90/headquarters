package app.headquarters.mobile.core

/** The one call that changes something on a relay, so that tests run without sockets. */
internal interface RelayWrites {
    /** Sent at most once. [slow] gives it the long time limit of an answer, new message or delete. */
    suspend fun post(
        address: String,
        readKey: Secret,
        writeCode: Secret,
        path: String,
        json: String,
        slow: Boolean = false,
    ): PostAnswer
}

/** The request of the status check. */
internal interface RelayCheck {
    suspend fun events(address: String, readKey: Secret): RelayStatus
}
