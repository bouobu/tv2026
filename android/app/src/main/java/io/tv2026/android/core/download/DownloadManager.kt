package io.tv2026.android.core.download

import io.tv2026.android.core.connection.ConnectionLock
import io.tv2026.android.core.connection.ConnectionLocks
import io.tv2026.android.core.connection.LockHolder
import io.tv2026.android.core.connection.LockToken
import io.tv2026.android.core.security.LogScrub
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File

/** What the queue is doing right now (for the Téléchargements screen and the notification). */
data class EngineStatus(
    val runningId: Long? = null,
    val bytesPerSecond: Long = 0,
    val waiting: Waiting = Waiting.NONE,
    /** Per-item retry countdown message ("Nouvel essai dans 45 s"). */
    val retryNotes: Map<Long, String> = emptyMap(),
)

enum class Waiting { NONE, NETWORK, PLAYBACK }

/** What to download (ids only: the credentialed URL is built when the transfer starts). */
data class DownloadRequest(
    val kind: DownloadKind,
    val streamId: Long,
    val name: String,
    val containerExtension: String,
    val image: String? = null,
    val seriesId: Long? = null,
    val seriesName: String? = null,
    val season: Int? = null,
    val episodeNum: Int? = null,
    val episodeTitle: String? = null,
)

/**
 * Sequential download queue — port of the desktop `DownloadManager`.
 *
 *  - ONE transfer at a time, holding the [ConnectionLock] as DOWNLOAD;
 *  - playback preempts: the transfer stops, the item goes back to QUEUED with
 *    its `.part` kept, and resumes (Range) once the player lets go;
 *  - automatic retries with [RetryPolicy] (progress resets the budget);
 *  - optional "Wi-Fi only": the queue waits while [networkAllowed] is false.
 */
class DownloadManager(
    private val dao: DownloadDao,
    /** One lock per provider: a transfer takes its provider's. */
    private val locks: ConnectionLocks,
    private val downloader: BlockDownloader,
    /** Builds the provider URL for an item (throws when no credentials). */
    private val urlFor: (DownloadEntity) -> String,
    /** Root folder; files go to `Films/` and `Séries/<série>/`. */
    private val root: () -> File,
    private val networkAllowed: StateFlow<Boolean>,
    private val scope: CoroutineScope,
    private val freeSpace: (File) -> Long = { it.usableSpace },
    private val clock: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    private val _status = MutableStateFlow(EngineStatus())
    val status: StateFlow<EngineStatus> = _status.asStateFlow()

    private val kick = Channel<Unit>(Channel.CONFLATED)
    private val retries = HashMap<Long, RetryPolicy.State>()
    private val mutex = Mutex()
    @Volatile private var current: Running? = null
    private var loop: Job? = null
    /** Provider of the transfer being started or running (its lock taken or being taken). */
    @Volatile private var activeProvider: Int? = null
    /** A stop asked for before the transfer was running ([current] not set yet): applied when it starts. */
    @Volatile private var earlyStop: StopReason? = null
    private val stopLock = Any()

    private class Running(val id: Long, val job: Job) {
        /** Why the transfer was stopped from outside (null → it failed on its own). */
        @Volatile var stopReason: StopReason? = null
    }

    private enum class StopReason { PREEMPTED, PAUSED, DELETED, NETWORK, SHUTDOWN }

    /** Starts the worker. Items left DOWNLOADING by a killed process are re-queued. */
    fun start() {
        if (loop != null) return
        locks.onPreemptRequested { provider, holder -> if (holder == LockHolder.DOWNLOAD) stopCurrent(StopReason.PREEMPTED, provider) }
        scope.launch { networkAllowed.collect { ok -> if (!ok) stopCurrent(StopReason.NETWORK) else kick() } }
        loop = scope.launch {
            dao.resetInterrupted()
            while (true) runOnce()
        }
    }

    fun kick() { kick.trySend(Unit) }

    // ---------------------------------------------------------------- commands

    /** Adds to the queue. Returns the item id; re-queues an existing failed/paused one. */
    suspend fun enqueue(req: DownloadRequest): Long = mutex.withLock {
        dao.find(req.kind, req.streamId)?.let { existing ->
            if (existing.status == DownloadStatus.FAILED || existing.status == DownloadStatus.PAUSED) {
                dao.updateStatus(existing.id, DownloadStatus.QUEUED, null, clock())
                kick()
            }
            return existing.id
        }
        val dest = uniqueDest(
            when (req.kind) {
                DownloadKind.MOVIE -> FileNames.moviePath(root(), req.name, req.containerExtension)
                DownloadKind.EPISODE -> FileNames.episodePath(
                    root(), req.seriesName ?: req.name, req.season, req.episodeNum,
                    req.episodeTitle ?: req.name, req.containerExtension,
                )
            },
        )
        val now = clock()
        val id = dao.insert(
            DownloadEntity(
                kind = req.kind, streamId = req.streamId, name = req.name, fileName = dest.name,
                destPath = dest.path, containerExtension = FileNames.ext(req.containerExtension),
                status = DownloadStatus.QUEUED, totalBytes = null, receivedBytes = 0,
                queuePosition = dao.maxPosition() + 1, image = req.image, seriesId = req.seriesId,
                seriesName = req.seriesName, season = req.season, episodeNum = req.episodeNum,
                error = null, createdAt = now, updatedAt = now,
            ),
        )
        kick()
        id
    }

    suspend fun pause(id: Long) {
        if (current?.id == id) stopCurrent(StopReason.PAUSED)
        val row = dao.get(id) ?: return
        if (row.status != DownloadStatus.COMPLETED) dao.updateStatus(id, DownloadStatus.PAUSED, null, clock())
        retries.remove(id)
    }

    suspend fun resume(id: Long) {
        val row = dao.get(id) ?: return
        if (row.status == DownloadStatus.PAUSED || row.status == DownloadStatus.FAILED) {
            retries.remove(id)
            dao.updateStatus(id, DownloadStatus.QUEUED, null, clock())
            kick()
        }
    }

    /** Removes the item and its file(s) — the partial file, and the movie itself if completed. */
    suspend fun delete(id: Long) {
        val running = current?.takeIf { it.id == id }
        if (running != null) {
            running.stopReason = StopReason.DELETED
            running.job.cancel()
            running.job.join()
        }
        val row = dao.get(id) ?: return
        dao.delete(id)
        retries.remove(id)
        withContext(kotlinx.coroutines.Dispatchers.IO) {
            val dest = File(row.destPath)
            FileNames.partFile(dest).delete()
            dest.delete()
            dest.parentFile?.takeIf { it.parentFile != root() && it.list()?.isEmpty() == true }?.delete()
        }
    }

    /**
     * A provider was removed: its unfinished downloads can't go on (no credentials any more,
     * they would retry for minutes) and are removed with their partial files. Finished ones
     * stay: they play from the disk.
     */
    suspend fun dropProvider(provider: Int) {
        dao.observeAll().first()
            .filter { io.tv2026.android.core.data.ProviderIds.provider(it.streamId) == provider && it.status != DownloadStatus.COMPLETED }
            .forEach { delete(it.id) }
    }

    suspend fun moveUp(id: Long) = reorder(id, -1)
    suspend fun moveDown(id: Long) = reorder(id, +1)

    private suspend fun reorder(id: Long, dir: Int) = mutex.withLock {
        val all = dao.observeAll().first().filter { it.status != DownloadStatus.COMPLETED }
        val i = all.indexOfFirst { it.id == id }
        val j = i + dir
        if (i < 0 || j !in all.indices) return
        dao.updatePosition(all[i].id, all[j].queuePosition)
        dao.updatePosition(all[j].id, all[i].queuePosition)
    }

    /** The finished local file for a title, if it is still on disk. */
    suspend fun localFile(kind: DownloadKind, streamId: Long): File? {
        val row = dao.find(kind, streamId)?.takeIf { it.status == DownloadStatus.COMPLETED } ?: return null
        return File(row.destPath).takeIf { it.isFile }
    }

    // ------------------------------------------------------------------ worker

    private suspend fun runOnce() {
        if (held.value) held.first { !it }
        // 1. Something to do?
        val next = pickNext()
        if (next == null) {
            val wait = nextRetryDelay()
            if (wait == null) kick.receive() else withTimeoutOrNull(wait) { kick.receive() }
            return
        }
        // 2. Network allowed?
        if (!networkAllowed.value) {
            _status.update { it.copy(waiting = Waiting.NETWORK) }
            networkAllowed.first { it }
            _status.update { it.copy(waiting = Waiting.NONE) }
            return
        }
        // 3. The provider's single connection (waits while something plays from it).
        val provider = io.tv2026.android.core.data.ProviderIds.provider(next.streamId)
        val lock: ConnectionLock = locks.of(provider)
        if (lock.current() == LockHolder.PLAYBACK) _status.update { it.copy(waiting = Waiting.PLAYBACK) }
        earlyStop = null
        activeProvider = provider
        try {
            // While waiting, a new item (maybe from a free provider) or a change of the queue
            // picks again instead of staying stuck behind this provider's playback.
            val token = acquireOrKick(lock) ?: return
            _status.update { it.copy(waiting = Waiting.NONE) }
            try {
                // Re-read: it may have been paused/deleted while we waited.
                val row = dao.get(next.id)?.takeIf { it.status == DownloadStatus.QUEUED || it.status == DownloadStatus.RETRYING }
                    ?: return
                transfer(row, token)
            } finally {
                lock.release(token)
            }
        } finally {
            activeProvider = null
            earlyStop = null
            _status.update { it.copy(waiting = Waiting.NONE) }
        }
    }

    /** The lock, or null when [kick] comes first (the queue changed: pick again). */
    private suspend fun acquireOrKick(lock: ConnectionLock): LockToken? = coroutineScope {
        val acquiring = async { lock.acquire(LockHolder.DOWNLOAD) }
        val got = select<Boolean> {
            acquiring.onAwait { true }
            kick.onReceive { false }
        }
        if (got) return@coroutineScope acquiring.await()
        acquiring.cancel()
        acquiring.join()
        // Handed over at the same moment as the kick: give it back.
        if (!acquiring.isCancelled) lock.release(acquiring.await())
        null
    }

    private suspend fun pickNext(): DownloadEntity? {
        val now = clock()
        val ready = dao.runnable().filter { row ->
            row.status == DownloadStatus.QUEUED || (retries[row.id]?.retryAt ?: 0) <= now
        }
        // Several providers: skip past the ones playing right now (their turn comes after).
        return ready.firstOrNull { locks.forMedia(it.streamId).current() != LockHolder.PLAYBACK } ?: ready.firstOrNull()
    }

    private suspend fun nextRetryDelay(): Long? {
        val now = clock()
        return dao.runnable().filter { it.status == DownloadStatus.RETRYING }
            .mapNotNull { retries[it.id]?.retryAt }
            .minOrNull()?.let { maxOf(it - now, 1) }
    }

    private suspend fun transfer(row: DownloadEntity, @Suppress("UNUSED_PARAMETER") token: LockToken) {
        val dest = File(row.destPath)
        val part = FileNames.partFile(dest)
        dao.updateStatus(row.id, DownloadStatus.DOWNLOADING, null, clock())
        _status.update { it.copy(runningId = row.id, bytesPerSecond = 0, retryNotes = it.retryNotes - row.id) }
        val meter = SpeedMeter(clock)
        var lastSave = 0L
        var total = row.totalBytes

        var failure: Throwable? = null
        val job = scope.launch {
          try {
            val url = urlFor(row)
            val size = downloader.download(
                url = url, part = part, knownTotal = row.totalBytes,
                onTotal = { t ->
                    total = t
                    val have = if (part.exists()) part.length() else 0L
                    val dir = dest.parentFile ?: root()
                    dir.mkdirs()
                    val free = freeSpace(dir)
                    val need = t - have + SPACE_MARGIN
                    if (free in 0 until need) throw InsufficientSpaceException(t - have, free)
                },
                onProgress = { received, t ->
                    val now = clock()
                    _status.update { it.copy(bytesPerSecond = meter.add(received, now)) }
                    if (now - lastSave >= SAVE_EVERY_MS) {
                        lastSave = now
                        dao.updateProgress(row.id, received, t, now)
                    }
                },
            )
            finish(row, part, dest, size)
          } catch (e: CancellationException) {
            throw e
          } catch (e: Throwable) {
            failure = e // handled below; never let it reach the scope's handler (app crash)
          }
        }
        val running = Running(row.id, job)
        // Preempted (or stopped) between taking the lock and now: the signal isn't lost. Together
        // with the stop's own check-then-set: one can't slip between the other's two steps.
        synchronized(stopLock) {
            current = running
            earlyStop?.let { running.stopReason = it; job.cancel() }
        }
        try {
            job.join()
        } finally {
            current = null
            _status.update { it.copy(runningId = null, bytesPerSecond = 0) }
        }
        // Outcome.
        val received = if (part.exists()) part.length() else dao.get(row.id)?.receivedBytes ?: 0L
        withContext(NonCancellable) {
            when (running.stopReason) {
                StopReason.PREEMPTED, StopReason.NETWORK, StopReason.SHUTDOWN -> {
                    dao.updateProgress(row.id, received, total, clock())
                    dao.updateStatus(row.id, DownloadStatus.QUEUED, null, clock())
                }
                StopReason.PAUSED -> {
                    dao.updateProgress(row.id, received, total, clock())
                    dao.updateStatus(row.id, DownloadStatus.PAUSED, null, clock())
                }
                StopReason.DELETED -> Unit
                null -> {
                    val error = failure
                        ?: if (job.isCancelled) IllegalStateException("Transfert interrompu.") else null
                    if (error != null) onFailure(row, error, received, total)
                }
            }
        }
    }

    private suspend fun onFailure(row: DownloadEntity, e: Throwable, received: Long, total: Long?) {
        dao.updateProgress(row.id, received, total, clock())
        val message = describe(e)
        log("download ${row.id} failed: ${LogScrub.scrub(message)}")
        if (RetryPolicy.classify(e) == RetryPolicy.FailureClass.FATAL) {
            retries.remove(row.id)
            dao.updateStatus(row.id, DownloadStatus.FAILED, message, clock())
            return
        }
        val d = RetryPolicy.next(retries[row.id], received, clock())
        if (!d.retry) {
            retries.remove(row.id)
            dao.updateStatus(row.id, DownloadStatus.FAILED, "$message (abandon après ${RetryPolicy.MAX_NO_PROGRESS_ATTEMPTS} essais sans progrès)", clock())
            return
        }
        retries[row.id] = d.state
        dao.updateStatus(row.id, DownloadStatus.RETRYING, message, clock())
        _status.update { it.copy(retryNotes = it.retryNotes + (row.id to "Nouvel essai dans ${RetryPolicy.formatDelay(d.delayMs)}")) }
    }

    private suspend fun finish(row: DownloadEntity, part: File, dest: File, size: Long) {
        withContext(kotlinx.coroutines.Dispatchers.IO) {
            if (dest.exists()) dest.delete()
            if (!part.renameTo(dest)) throw LocalWriteException("Impossible de finaliser ${dest.name}.")
        }
        retries.remove(row.id)
        val now = clock()
        dao.updateProgress(row.id, size, size, now)
        dao.updateStatus(row.id, DownloadStatus.COMPLETED, null, now)
        log("download ${row.id} completed (${formatBytes(size)})")
    }

    /** Stops the transfer; with [provider], only if it is that provider's (a late signal from another is ignored). */
    private fun stopCurrent(reason: StopReason, provider: Int? = null) {
        if (provider != null && activeProvider != provider) return
        synchronized(stopLock) {
            val c = current
            if (c != null) { c.stopReason = reason; c.job.cancel() }
            else if (activeProvider != null) earlyStop = reason
        }
    }

    private val held = MutableStateFlow(false)

    /**
     * The system ended our background time (Android 15 dataSync limit): stop the
     * transfer (it goes back to the queue) and wait until the app is opened again.
     */
    fun holdUntilForeground() {
        held.value = true
        stopCurrent(StopReason.SHUTDOWN)
    }

    /** The app is in the foreground again. */
    fun releaseHold() {
        if (held.value) { held.value = false; kick() }
    }

    /** Picks `name (2).ext`… when another item or a file already uses the path. */
    private suspend fun uniqueDest(base: File): File {
        var f = base
        var n = 2
        while (f.exists() || FileNames.partFile(f).exists() || dao.countWithPath(f.path) > 0) {
            f = FileNames.withSuffix(base, n++)
        }
        return f
    }

    private fun describe(e: Throwable): String = when (e) {
        is InsufficientSpaceException, is IntegrityException, is LocalWriteException, is HttpStatusException ->
            e.message ?: e.javaClass.simpleName
        is java.net.UnknownHostException -> "Fournisseur injoignable (réseau ?)."
        is java.net.SocketTimeoutException -> "Le fournisseur ne répond plus."
        is java.io.IOException -> "Connexion interrompue."
        is io.tv2026.android.core.net.XtreamException -> e.message ?: "Erreur fournisseur."
        else -> e.message ?: e.javaClass.simpleName
    }

    companion object {
        const val SAVE_EVERY_MS = 1_000L
        /** Never fill the storage to the last byte. */
        const val SPACE_MARGIN = 200L * 1024 * 1024
    }
}

/** Sliding-window speed (bytes/s over the last ~3 s). */
internal class SpeedMeter(private val clock: () -> Long) {
    private val samples = ArrayDeque<Pair<Long, Long>>()
    fun add(bytes: Long, now: Long = clock()): Long {
        samples.addLast(now to bytes)
        while (samples.size > 2 && now - samples.first().first > 3_000) samples.removeFirst()
        val (t0, b0) = samples.first()
        val dt = now - t0
        return if (dt <= 0) 0 else (bytes - b0) * 1000 / dt
    }
}
