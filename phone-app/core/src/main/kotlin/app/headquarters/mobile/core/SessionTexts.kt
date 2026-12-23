package app.headquarters.mobile.core

/** The words of "Sessions" and "Start a session" (#139). */
internal const val STARTING_STATE = "Starting..."
internal const val LISTENING_STATE = "Listening. You can write to it."
internal const val NOT_LISTENING_STATE =
    "Open on the PC, but not listening. It may be waiting at a question on the PC."
internal const val BUSY_STATE = "Not listening right now. It may be working."
internal const val NO_SESSIONS = "No sessions started from the phone."

internal const val LOADING = "Loading..."
internal const val CHECKING_PC = "Checking..."
internal const val LIST_NOT_READ = "The list could not be read."
internal const val LIST_OLD = "The list of this PC is old. Go back and tap Refresh."

internal const val NOT_SET_UP = "Starting sessions is not set up on this PC."
internal const val CHANNEL_TOO_OLD = "This PC's channel is too old to start sessions."
internal const val NOTHING_OFFERED = "This PC offers nothing to start."
internal const val UPDATE_CHANNEL = "Update the channel on this PC to use Start fresh."

internal const val STARTING_FRESH = "Starting fresh..."
internal const val STARTING_LINE = "Starting... A message you send now is picked up when it listens."
internal const val FRESH_LINE =
    "Old session stopped. Starting a new one... A message you send now is picked up when it listens."
internal const val STOPPED = "Stopped."

private const val NOT_OFFERED = "This choice is no longer offered. Check and try again."
private const val ALREADY_LISTENING = "A session is already listening for this account on this PC."
private const val ALREADY_STARTING = "A session for this account is already starting."
private const val FOLDER_MISSING = "The project folder is missing on the PC."
private const val LAUNCHER_FAILED = "The PC could not open the session."
private const val ENDED = "This session has already ended, or cannot be stopped from the phone."
private const val NOTHING_NEW = "Nothing new was started."
internal const val STOP_FAILED = "Could not stop the session. Nothing new was started."
private const val NOT_SURE = "Not sure it worked. Check the list before you try again."
private const val NOT_FRESH = "Not started fresh. The running session was not stopped."
private const val NOT_STARTED = "The old session was stopped, but the new one did not start."

internal const val STOP_QUESTION =
    "Stop this session? Its window on the PC closes; unsaved work in it can be lost."

internal fun freshQuestion(project: String, account: String, model: String, pc: String): String =
    "Start fresh? This stops the session and starts a new one: $project, account $account, model $model, " +
        "on $pc. Its window on the PC closes; unsaved work in it can be lost."

internal fun stateText(state: SessionState): String = when (state) {
    SessionState.Starting -> STARTING_STATE
    SessionState.Listening -> LISTENING_STATE
    SessionState.NotListening -> NOT_LISTENING_STATE
    SessionState.Busy -> BUSY_STATE
}

internal fun refusalText(why: StartRefusal): String = when (why) {
    StartRefusal.NotSetUp -> NOT_SET_UP
    StartRefusal.NotOffered -> NOT_OFFERED
    StartRefusal.AlreadyListening -> ALREADY_LISTENING
    StartRefusal.AlreadyStarting -> ALREADY_STARTING
    is StartRefusal.TooLate -> "Too late today: the PC shuts down at ${why.time}. No new sessions."
    StartRefusal.FolderMissing -> FOLDER_MISSING
    StartRefusal.LauncherFailed -> LAUNCHER_FAILED
}

/**
 * What a start, stop or "Start fresh" came to.
 *
 * @param ended the session was gone from the list before anything was sent
 */
internal fun sessionResultText(request: WriteRequest, result: WriteResult, ended: Boolean): String {
    val gone = if (request is WriteRequest.StartFresh) "$ENDED $NOTHING_NEW" else ENDED
    return when (result) {
        is WriteResult.Created -> if (request is WriteRequest.StartFresh) FRESH_LINE else STARTING_LINE
        WriteResult.Accepted -> STOPPED
        WriteResult.Gone -> gone
        WriteResult.Withdrawn -> if (ended) gone else CANCELLED
        is WriteResult.StartRefused -> {
            val first = when (result.oldStopped) {
                null -> null
                false -> NOT_FRESH
                true -> NOT_STARTED
            }
            listOfNotNull(first, refusalText(result.why)).joinToString(" ")
        }

        is WriteResult.Failed -> "${statusText(result.status)}. Nothing was sent."
        WriteResult.Unsure -> NOT_SURE
        // 400 to a stop: what was chosen is not there any more.
        WriteResult.Refused -> NOT_OFFERED
        else -> textOf(result)
    }
}
