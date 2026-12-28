package app.headquarters.mobile.core

import java.io.File

/** The answer of `/app` (#117): the app a PC offers. */
internal class PublishedApp(
    val applicationId: String,
    val versionCode: Long,
    val versionName: String,
    val size: Long,
    val sha256: String,
)

/** What a download came to. */
internal sealed interface Download {
    /** The transfer ended by itself; [size] and [sha256] are of what arrived. */
    class Done(val size: Long, val sha256: String) : Download

    /** 404 or 500. */
    data object Gone : Download

    /** 503. */
    data object Busy : Download

    /** Writing on the phone failed. */
    data object NotStored : Download

    class Failed(val status: RelayStatus) : Download
}

/** The two reads of the self-update. */
internal interface UpdateSource {
    suspend fun app(address: String, key: Secret): ReadAnswer<PublishedApp>

    /** Stores the file of [size] bytes in [to]; [progress] is told how many bytes have arrived. */
    suspend fun apk(address: String, key: Secret, size: Long, to: File, progress: (Long) -> Unit): Download
}

/** A version of an app. */
class AppVersion(val applicationId: String, val versionCode: Long, val versionName: String)

/** What Android did with a file. */
enum class InstallResult { Installed, Cancelled, OtherSignature, NoSpace, Refused }

/** The Android part of the self-update. */
interface AppPackages {
    fun installed(): AppVersion

    /** Read from the file itself; null when it is not a readable APK. */
    fun inFile(file: File): AppVersion?

    /** Hands the file to Android and waits for the result; giving up the coroutine gives up the session. */
    suspend fun install(file: File): InstallResult
}
