package io.tv2026.android.core.update

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext

/** A message already fit for the user (French). */
class UpdateException(message: String) : Exception(message)

/** "1.4.0", "v1.4.0", "1.4.0-beta.2" → [1, 4, 0]; null when it isn't a version. */
fun parseVersion(raw: String): List<Int>? {
    val core = raw.trim().removePrefix("v").substringBefore('-').substringBefore('+')
    val parts = core.split('.')
    if (parts.size > 4) return null
    return parts.map { p -> p.takeIf { it.isNotEmpty() && it.length <= 6 && it.all(Char::isDigit) }?.toInt() ?: return null }
}

/** [candidate] is a later version than [current]; false when either can't be read. */
fun isNewerVersion(candidate: String, current: String): Boolean {
    val a = parseVersion(candidate) ?: return false
    val b = parseVersion(current) ?: return false
    for (i in 0 until maxOf(a.size, b.size)) {
        val x = a.getOrElse(i) { 0 }
        val y = b.getOrElse(i) { 0 }
        if (x != y) return x > y
    }
    return false
}

/** One file of a release. */
data class ReleaseAsset(val name: String, val url: String, val size: Long)

/** The CPU type an APK of a release is for ("universal" for the one with them all); null: not one of ours. */
fun apkAbi(name: String): String? = APK_NAME.matchEntire(name)?.groupValues?.get(1)

private val APK_NAME = Regex("""(?i).*android.*-(arm64-v8a|armeabi-v7a|x86_64|x86|universal)\.apk""")

/**
 * The APK to install on a device whose CPU types are [abis], preferred first
 * (`Build.SUPPORTED_ABIS`): the one for its first type, else the universal one.
 * A TV box running a 32-bit Android on a 64-bit chip lists only 32-bit types, so it gets the 32-bit APK.
 * The types after the first may only be run through translation (an x86 Chromebook lists ARM
 * ones too): the universal APK, which has the device's own code, comes before them.
 */
fun pickApk(abis: List<String>, assets: List<ReleaseAsset>): ReleaseAsset? {
    val byAbi = assets.mapNotNull { a -> apkAbi(a.name)?.let { it.lowercase() to a } }.toMap()
    return abis.firstOrNull()?.let { byAbi[it.lowercase()] }
        ?: byAbi["universal"]
        ?: abis.firstNotNullOfOrNull { byAbi[it.lowercase()] }
}

/**
 * What Android's installer looks at in an APK. [signers]: SHA-256 of the signing certificates;
 * null when this device can't read the signers of an APK file at all, empty when it can but
 * found none in this one.
 */
data class ApkIdentity(val packageName: String, val versionCode: Long, val signers: Set<String>?)

/**
 * The signers to compare, of the installed app's own APK file and of a downloaded one, each read
 * in every way the device has (same order in [own] and [downloaded]; null or empty: that way gave
 * nothing). Some Android versions (9 at least, reportedly up to 11, most TV boxes among them) don't give a file's signers the way later
 * versions do, so no single way works everywhere: the first that reads the app's own file is the
 * one this device can read files with, and both are taken from it, so that like is compared with
 * like. (null, null) when none reads even the app's own file.
 */
fun comparableSigners(own: List<Set<String>?>, downloaded: List<Set<String>?>): Pair<Set<String>?, Set<String>?> {
    val way = own.indexOfFirst { !it.isNullOrEmpty() }
    return if (way < 0) null to null else own[way] to downloaded.getOrNull(way).orEmpty()
}

/**
 * Why a [downloaded] APK must not be handed to the installer over the [installed] app; null when it may.
 *
 * The published SHA-256 comes from the same release as the APK: it proves the download is whole,
 * not that the file is this app. An APK of another package would be offered by Android as a new
 * app beside this one, so the package name is required here. Another signing key or an older
 * version Android refuses by itself, without saying why: here the reason is said, before the installer.
 * Only on a device that can't read the signers of any APK file, its own included, is the key left
 * to Android alone, which refuses another one in any case.
 */
fun apkRefusal(installed: ApkIdentity, downloaded: ApkIdentity?): String? = when {
    downloaded == null -> "Le fichier téléchargé n'est pas une application Android lisible. Il a été supprimé."
    downloaded.packageName != installed.packageName ->
        "Le fichier téléchargé n'est pas Zapp mais une autre application (${downloaded.packageName}). Il a été supprimé."
    downloaded.versionCode <= installed.versionCode ->
        "Le fichier téléchargé n'est pas plus récent que la version installée. Il a été supprimé."
    installed.signers.isNullOrEmpty() || downloaded.signers == null -> null
    downloaded.signers.isEmpty() ->
        "Le fichier téléchargé n'a pas de signature lisible : Android refuserait de l'installer. " +
            "Il a été supprimé. Signalez-le sur github.com/${UpdateChecker.REPO}."
    installed.signers != downloaded.signers ->
        "Le fichier téléchargé n'est pas signé avec la même clé que cette app : Android refuserait de l'installer. " +
            "Il a été supprimé. Signalez-le sur github.com/${UpdateChecker.REPO}."
    else -> null
}

/** `sha256sum` output: file name → hash (lower case). Lines that aren't one are left out. */
fun parseSha256Sums(text: String): Map<String, String> =
    text.lineSequence().mapNotNull { line ->
        val m = SUM_LINE.matchEntire(line.trim()) ?: return@mapNotNull null
        m.groupValues[2].substringAfterLast('/') to m.groupValues[1].lowercase()
    }.toMap()

private val SUM_LINE = Regex("""([0-9a-fA-F]{64})\s+\*?(.+)""")

/** A published version later than the installed one, with the APK for this device. */
data class AppUpdate(
    val version: String,
    val apk: ReleaseAsset,
    val sha256: String,
    /** The release's page, for a person to read or download from. */
    val page: String,
)

/** The published versions, as [AppUpdater] needs them ([UpdateChecker]; tests: a fake). */
interface UpdateSource {
    suspend fun find(current: String, abis: List<String>): AppUpdate?
    suspend fun download(update: AppUpdate, dest: File, onProgress: (Long, Long) -> Unit)
}

/**
 * Looks for a later version of the app in the project's GitHub Releases and downloads its APK.
 *
 * Privacy: plain anonymous requests to GitHub's public API and download servers; nothing about
 * the user, the providers or the catalogue is sent.
 *
 * Integrity: the APK must match the SHA-256 published beside it, and Android itself only
 * installs it over this app when it is signed with the same key.
 */
class UpdateChecker(
    private val releasesUrl: String = "https://api.github.com/repos/$REPO/releases?per_page=$PAGE",
    private val http: OkHttpClient = defaultHttp,
    /** Addresses a release may point to (tests: a local server). */
    private val trusted: (HttpUrl) -> Boolean = { it.isHttps && it.host == "github.com" },
) : UpdateSource {
    /**
     * The latest published version later than [current] that has an APK for [abis] and its
     * checksum; null when the app is up to date. A release still being published (its APKs come
     * a few minutes after it) or one without APKs is passed over for the one before.
     */
    override suspend fun find(current: String, abis: List<String>): AppUpdate? = withContext(Dispatchers.IO) {
        val list = get(releasesUrl.toHttpUrl()) ?: throw UpdateException("GitHub a répondu HTTP 404.")
        val releases = runCatching { Json.parseToJsonElement(list).jsonArray }
            .getOrElse { throw UpdateException("Réponse de GitHub illisible.") }
        val candidates = releases.mapNotNull { it as? JsonObject }
            .filter { it["draft"]?.jsonPrimitive?.booleanOrNull != true && it["prerelease"]?.jsonPrimitive?.booleanOrNull != true }
            // The version shown and put in the file name is rebuilt from the numbers, not the tag's text.
            .mapNotNull { r -> r["tag_name"]?.jsonPrimitive?.contentOrNull?.let(::parseVersion)?.let { Triple(it.joinToString("."), it, r) } }
            .filter { isNewerVersion(it.first, current) }
            .sortedWith { a, b -> if (isNewerVersion(a.first, b.first)) -1 else if (isNewerVersion(b.first, a.first)) 1 else 0 }
        for ((version, _, release) in candidates) {
            val assets = release["assets"]?.jsonArray.orEmpty().mapNotNull { a ->
                val o = a as? JsonObject ?: return@mapNotNull null
                val name = o["name"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                val url = o["browser_download_url"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                ReleaseAsset(name, url, o["size"]?.jsonPrimitive?.longOrNull ?: 0)
            }
            val apk = pickApk(abis, assets) ?: continue
            val sums = assets.firstOrNull { it.name == SUMS_FILE } ?: continue
            val apkUrl = apk.url.toHttpUrlOrNull()?.takeIf(trusted) ?: continue
            val sumsUrl = sums.url.toHttpUrlOrNull()?.takeIf(trusted) ?: continue
            // No checksums (yet, or being replaced): passed over like a release without APKs.
            val sha = get(sumsUrl)?.let(::parseSha256Sums)?.get(apk.name) ?: continue
            val page = release["html_url"]?.jsonPrimitive?.contentOrNull ?: "https://github.com/$REPO/releases"
            return@withContext AppUpdate(version, apk.copy(url = apkUrl.toString()), sha, page)
        }
        null
    }

    /**
     * Downloads [update]'s APK to [dest] and checks it against the published SHA-256.
     * [onProgress]: bytes received, total (0 when unknown). A file that doesn't match is deleted.
     */
    suspend fun download(update: AppUpdate, dest: File) = download(update, dest) { _, _ -> }

    override suspend fun download(update: AppUpdate, dest: File, onProgress: (Long, Long) -> Unit): Unit = withContext(Dispatchers.IO) {
        val url = update.apk.url.toHttpUrlOrNull()?.takeIf(trusted) ?: throw UpdateException("Adresse de téléchargement refusée.")
        dest.parentFile?.mkdirs()
        val part = File(dest.parentFile, dest.name + ".part")
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            try {
                http.newCall(Request.Builder().url(url).build()).execute().use { res ->
                    if (!res.isSuccessful) throw UpdateException("GitHub a répondu HTTP ${res.code}.")
                    val body = res.body ?: throw UpdateException("Téléchargement vide.")
                    val total = body.contentLength().takeIf { it > 0 } ?: update.apk.size
                    if (total > MAX_APK_BYTES) throw UpdateException("Fichier de mise à jour trop gros.")
                    // A TV stick's storage is small and often full: said as such, not as a network failure.
                    val free = dest.parentFile?.usableSpace ?: 0
                    if (free in 1 until total) throw UpdateException(NO_SPACE)
                    var done = 0L
                    val out = try { part.outputStream() } catch (e: IOException) { throw UpdateException(NO_SPACE) }
                    out.use {
                        val buf = ByteArray(64 * 1024)
                        val input = body.byteStream()
                        while (true) {
                            coroutineContext.ensureActive()
                            val n = input.read(buf)
                            if (n < 0) break
                            done += n
                            if (done > MAX_APK_BYTES) throw UpdateException("Fichier de mise à jour trop gros.")
                            try { out.write(buf, 0, n) } catch (e: IOException) { throw UpdateException(NO_SPACE) }
                            digest.update(buf, 0, n)
                            onProgress(done, total)
                        }
                    }
                }
            } catch (e: IOException) {
                throw UpdateException("Téléchargement interrompu. Vérifiez la connexion.")
            }
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (!actual.equals(update.sha256, ignoreCase = true)) {
                throw UpdateException("Le fichier téléchargé ne correspond pas à l'empreinte publiée. Il a été supprimé.")
            }
            dest.delete()
            if (!part.renameTo(dest)) throw UpdateException("Impossible d'enregistrer la mise à jour.")
        } finally {
            part.delete()
        }
    }

    /** The text at [url]; null when it isn't there (404). */
    private fun get(url: HttpUrl): String? {
        val req = Request.Builder().url(url).header("Accept", "application/vnd.github+json").build()
        try {
            http.newCall(req).execute().use { res ->
                return when {
                    res.code == 404 -> null
                    res.code == 403 || res.code == 429 -> throw UpdateException("GitHub limite les demandes pour le moment. Réessayez dans une heure.")
                    !res.isSuccessful -> throw UpdateException("GitHub a répondu HTTP ${res.code}.")
                    else -> res.body?.string().orEmpty()
                }
            }
        } catch (e: IOException) {
            throw UpdateException("GitHub injoignable. Vérifiez la connexion.")
        }
    }

    companion object {
        /** Where the app's versions are published. */
        const val REPO = "charles331/tv2026"
        /** Checksums of a release's APKs (`sha256sum` format). */
        const val SUMS_FILE = "SHA256SUMS.txt"
        private const val PAGE = 10
        private const val NO_SPACE = "Impossible d'enregistrer la mise à jour : il n'y a plus assez de place sur l'appareil."
        /** Far above the universal APK (every CPU type's libVLC): a bigger file isn't one of ours. */
        private const val MAX_APK_BYTES = 600L * 1024 * 1024
        private val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            // Never downgraded to http by a redirect.
            .followSslRedirects(false)
            .build()
    }
}
