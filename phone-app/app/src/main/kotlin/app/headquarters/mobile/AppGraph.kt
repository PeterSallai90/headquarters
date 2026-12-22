package app.headquarters.mobile

import android.app.Activity
import android.content.Context
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.core.MessageCache
import app.headquarters.mobile.core.MessageSync
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.PcStore
import app.headquarters.mobile.core.RelayWriter
import app.headquarters.mobile.core.StatusChecker
import app.headquarters.mobile.ui.Places
import java.io.File
import java.lang.ref.WeakReference
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * One set of objects per app process, so that a recreated screen keeps its state and there is only
 * one write path. Used from the main thread only.
 */
object AppGraph {
    class Parts(val model: AppModel, val messages: MessagesModel, val places: Places)

    private var parts: Parts? = null

    /** The screen the fingerprint prompt belongs to. */
    private var screen = WeakReference<Activity>(null)

    fun attach(activity: Activity) {
        screen = WeakReference(activity)
    }

    fun detach(activity: Activity) {
        if (screen.get() === activity) screen.clear()
    }

    fun parts(context: Context): Parts = parts ?: create(context.applicationContext).also { parts = it }

    private fun create(context: Context): Parts {
        // The no-backup folder: the stored list and the messages never leave the phone.
        val store = PcStore(File(context.noBackupFilesDir, "pcs.json"))
        val box = KeystoreSecretBox()
        val vault = FingerprintVault(context) { screen.get() }
        val checker = StatusChecker(store, box)
        // A key of its own: a replaced cache key never costs the stored read keys.
        val cache = MessageCache(context.noBackupFilesDir, KeystoreSecretBox("message-cache", "message-cache"))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val sync = MessageSync(store, box, checker, cache, scope, Dispatchers.IO)
        val model = AppModel(
            store = store,
            box = box,
            vault = vault,
            checker = checker,
            writer = RelayWriter(store, box, vault),
            scope = scope,
            sync = sync,
        )
        val messages = MessagesModel(store, sync, scope, Dispatchers.IO, ZoneId.systemDefault())
        return Parts(model, messages, Places())
    }
}
