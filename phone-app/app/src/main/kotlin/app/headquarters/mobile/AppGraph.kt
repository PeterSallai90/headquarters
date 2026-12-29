package app.headquarters.mobile

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import app.headquarters.mobile.core.AppModel
import app.headquarters.mobile.core.MessageCache
import app.headquarters.mobile.core.MessageSync
import app.headquarters.mobile.core.MessagesModel
import app.headquarters.mobile.core.NotifyModel
import app.headquarters.mobile.core.NotifyStore
import app.headquarters.mobile.core.PcStore
import app.headquarters.mobile.core.RelayWriter
import app.headquarters.mobile.core.SessionsModel
import app.headquarters.mobile.core.StatusChecker
import app.headquarters.mobile.core.UpdateModel
import app.headquarters.mobile.core.WriteModel
import app.headquarters.mobile.core.exam.ExamContent
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.HistoryStore
import app.headquarters.mobile.core.exam.ReportStore
import app.headquarters.mobile.core.exam.ResultStore
import app.headquarters.mobile.core.exam.RoundStore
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
    class Parts(
        val model: AppModel,
        val messages: MessagesModel,
        val writes: WriteModel,
        val sessions: SessionsModel,
        val places: Places,
        val exam: ExamModel,
        val update: UpdateModel,
        val sync: MessageSync,
        val notifications: NotifyModel,
    )

    private var parts: Parts? = null

    /** The objects, if they were made already; asking does not read anything. */
    val created: Parts? get() = parts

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
        // One for all screen models: never two fingerprint windows at a time.
        val writer = RelayWriter(store, box, vault)
        val model = AppModel(
            store = store,
            box = box,
            vault = vault,
            checker = checker,
            writer = writer,
            scope = scope,
            sync = sync,
        )
        val messages = MessagesModel(sync, scope, Dispatchers.IO, ZoneId.systemDefault())
        val writes = WriteModel(sync, messages, writer, checker, scope)
        val sessions = SessionsModel(sync, messages, writes, writer, checker, store, box, scope)
        // Also in the no-backup folder: results, saved round, history and reports of "Exam practice".
        val examFolder = File(context.noBackupFilesDir, "exam-practice")
        // A time limit needs a clock that counts through sleep and that the phone's time cannot move.
        val exam = ExamModel(
            ExamContent(),
            ResultStore(examFolder),
            RoundStore(examFolder),
            HistoryStore(examFolder),
            ReportStore(examFolder),
            scope,
            Dispatchers.IO,
            elapsed = SystemClock::elapsedRealtime,
            // Tells a restart of the phone apart, for the clock of a saved round.
            boot = { Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1) },
            now = System::currentTimeMillis,
            zone = ZoneId.systemDefault(),
        )
        // In the no-backup folder too: a downloaded update, only until Android has it (#117).
        val update = UpdateModel(
            store,
            box,
            checker,
            AndroidPackages(context) { screen.get() },
            File(context.noBackupFilesDir, "app-update"),
            scope,
        )
        // It gets the store and the sync, never the writer or the write codes.
        val notifications = NotifyModel(
            sync,
            messages,
            store,
            NotifyStore(context.noBackupFilesDir),
            AndroidNotices(context),
            scope,
            Dispatchers.IO,
        )
        return Parts(model, messages, writes, sessions, Places(), exam, update, sync, notifications)
    }
}
