package app.headquarters.mobile

import android.app.Activity
import android.content.Context
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.core.PcStore
import app.headquarters.mobile.core.RelayWriter
import app.headquarters.mobile.core.StatusChecker
import java.io.File
import java.lang.ref.WeakReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * One set of objects per app process, so that a recreated screen keeps its state and there is only
 * one write path. Used from the main thread only.
 */
object AppGraph {
    private var model: AppModel? = null

    /** The screen the fingerprint prompt belongs to. */
    private var screen = WeakReference<Activity>(null)

    fun attach(activity: Activity) {
        screen = WeakReference(activity)
    }

    fun detach(activity: Activity) {
        if (screen.get() === activity) screen.clear()
    }

    fun model(context: Context): AppModel = model ?: create(context.applicationContext).also { model = it }

    private fun create(context: Context): AppModel {
        // The no-backup folder: the stored list never leaves the phone.
        val store = PcStore(File(context.noBackupFilesDir, "pcs.json"))
        val box = KeystoreSecretBox()
        val vault = FingerprintVault(context) { screen.get() }
        return AppModel(
            store = store,
            box = box,
            vault = vault,
            checker = StatusChecker(store, box),
            writer = RelayWriter(store, box, vault),
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        )
    }
}
