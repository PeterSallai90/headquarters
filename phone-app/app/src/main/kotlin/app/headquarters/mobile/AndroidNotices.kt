package app.headquarters.mobile

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import app.headquarters.mobile.core.ASKS
import app.headquarters.mobile.core.LockScreen
import app.headquarters.mobile.core.Notice
import app.headquarters.mobile.core.NotifyPlatform
import app.headquarters.mobile.core.PrivateText

/** The Android part of the notifications (#116): platform APIs only; every rule is in :core. */
class AndroidNotices(private val context: Context) : NotifyPlatform {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        createChannels(context)
    }

    override fun allowed(): Boolean = manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(QUESTIONS)?.importance != NotificationManager.IMPORTANCE_NONE

    override fun unlimitedBattery(): Boolean = exempt(context) &&
        !context.getSystemService(ActivityManager::class.java).isBackgroundRestricted

    /** Android refuses a start from the background outside the cases it allows. */
    override fun start(): Boolean = try {
        context.startForegroundService(Intent(context, NotifyService::class.java))
        true
    } catch (e: IllegalStateException) {
        false
    } catch (e: SecurityException) {
        false
    }

    override fun post(notice: Notice) {
        val builder = builder(context, QUESTIONS)
            .setContentTitle(notice.title.value)
            .setContentText(notice.text?.value)
            .setStyle(notice.text?.let { Notification.BigTextStyle().bigText(it.value) })
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setOnlyAlertOnce(!notice.sound)
            .setContentIntent(tap(notice))
        when (notice.lockScreen) {
            LockScreen.Full -> builder.setVisibility(Notification.VISIBILITY_PUBLIC)
            LockScreen.Redacted -> builder
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(builder(context, QUESTIONS).setContentTitle(ASKS).build())
            LockScreen.Hidden -> builder.setVisibility(Notification.VISIBILITY_SECRET)
        }
        manager.notify(notice.tag, NOTICE_ID, builder.build())
    }

    override fun cancel(tag: String) = manager.cancel(tag, NOTICE_ID)

    override fun active(): Set<String> = manager.activeNotifications.mapNotNullTo(HashSet()) { it.tag }

    /** Names the two ids; it is immutable and goes to our own screen. */
    private fun tap(notice: Notice): PendingIntent = activity(
        context,
        screen(context)
            .setAction(ACTION_OPEN)
            // Two notifications never count as the same pending intent.
            .setIdentifier(notice.tag)
            .putExtra(EXTRA_PC, notice.pc)
            .putExtra(EXTRA_MESSAGE, notice.message),
    )

    companion object {
        const val ACTION_OPEN = "app.headquarters.mobile.OPEN_NOTIFICATION"
        const val EXTRA_PC = "pc"
        const val EXTRA_MESSAGE = "message"

        /** The notification of the service. Those of questions have a tag, so their id cannot meet it. */
        const val ONGOING_ID = 1
        private const val NOTICE_ID = 0

        private const val QUESTIONS = "questions"
        private const val CONNECTION = "connection"

        private fun createChannels(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(
                NotificationChannel(QUESTIONS, "Questions", NotificationManager.IMPORTANCE_DEFAULT),
            )
            manager.createNotificationChannel(
                NotificationChannel(CONNECTION, "Connection", NotificationManager.IMPORTANCE_LOW)
                    .apply { setShowBadge(false) },
            )
        }

        private fun builder(context: Context, channel: String) =
            Notification.Builder(context, channel).setSmallIcon(R.drawable.ic_notification)

        private fun screen(context: Context) = Intent(context, MainActivity::class.java).addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP,
        )

        private fun activity(context: Context, intent: Intent): PendingIntent = PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        /** The notification of the running service. It names PCs, so a locked phone does not show it. */
        fun ongoing(context: Context, states: PrivateText?): Notification {
            createChannels(context)
            val builder = builder(context, CONNECTION)
                .setContentTitle("Waiting for questions")
                .setContentText(states?.value)
                .setStyle(states?.let { Notification.BigTextStyle().bigText(it.value) })
                .setVisibility(Notification.VISIBILITY_SECRET)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(activity(context, screen(context)))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            }
            return builder.build()
        }

        private fun exempt(context: Context) = context.getSystemService(PowerManager::class.java)
            .isIgnoringBatteryOptimizations(context.packageName)

        /** Android's settings of this app's notifications. */
        fun notificationSettings(context: Context): Intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)

        /**
         * Android's question about the battery exemption. With the exemption given, what is still wrong
         * is "Restricted", which is changed on the app's own page.
         */
        fun batterySetting(context: Context): Intent = Intent(
            if (exempt(context)) {
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS
            } else {
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
            },
            Uri.fromParts("package", context.packageName, null),
        )
    }
}
