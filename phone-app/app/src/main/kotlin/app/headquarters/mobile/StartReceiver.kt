package app.headquarters.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Starts the notification service after a restart of the phone (at the first unlock) and after an
 * update of the app, if notifications are on. It reads nothing from the intent but the action.
 */
class StartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        AppGraph.parts(context).notifications.startIfWanted()
    }
}
