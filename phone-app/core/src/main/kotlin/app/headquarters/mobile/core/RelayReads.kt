package app.headquarters.mobile.core

/** One page of `/messages`, newest first. */
internal class Page(val messages: List<Message>, val cursor: String, val nextOffset: Int?)

/** An answer of `/events`. */
internal class Changes(val messages: List<Message>, val cursor: String, val reset: Boolean)

internal sealed interface ReadAnswer<out T> {
    class Ok<T>(val value: T) : ReadAnswer<T>
    data object TooLarge : ReadAnswer<Nothing>

    /** 404: the relay does not have this call. */
    data object Missing : ReadAnswer<Nothing>

    /** 400: the relay refuses the cursor. */
    data object BadCursor : ReadAnswer<Nothing>
    class Failed(val status: RelayStatus) : ReadAnswer<Nothing>
}

/** What the phone reads from a relay. */
internal interface RelayReads {
    /** The PC id, in lower case. */
    suspend fun info(address: String, key: Secret): ReadAnswer<String>

    /** The [sessionKey] of each listener. */
    suspend fun presence(address: String, key: Secret): ReadAnswer<Set<String>>

    suspend fun messages(address: String, key: Secret, limit: Int, offset: Int, open: Boolean): ReadAnswer<Page>

    suspend fun changes(address: String, key: Secret, after: String, waitSeconds: Int): ReadAnswer<Changes>
}
