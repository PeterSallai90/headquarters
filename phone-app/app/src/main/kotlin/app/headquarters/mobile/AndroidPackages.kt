package app.headquarters.mobile

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.os.Build
import app.headquarters.mobile.core.AppPackages
import app.headquarters.mobile.core.AppVersion
import app.headquarters.mobile.core.InstallResult
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withContext

/** The Android part of the self-update (#117): platform APIs only; every rule is in :core. */
class AndroidPackages(private val context: Context, private val screen: () -> Activity?) : AppPackages {
    override fun installed(): AppVersion =
        requireNotNull(versionOf(context.packageManager.getPackageInfo(context.packageName, 0)))

    override fun inFile(file: File): AppVersion? =
        versionOf(context.packageManager.getPackageArchiveInfo(file.path, 0))

    private fun versionOf(info: PackageInfo?): AppVersion? =
        info?.let { AppVersion(it.packageName, it.longVersionCode, it.versionName.orEmpty()) }

    override suspend fun install(file: File): InstallResult {
        val installer = context.packageManager.packageInstaller
        val answers = Channel<Intent>(Channel.UNLIMITED)
        var id = NONE
        var done = false
        try {
            withContext(Dispatchers.IO) {
                // Left over from before. Not at app start: Android may end the app while the owner
                // allows installing, and that install must go on.
                installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
                id = installer.createSession(parameters(file.length()))
                installer.openSession(id).use { session ->
                    session.openWrite("app", 0, file.length()).use { out ->
                        file.inputStream().use { it.copyTo(out) }
                        session.fsync(out)
                    }
                    waiting = id to answers
                    session.commit(resultIntent(id).intentSender)
                }
            }
            val result = result(answers)
            done = true
            return result
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return InstallResult.Refused
        } finally {
            if (waiting?.second === answers) waiting = null
            if (!done && id != NONE) runCatching { installer.abandonSession(id) }
        }
    }

    private fun parameters(size: Long): PackageInstaller.SessionParams {
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        params.setSize(size)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
        }
        return params
    }

    /** Mutable, because Android adds the result; it names our receiver, so nothing else gets it. */
    private fun resultIntent(id: Int): PendingIntent {
        val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getBroadcast(
            context,
            id,
            Intent(context, InstallReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or mutable,
        )
    }

    private suspend fun result(answers: Channel<Intent>): InstallResult {
        while (true) {
            val answer = answers.receive()
            when (answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    val window = confirmationOf(answer) ?: return InstallResult.Refused
                    val activity = screen() ?: return InstallResult.Refused
                    activity.startActivity(window)
                }

                PackageInstaller.STATUS_SUCCESS -> return InstallResult.Installed

                PackageInstaller.STATUS_FAILURE_ABORTED -> return InstallResult.Cancelled

                PackageInstaller.STATUS_FAILURE_CONFLICT -> return InstallResult.OtherSignature

                PackageInstaller.STATUS_FAILURE_STORAGE -> return InstallResult.NoSpace

                else -> return InstallResult.Refused
            }
        }
    }

    private fun confirmationOf(answer: Intent): Intent? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            answer.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            answer.getParcelableExtra(Intent.EXTRA_INTENT)
        }

    companion object {
        private const val NONE = -1

        /** The session under way and where its answers go. */
        @Volatile private var waiting: Pair<Int, Channel<Intent>>? = null

        /** An answer about any other session is ignored. */
        fun answered(intent: Intent) {
            val (id, answers) = waiting ?: return
            if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, NONE) == id) answers.trySend(intent)
        }
    }
}
