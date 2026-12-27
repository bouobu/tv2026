package io.tv2026.android.core.update

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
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

/** What the updater remembers between launches. */
interface UpdateMemory {
    /** When the published versions were last read (ms); 0: never. */
    var lastCheck: Long
    /** The version the user was last told about. */
    var toldVersion: String?
}

/**
 * The app's own updates (Réglages › Mises à jour): looks at the published versions, downloads
 * the APK for this device and hands it to Android's installer, which always asks the user.
 *
 * Nothing of Android here, so that its rules are tested off a device: [androidAppUpdater] gives
 * it the device's side.
 */
class AppUpdater(
    private val scope: CoroutineScope,
    /** Downloaded APKs, and nothing else: emptied of what is no longer of use. */
    private val dir: File,
    /** The installed version ("0.40.0"). */
    val currentVersion: String,
    /**
     * Signed with the publishing key. A test build (debug key) can't be replaced by a published
     * APK: Android refuses an update signed with another key, so it must be uninstalled first.
     */
    val official: Boolean,
    /** The device's CPU types, preferred first. */
    private val abis: List<String>,
    private val memory: UpdateMemory,
    private val source: UpdateSource = UpdateChecker(),
    /** Why a downloaded APK must not be installed over this app ([apkRefusal]); null when it may. */
    private val refusal: (File) -> String? = { null },
    /** Opens Android's installer on an APK; false when none answered. */
    private val open: (File) -> Boolean = { false },
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val _state = MutableStateFlow<UpdateState>(UpdateState.Idle)
    val state: StateFlow<UpdateState> = _state.asStateFlow()

    private var job: Job? = null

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
                found(source.find(currentVersion, abis))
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
    suspend fun checkIfDue(): String? {
        // Also while a version is on offer: a box that stays on the app for days learns of the next one.
        // And over a failure: it doesn't hide the next version for as long as the app stays open.
        fun quiet() = _state.value.let {
            it is UpdateState.Idle || it is UpdateState.UpToDate || it is UpdateState.Available || it is UpdateState.Failed
        }
        if (!quiet()) return null
        if (now() - memory.lastCheck in 0 until DAY_MS) return null
        val update = try {
            source.find(currentVersion, abis)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return null
        }
        // The user checked or downloaded meanwhile: their result stands.
        if (!quiet()) return null
        _state.value = found(update)
        if (update == null || memory.toldVersion == update.version) return null
        memory.toldVersion = update.version
        return update.version
    }

    private fun found(update: AppUpdate?): UpdateState {
        memory.lastCheck = now()
        return if (update == null) UpdateState.UpToDate else UpdateState.Available(update)
    }

    /** The download whose progress and result may be shown; null once cancelled. */
    @Volatile private var current: Any? = null

    /** What was on screen when the download in progress was asked for. */
    private var beforeDownload: UpdateState? = null

    /** Downloads the version on offer; after a failure ("Réessayer"), the one published now. */
    fun download() {
        val before = _state.value
        val (update, again) = when (before) {
            is UpdateState.Available -> before.update to false
            is UpdateState.Failed -> (before.update ?: return) to true
            else -> return
        }
        // Cancelled, a retry goes back to its failure: what it read before still has to be read again.
        beforeDownload = before
        val mine = Any()
        current = mine
        // Only this download writes the state: one cancelled may still finish a block.
        fun show(state: UpdateState) = _state.update { if (current === mine) state else it }
        _state.value = UpdateState.Downloading(update, 0, update.apk.size)
        val previous = job
        job = scope.launch {
            // A download just cancelled removes its files as it ends: not after this one made its own.
            previous?.join()
            var file: File? = null
            try {
                dir.listFiles()?.forEach { it.delete() }
                // A release published again since (the job run once more) has other files and
                // other checksums: what was read before the failure would fail for ever.
                val target = if (again) source.find(currentVersion, abis) else update
                if (target == null) {
                    show(UpdateState.Failed(GONE))
                    return@launch
                }
                val apk = File(dir, "$PREFIX${target.version}.apk").also { file = it }
                var shown = 0L
                source.download(target, apk) { done, total ->
                    // A state per 1 % or so, not per 64 KB block.
                    if (done - shown >= (total / 100).coerceAtLeast(256 * 1024) || done == total) {
                        shown = done
                        show(UpdateState.Downloading(target, done, total))
                    }
                }
                coroutineContext.ensureActive()
                val why = refusal(apk)
                if (why != null) {
                    // Not offered again as it is: the same file would come back.
                    apk.delete()
                    show(UpdateState.Failed(why))
                } else {
                    show(UpdateState.Ready(target, apk))
                }
            } catch (e: CancellationException) {
                file?.delete()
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
        _state.value = beforeDownload ?: UpdateState.Available(s.update)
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
        return open(s.file)
    }

    companion object {
        /** Under the cache folder; the only folder the file provider gives access to. */
        const val DIR = "updates"
        const val AUTHORITY_SUFFIX = ".updates"
        private const val PREFIX = "zapp-"
        private const val DAY_MS = 24L * 3600 * 1000
        private const val GONE = "Cette version n'est plus proposée pour le moment. Vérifiez à nouveau dans quelques minutes."
    }
}
