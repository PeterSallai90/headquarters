package app.headquarters.mobile.core

/**
 * What Android may show of a notification on the lock screen. [Redacted]: the text without content,
 * when the phone's own setting hides sensitive content. [Hidden]: nothing.
 */
enum class LockScreen { Full, Redacted, Hidden }

/**
 * One notification. [tag] is built from internal ids only, because Android writes tags to its log.
 * [pc] and [message] say which thread a tap opens; without them it opens the app.
 */
class Notice(
    val tag: String,
    val title: PrivateText,
    val text: PrivateText?,
    val lockScreen: LockScreen,
    val sound: Boolean,
    val pc: String?,
    val message: String?,
)

/** All that a locked phone shows of a question or of the summary, unless the owner wants the text there. */
const val ASKS = "A session asks you something"

/** More new questions than this at once give one summary. */
private const val OWN_LIMIT = 5

private const val SUMMARY_TAG = "sum"
private const val QUESTION_TAG = "q:"
private const val KEY_TAG = "key:"

private fun questionTag(pc: PcId, message: String) = "$QUESTION_TAG${pc.value}:$message"

private fun keyTag(pc: PcId) = "$KEY_TAG${pc.value}"

/** How a question looks right now. */
internal data class LockView(val locked: Boolean, val textOnLockScreen: Boolean) {
    /** The phone is locked and may show nothing but [ASKS]. */
    val withoutContent get() = locked && !textOnLockScreen
}

/** What one look at the sync asks of Android, and what is to be stored afterwards. */
internal class NotifyOutcome(
    val cancel: List<String>,
    val post: List<Notice>,
    val notified: Map<PcId, PcNotified>,
    /** How many questions the summary counts now. */
    val summary: Int,
)

private class Ids(was: PcNotified?) {
    val own = LinkedHashSet(was?.own.orEmpty())
    val summed = LinkedHashSet(was?.summed.orEmpty())
    var keyRejected = was?.keyRejected == true
}

/**
 * The rules of the notifications (ADR 0020, rules 11 and 12).
 *
 * @param listed the stored PCs
 * @param onScreen the thread the owner looks at; null while the app is not visible
 * @param restyle the lock screen or its setting changed since the last look
 * @param summary what the summary counted at the last look; null after a start of the app
 * @param shown the tags of the notifications that Android still shows
 * @param allowed Android lets the app notify; without that nothing counts as notified
 */
internal fun notifyOutcome(
    stored: Map<PcId, PcNotified>,
    listed: List<PcId>,
    state: SyncState,
    samePc: Map<PcId, PcId>,
    onScreen: ThreadKey?,
    view: LockView,
    restyle: Boolean,
    summary: Int?,
    shown: Set<String>,
    allowed: Boolean,
): NotifyOutcome {
    val cancel = ArrayList<String>()
    val post = ArrayList<Notice>()
    for ((id, was) in stored) {
        if (id in listed) continue
        was.own.forEach { cancel.add(questionTag(id, it)) }
        if (was.keyRejected) cancel.add(keyTag(id))
    }
    val counted = listed.filterNot { it in samePc }
    val before = summary ?: counted.sumOf { stored[it]?.summed?.size ?: 0 }
    val known = state.pcs.associateBy { it.id }
    val next = listed.associateWith { Ids(stored[it]) }
    val fresh = ArrayList<Pair<PcMessages, Message>>()
    for ((id, ids) in next) {
        if (id in samePc) {
            // Its ids stay, so that it does not notify again if it is listed on its own later.
            (ids.own.map { questionTag(id, it) } + keyTag(id)).filterTo(cancel) { it in shown }
            continue
        }
        val pc = known[id] ?: continue
        if (pc.status == RelayStatus.KeyRejected && !ids.keyRejected && allowed) {
            post.add(keyNotice(pc, sound = keyTag(id) !in shown))
            ids.keyRejected = true
        }
        if (pc.status == RelayStatus.Connected && ids.keyRejected) {
            cancel.add(keyTag(id))
            ids.keyRejected = false
        }
        // Only a complete list says that a question is gone.
        if (!pc.complete) continue
        val open = pc.messages.filter { it.isOpenQuestion }
        val still = open.mapTo(HashSet()) { it.id }
        ids.own.filterNot { it in still }.forEach { cancel.add(questionTag(id, it)) }
        ids.own.retainAll(still)
        ids.summed.retainAll(still)
        for (message in open) {
            if (message.id in ids.own || message.id in ids.summed) continue
            if (onScreen == keyOf(id, message)) {
                ids.own.add(message.id)
            } else if (allowed) {
                fresh.add(pc to message)
            }
        }
    }
    val tooMany = fresh.size > OWN_LIMIT
    for ((pc, message) in fresh) {
        val ids = next.getValue(pc.id)
        if (tooMany) {
            ids.summed.add(message.id)
        } else {
            val sound = questionTag(pc.id, message.id) !in shown
            post.add(questionNotice(pc, message, view, sound))
            ids.own.add(message.id)
        }
    }
    if (restyle && allowed) {
        val posted = post.mapTo(HashSet()) { it.tag }
        for ((id, ids) in next) {
            if (id in samePc) continue
            val pc = known[id]
            val cached = pc?.messages?.associateBy { it.id }.orEmpty()
            for (messageId in ids.own) {
                val tag = questionTag(id, messageId)
                if (tag !in shown || tag in posted) continue
                val message = cached[messageId]
                if (pc != null && message != null) {
                    post.add(questionNotice(pc, message, view, sound = false))
                } else if (view.withoutContent) {
                    // The text that is shown cannot be built again, and a locked phone must not keep it.
                    post.add(neutralNotice(id, messageId, view))
                }
            }
        }
    }
    val after = counted.sumOf { next.getValue(it).summed.size }
    val visible = SUMMARY_TAG in shown
    when {
        after == 0 -> if (before > 0 || visible) cancel.add(SUMMARY_TAG)
        // It grew. One that is shown but was never stored is the same one again, so it stays quiet.
        tooMany -> post.add(summaryNotice(after, view, sound = before > 0 || !visible))
        // One that was swiped away does not come back.
        (after != before || restyle) && visible && allowed -> post.add(summaryNotice(after, view, sound = false))
    }
    val notified = LinkedHashMap<PcId, PcNotified>()
    for ((id, ids) in next) {
        val kept = PcNotified(ids.own.toList(), ids.summed.toList(), ids.keyRejected)
        if (kept != PcNotified()) notified[id] = kept
    }
    return NotifyOutcome(cancel, post, notified, after)
}

/** Every tag that stands for what is stored, and every one of ours that is still shown. */
internal fun notifyTags(stored: Map<PcId, PcNotified>, shown: Set<String>): Set<String> {
    val tags = LinkedHashSet<String>()
    for ((id, was) in stored) {
        was.own.forEach { tags.add(questionTag(id, it)) }
        if (was.keyRejected) tags.add(keyTag(id))
        if (was.summed.isNotEmpty()) tags.add(SUMMARY_TAG)
    }
    shown.filterTo(tags) { it == SUMMARY_TAG || it.startsWith(QUESTION_TAG) || it.startsWith(KEY_TAG) }
    return tags
}

private fun lockScreenOf(view: LockView) = if (view.textOnLockScreen) LockScreen.Full else LockScreen.Redacted

private fun questionNotice(pc: PcMessages, message: Message, view: LockView, sound: Boolean): Notice {
    val session = preview(titleOf(keyOf(pc.id, message), message))
    return Notice(
        tag = questionTag(pc.id, message.id),
        title = PrivateText(if (view.withoutContent) ASKS else "$session · ${pc.name}"),
        text = if (view.withoutContent) null else PrivateText(preview(message.text.value)),
        lockScreen = lockScreenOf(view),
        sound = sound,
        pc = pc.id.value,
        message = message.id,
    )
}

/** A question of which only the ids are left: no content, and a tap still opens its thread. */
private fun neutralNotice(pc: PcId, message: String, view: LockView) = Notice(
    tag = questionTag(pc, message),
    title = PrivateText(ASKS),
    text = null,
    lockScreen = lockScreenOf(view),
    sound = false,
    pc = pc.value,
    message = message,
)

/** A locked phone does not show the count either. */
private fun summaryNotice(count: Int, view: LockView, sound: Boolean) = Notice(
    tag = SUMMARY_TAG,
    title = PrivateText(
        when {
            view.withoutContent -> ASKS
            count == 1 -> "1 question waiting"
            else -> "$count questions waiting"
        },
    ),
    text = null,
    lockScreen = lockScreenOf(view),
    sound = sound,
    pc = null,
    message = null,
)

private fun keyNotice(pc: PcMessages, sound: Boolean) = Notice(
    tag = keyTag(pc.id),
    title = PrivateText("${pc.name}: key rejected. Open the app."),
    text = null,
    // It names a PC.
    lockScreen = LockScreen.Hidden,
    sound = sound,
    pc = null,
    message = null,
)

/** The text of the ongoing notification: each PC and its state; null is a PC at its first check. */
internal fun ongoingText(pcs: List<Pair<String, RelayStatus?>>): String = pcs.joinToString(" · ") { (name, status) ->
    val word = when (status) {
        null -> "checking..."
        // Without the minutes: they would be out of date at once.
        is RelayStatus.Locked -> "locked"
        else -> statusText(status)
    }
    "$name: $word"
}
