package app.headquarters.mobile.core

/** [session] is the [sessionKey]; [account] is set only when [session] is empty. */
data class ThreadKey(val pc: PcId, val session: String, val account: String?)

data class ThreadRow(
    val key: ThreadKey,
    val title: String,
    val pcName: String,
    val preview: PrivateText,
    val time: String,
    val question: Boolean,
    val listening: Boolean,
    val old: Boolean,
)

enum class Sender { Session, Owner, Automated }

/** One line of the flat list of a thread; [message] is the message's id. */
sealed interface ThreadItem {
    val message: String

    /**
     * @param label "Automated message" for [Sender.Automated]
     * @param question an open question
     * @param status "waiting" or "picked up", for a task
     */
    data class Head(
        override val message: String,
        val sender: Sender,
        val label: String?,
        val time: String,
        val question: Boolean,
        val status: String?,
    ) : ThreadItem

    /** @param showAll this is the start of a long text, and "Show all" follows it */
    data class Text(override val message: String, val text: PrivateText, val showAll: Boolean) : ThreadItem

    data class Choice(override val message: String, val text: PrivateText) : ThreadItem

    /** @param label who answered, for example "Answered by voice" */
    data class Answered(override val message: String, val label: String, val text: PrivateText) : ThreadItem
}

data class ThreadView(val key: ThreadKey, val title: String, val pcName: String, val items: List<ThreadItem>)
