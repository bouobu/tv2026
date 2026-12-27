package io.tv2026.android.core.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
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
    val installed = identity { flags -> pm.getPackageInfo(context.packageName, flags) }
    val prefs = context.getSharedPreferences("app_update", Context.MODE_PRIVATE)
    return AppUpdater(
        scope = scope,
        dir = File(context.cacheDir, AppUpdater.DIR),
        currentVersion = runCatching { pm.getPackageInfo(context.packageName, 0).versionName }.getOrNull() ?: "0",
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
        // The installed app itself unreadable (never seen): nothing to compare with, left to Android.
        refusal = { apk -> installed?.let { apkRefusal(it, identity { flags -> pm.getPackageArchiveInfo(apk.path, flags) }) } },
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
 * The identity of the package [read] gives for some `PackageManager` flags; null when it can't be read.
 * The signers are asked for apart: on some Android versions a file's signers can't be read, and
 * asking for them with the rest would make the whole file look unreadable.
 */
private fun identity(read: (Int) -> PackageInfo?): ApkIdentity? {
    val info = runCatching { read(0) }.getOrNull() ?: return null
    val signers = runCatching { read(SIGNER_FLAG)?.let(::signersOf) }.getOrNull()
    return ApkIdentity(info.packageName, PackageInfoCompat.getLongVersionCode(info), signers?.takeIf { it.isNotEmpty() })
}

@Suppress("DEPRECATION")
private val SIGNER_FLAG =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

/** SHA-256 of the certificates the package is signed with now (not those of keys it replaced). */
@Suppress("DEPRECATION")
private fun signersOf(info: PackageInfo): Set<String>? {
    val certs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.signingInfo?.apkContentsSigners else info.signatures
    return certs?.map { c -> MessageDigest.getInstance("SHA-256").digest(c.toByteArray()).joinToString("") { "%02x".format(it) } }?.toSet()
}
