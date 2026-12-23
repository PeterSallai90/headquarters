package app.headquarters.mobile.ui

import androidx.compose.foundation.lazy.LazyListState
import app.headquarters.mobile.core.ThreadKey
import app.headquarters.mobile.core.ThreadView

/**
 * Where the owner is in the lists. Kept outside the screen, so that turning the phone or coming back
 * to the app keeps the place.
 */
class Places {
    val threadList = LazyListState()
    private val threads = HashMap<ThreadKey, ThreadPlace>()

    /** A thread is opened at its newest message. */
    fun thread(view: ThreadView): ThreadPlace =
        threads.getOrPut(view.key) {
            // A thread that is held open may have no message.
            ThreadPlace(LazyListState(firstVisibleItemIndex = maxOf(view.items.lastIndex, 0)))
        }

    fun closeThreads() = threads.clear()
}

/** @param newest the id of the newest message that was shown */
class ThreadPlace(val list: LazyListState, var newest: String? = null)
