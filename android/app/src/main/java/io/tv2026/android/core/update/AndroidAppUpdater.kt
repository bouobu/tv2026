package io.tv2026.android.core.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import io.tv2026.android.BuildConfig
import kotlinx.coroutines.CoroutineScope
import java.io.File
import java.security.MessageDigest

/** [AppUpdater] on this device: its folder, its memory, the installed app and Android's installer. */
fun androidAppUpdater(context: Context, scope: CoroutineScope): AppUpdater {
    val pm = context.packageManager
    val installed = runCatching { pm.getPackageInfo(context.packageName, 0) }.getOrNull()
    // The app's own APK file, read as a downloaded one will be: what this device can tell of a file's signers.
    val ownSigners by lazy {
        installed?.applicationInfo?.sourceDir?.let { own -> fileSigners { flags -> pm.getPackageArchiveInfo(own, flags) } }.orEmpty()
    }
    val prefs = context.getSharedPreferences("app_update", Context.MODE_PRIVATE)
    return AppUpdater(
        scope = scope,
        dir = File(context.cacheDir, AppUpdater.DIR),
        currentVersion = installed?.versionName ?: "0",
        official = BuildConfig.OFFICIAL,
        abis = Build.SUPPORTED_ABIS.toList(),
        memory = object : UpdateMemory {
            override var lastCheck: Long
                get() = prefs.getLong("lastCheck", 0)
                set(value) = prefs.edit().putLong("lastCheck", value).apply()
            override var toldVersion: String?
                get() = prefs.getString("toldVersion", null)
                set(value) = prefs.edit().putString("toldVersion", value).apply()
        },
        refusal = refusal@{ apk ->
            // The installed app itself unreadable (never seen): nothing to compare with, left to Android.
            if (installed == null) return@refusal null
            val read = { flags: Int -> pm.getPackageArchiveInfo(apk.path, flags) }
            // Name and version are asked for apart from the signers: where a file's signers can't
            // be read, asking for them with the rest makes the whole file look unreadable.
            val info = runCatching { read(0) }.getOrNull()
            val (mine, theirs) = comparableSigners(ownSigners, fileSigners(read))
            apkRefusal(
                ApkIdentity(installed.packageName, PackageInfoCompat.getLongVersionCode(installed), mine),
                info?.let { ApkIdentity(it.packageName, PackageInfoCompat.getLongVersionCode(it), theirs) },
            )
        },
        open = { apk ->
            val uri = FileProvider.getUriForFile(context, context.packageName + AppUpdater.AUTHORITY_SUFFIX, apk)
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            runCatching { context.startActivity(intent) }.isSuccess
        },
    )
}

/**
 * The signers of the APK file [read] gives for some `PackageManager` flags, by each way Android
 * has had, the current one first; null where a way gives nothing. Some versions (9 at least, reportedly up to 11) don't fill
 * `signingInfo` for a file, only for an installed app: there the older way answers.
 * See [comparableSigners].
 */
@Suppress("DEPRECATION")
private fun fileSigners(read: (Int) -> PackageInfo?): List<Set<String>?> = listOf(
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) null
    else runCatching { read(PackageManager.GET_SIGNING_CERTIFICATES)?.signingInfo?.apkContentsSigners }.getOrNull().sha256(),
    runCatching { read(PackageManager.GET_SIGNATURES)?.signatures }.getOrNull().sha256(),
)

private fun Array<Signature>?.sha256(): Set<String>? =
    this?.map { c -> MessageDigest.getInstance("SHA-256").digest(c.toByteArray()).joinToString("") { "%02x".format(it) } }?.toSet()
