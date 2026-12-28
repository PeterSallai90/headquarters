package app.headquarters.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Android's word about an install (#117). Not exported: only our own pending intent reaches it. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = AndroidPackages.answered(intent)
}
