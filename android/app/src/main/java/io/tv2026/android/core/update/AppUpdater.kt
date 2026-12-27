package io.tv2026.android.core.update

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.content.FileProvider
import io.tv2026.android.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File

sealed interface UpdateState {
    /** Nothing asked yet. */
    data object Idle : UpdateState
    data object Checking : UpdateState
    data object UpToDate : UpdateState
    data class Available(val update: AppUpdate) : UpdateState
    data class Downloading(val update: AppUpdate, val done: Long, val total: Long) : UpdateState
    /** Downloaded and checked: [file] is ready for Android's installer. */
    data class Ready(val update: AppUpdate, val file: File) : UpdateState
    /** [update]: the version that was being fetched, to offer it again. */
    data class Failed(val message: String, val update: AppUpdate? = null) : UpdateState
}

/**
 * The app's own updates (Réglages › Mises à jour): looks at the published versions, downloads
 * the APK for this device and hands it to Android's installer, which always asks the user.
 */
class AppUpdater(
    private val context: Context,
    private val scope: CoroutineScope,
    private val checker: UpdateChecker = UpdateChecker(),
) {
    private val prefs = context.getSharedPreferences("app_update", Context.MODE_PRIVATE)

    /** The installed version ("0.40.0"). */
    val currentVersion: String =
        runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }.getOrNull() ?: "0"

    /**
     * Signed with the publishing key. A test build (debug key) can't be replaced by a published
     * APK: Android refuses an update signed with another key, so it must be uninstalled first.
     */
    val official: Boolean = BuildConfig.OFFICIAL

    private val _state = MutableStateFlow<UpdateState>(UpdateState.Idle)
    val state: StateFlow<UpdateState> = _state.asStateFlow()

    private var job: Job? = null
    private val dir = File(context.cacheDir, DIR)

    init {
        // APKs of versions installed since, and unfinished downloads. A later version's APK is
        // kept, not to be offered again (that takes a new download) but because Android's
        // installer may be reading it while this process starts again.
        scope.launch { runCatching { dir.listFiles()?.forEach { if (!isPending(it)) it.delete() } } }
    }

    private fun isPending(file: File): Boolean =
        file.name.endsWith(".apk") && isNewerVersion(file.name.removePrefix(PREFIX).removeSuffix(".apk"), currentVersion)

    private fun busy() = _state.value.let { it is UpdateState.Checking || it is UpdateState.Downloading }

    /** Asked by the user: says so when there is nothing new or GitHub can't be reached. */
    fun check() {
        if (busy()) return
        _state.value = UpdateState.Checking
        job = scope.launch {
            _state.value = try {
                found(checker.find(currentVersion, Build.SUPPORTED_ABIS.toList()))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                UpdateState.Failed((e as? UpdateException)?.message ?: "Vérification impossible.")
            }
        }
    }

    /**
     * Once a day at most, on its own and silent when nothing is new or the network is away.
     * Returns the version to tell the user about: a new one, the first time it is seen.
     */
    suspend fun checkIfDue(now: Long = System.currentTimeMillis()): String? {
        // Also while a version is on offer: a box that stays on the app for days learns of the next one.
        fun quiet() = _state.value.let { it is UpdateState.Idle || it is UpdateState.UpToDate || it is UpdateState.Available }
        if (!quiet()) return null
        if (now - prefs.getLong(K_LAST, 0) in 0 until DAY_MS) return null
        val update = try {
            checker.find(currentVersion, Build.SUPPORTED_ABIS.toList())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return null
        }
        // The user checked or downloaded meanwhile: their result stands.
        if (!quiet()) return null
        _state.value = found(update)
        if (update == null || prefs.getString(K_TOLD, null) == update.version) return null
        prefs.edit().putString(K_TOLD, update.version).apply()
        return update.version
    }

    private fun found(update: AppUpdate?): UpdateState {
        prefs.edit().putLong(K_LAST, System.currentTimeMillis()).apply()
        return if (update == null) UpdateState.UpToDate else UpdateState.Available(update)
    }

    /** The download whose progress and result may be shown; null once cancelled. */
    @Volatile private var current: Any? = null

    fun download() {
        val update = when (val s = _state.value) {
            is UpdateState.Available -> s.update
            is UpdateState.Failed -> s.update ?: return
            else -> return
        }
        val mine = Any()
        current = mine
        // Only this download writes the state: one cancelled may still finish a block.
        fun show(state: UpdateState) = _state.update { if (current === mine) state else it }
        _state.value = UpdateState.Downloading(update, 0, update.apk.size)
        val previous = job
        job = scope.launch {
            // A download just cancelled removes its files as it ends: not after this one made its own.
            previous?.join()
            val file = File(dir, "$PREFIX${update.version}.apk")
            var shown = 0L
            try {
                dir.listFiles()?.forEach { it.delete() }
                checker.download(update, file) { done, total ->
                    // A state per 1 % or so, not per 64 KB block.
                    if (done - shown >= (total / 100).coerceAtLeast(256 * 1024) || done == total) {
                        shown = done
                        show(UpdateState.Downloading(update, done, total))
                    }
                }
                show(UpdateState.Ready(update, file))
            } catch (e: CancellationException) {
                file.delete()
                throw e
            } catch (e: Exception) {
                show(UpdateState.Failed((e as? UpdateException)?.message ?: "Téléchargement impossible.", update))
            }
        }
    }

    fun cancel() {
        val s = _state.value as? UpdateState.Downloading ?: return
        current = null
        job?.cancel()
        _state.value = UpdateState.Available(s.update)
    }

    /**
     * Opens Android's installer on the downloaded APK. It asks the user to confirm, and the
     * first time to allow this app to install apps. False when no installer answered.
     */
    fun install(): Boolean {
        val s = _state.value as? UpdateState.Ready ?: return false
        if (!s.file.isFile) {
            _state.value = UpdateState.Available(s.update)
            return false
        }
        val uri = FileProvider.getUriForFile(context, context.packageName + AUTHORITY_SUFFIX, s.file)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching { context.startActivity(intent) }.isSuccess
    }

    companion object {
        /** Under the cache folder; the only folder the file provider gives access to. */
        const val DIR = "updates"
        const val AUTHORITY_SUFFIX = ".updates"
        private const val PREFIX = "zapp-"
        private const val DAY_MS = 24L * 3600 * 1000
        private const val K_LAST = "lastCheck"
        private const val K_TOLD = "toldVersion"
    }
}
