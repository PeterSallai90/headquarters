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

/** One listening session; [key] is its [sessionKey]. */
internal data class Listener(val session: String, val key: String, val account: String?)

/** An answer of `/presence`; [accounts] says for each account whether someone listens. */
internal data class Presence(val sessions: List<Listener>, val accounts: Map<String, Boolean>)

/** The accounts a session can listen for. */
internal val ACCOUNTS = listOf("C", "P", "L")

/** What the phone reads from a relay. */
internal interface RelayReads {
    /** The PC id, in lower case. */
    suspend fun info(address: String, key: Secret): ReadAnswer<String>

    suspend fun presence(address: String, key: Secret): ReadAnswer<Presence>

    /** What can be started on the PC and what was (#139); [ReadAnswer.Missing] when its channel is too old. */
    suspend fun starter(address: String, key: Secret): ReadAnswer<Starter>

    suspend fun messages(address: String, key: Secret, limit: Int, offset: Int, open: Boolean): ReadAnswer<Page>

    suspend fun changes(address: String, key: Secret, after: String, waitSeconds: Int): ReadAnswer<Changes>
}
