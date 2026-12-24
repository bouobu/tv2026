package io.tv2026.android.core.player

import io.tv2026.android.core.connection.ConnectionLock
import io.tv2026.android.core.connection.ConnectionLocks
import io.tv2026.android.core.connection.LockHolder
import io.tv2026.android.core.connection.LockToken
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

enum class PlayKind { MOVIE, EPISODE, LIVE, REPLAY }

/** What to play. Carries ids only: the credentialed URL is built at open time, never passed around. */
data class PlayRequest(
    val kind: PlayKind,
    val id: Long,
    val ext: String,
    val title: String,
    val subtitle: String? = null,
    /** Series id of an episode (for "Continuer à regarder"). */
    val parentId: Long? = null,
    /** Poster / cover for "Continuer à regarder". */
    val image: String? = null,
    /** REPLAY: the programme's start (epoch s), its provider-local start text, its length. */
    val replayStart: Long? = null,
    val startText: String? = null,
    val durationMin: Int? = null,
) {
    val isLive: Boolean get() = kind == PlayKind.LIVE
}

/** Resume points storage (Room in the app, in-memory in tests). */
interface ProgressStore {
    suspend fun get(req: PlayRequest): Long?
    suspend fun save(req: PlayRequest, positionMs: Long, durationMs: Long)
    suspend fun clear(req: PlayRequest)
}

enum class Phase { IDLE, WAITING_CONNECTION, STARTING, ACTIVE, RECONNECTING, ENDED, FAILED }

data class PlaybackUi(
    val request: PlayRequest? = null,
    val phase: Phase = Phase.IDLE,
    val engine: EngineSnapshot = EngineSnapshot(),
    /** > 0 when playback resumed from a saved position (UI offers "restart"). */
    val resumedFromMs: Long = 0,
    val reconnectAttempt: Int = 0,
    val message: String? = null,
)

/**
 * Drives one [PlayerEngine] with the app's rules (port of the desktop
 * PlayerController + vodReconnect + progressTracker):
 *
 *  - a network stream takes the ConnectionLock as PLAYBACK before opening the
 *    provider URL (downloads are preempted), and releases it on stop, end or
 *    final failure: never two provider connections;
 *  - VOD resumes from the saved position (if between 30 s and 95 %), saves it
 *    every 10 s and on close, and clears it when watched to the end;
 *  - a dropped stream is reopened up to [MAX_RECONNECTS] times, VOD at the
 *    last known position (live: VLC reports a drop as error or end-of-stream).
 */
class PlaybackController(
    private val engine: PlayerEngine,
    /** One lock per provider: a stream takes its provider's. */
    private val locks: ConnectionLocks,
    private val progress: ProgressStore,
    private val resolveUrl: suspend (PlayRequest) -> String,
    private val scope: CoroutineScope,
    /** Outlives [scope] so the final progress save survives the screen closing. */
    private val persistScope: CoroutineScope = scope,
    /** What each film / series was watched with (version, subtitles, audio). */
    private val titles: TitleMemory? = null,
) {
    private val internal = MutableStateFlow(PlaybackUi())
    val state: StateFlow<PlaybackUi> =
        combine(internal, engine.snapshot) { s, e -> s.copy(engine = e) }
            .stateIn(scope, SharingStarted.Eagerly, PlaybackUi())

    private var token: LockToken? = null
    /** The lock [token] belongs to. */
    private var lock: ConnectionLock? = null
    private var source: MediaSource? = null
    private var openJob: Job? = null
    private var watchJob: Job? = null
    private var saveJob: Job? = null
    private var lastPositionMs = 0L
    private var lastDurationMs = 0L
    /** The title's languages, put back once per opening (the file's tracks are listed late). */
    private var remembered: Remembered? = null
    private var subtitleApplied = false
    private var audioApplied = false
    /** Tracks picked by hand in this video: kept through a reload or reconnect (same file, same ids). */
    private var handSubtitle: HandPick? = null
    private var handAudio: HandPick? = null

    /**
     * A track picked by hand. Its [id] holds for the engine it was picked on; after a switch
     * of engine ([stale]: VLC and ExoPlayer number tracks differently) it is found again by
     * its [name], the same on both.
     */
    private class HandPick(val id: Int, val name: String?, val stale: Boolean = false) {
        fun on(tracks: List<Track>): Int? = when {
            id < 0 -> -1
            !stale -> id
            else -> tracks.firstOrNull { it.name == name }?.id
        }
    }

    fun open(req: PlayRequest) = open(req, nextEpisode = false)

    /**
     * "Épisode suivant": like [open], but the episode being left counts as watched from
     * [NEXT_WATCHED_RATIO] (people skip during the end credits, before the 95 % mark).
     */
    fun openNext(req: PlayRequest) = open(req, nextEpisode = true)

    private fun open(req: PlayRequest, nextEpisode: Boolean) {
        closeCurrent(watchedRatio = if (nextEpisode) NEXT_WATCHED_RATIO else WATCHED_RATIO)
        internal.value = PlaybackUi(request = req, phase = Phase.WAITING_CONNECTION)
        openJob = scope.launch {
            try {
                val url = resolveUrl(req)
                // A downloaded file plays from disk: it needs no provider connection.
                val network = url.startsWith("http://", true) || url.startsWith("https://", true)
                if (network) token = locks.forMedia(req.id).also { lock = it }.acquire(LockHolder.PLAYBACK)
                internal.update { it.copy(phase = Phase.STARTING) }
                remembered = titles?.let { t -> runCatching { t.played(req); t.choice(req) }.getOrNull() }
                handSubtitle = null; handAudio = null
                val resumeMs = if (req.isLive) 0L else progress.get(req) ?: 0L
                lastPositionMs = resumeMs
                val src = MediaSource(url, isLive = req.isLive, isNetwork = network)
                source = src
                subtitleApplied = false; audioApplied = false
                engine.open(src, resumeMs)
                internal.update { it.copy(resumedFromMs = resumeMs) }
                watch(req)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail("Impossible de lancer la lecture. ${e.message ?: ""}".trim())
            }
        }
    }

    fun togglePause() {
        when (engine.snapshot.value.state) {
            EngineState.PLAYING, EngineState.BUFFERING -> engine.pause()
            EngineState.PAUSED -> engine.play()
            else -> Unit
        }
    }

    fun pause() = engine.pause()
    fun play() = engine.play()

    fun seekBy(deltaMs: Long) {
        // A channel can't be moved in (VLC would try on the stream, D-pad left/right).
        if (internal.value.request?.isLive == true) return
        val s = engine.snapshot.value
        if (!s.seekable) return
        val max = if (s.durationMs > 0) s.durationMs - 1000 else Long.MAX_VALUE
        engine.seekTo((s.positionMs + deltaMs).coerceIn(0, max))
    }

    fun seekTo(ms: Long) {
        if (internal.value.request?.isLive == true) return
        engine.seekTo(ms)
    }

    /** "Restart from the beginning" after an automatic resume. */
    fun restart() {
        engine.seekTo(0)
        internal.update { it.copy(resumedFromMs = 0) }
    }

    /**
     * Reopens the current stream at the last position, keeping the provider
     * connection: used after switching the player engine.
     */
    fun reload() {
        val src = source ?: return
        val req = internal.value.request ?: return
        if (internal.value.phase == Phase.ENDED || internal.value.phase == Phase.FAILED) { retry(); return }
        val pos = maxOf(lastPositionMs, engine.snapshot.value.positionMs)
        subtitleApplied = false; audioApplied = false
        // The other engine's track numbers mean nothing here.
        handSubtitle = handSubtitle?.let { HandPick(it.id, it.name, stale = true) }
        handAudio = handAudio?.let { HandPick(it.id, it.name, stale = true) }
        engine.open(src, if (req.isLive) 0 else pos)
        internal.update { it.copy(phase = Phase.STARTING, resumedFromMs = 0) }
    }

    /** Retry after a final failure. */
    fun retry() {
        internal.value.request?.let(::open)
    }

    /** Stops playback, saves progress and frees the provider connection. */
    fun close() {
        closeCurrent()
        internal.value = PlaybackUi()
    }

    private fun closeCurrent(watchedRatio: Double = WATCHED_RATIO) {
        val req = internal.value.request
        openJob?.cancel(); watchJob?.cancel(); saveJob?.cancel()
        openJob = null; watchJob = null; saveJob = null
        if (req != null && !req.isLive && internal.value.phase != Phase.ENDED) {
            val pos = maxOf(lastPositionMs, engine.snapshot.value.positionMs)
            val dur = maxOf(lastDurationMs, engine.snapshot.value.durationMs)
            persistScope.launch { saveOrClear(req, pos, dur, watchedRatio) }
        }
        engine.stop()
        releaseLock()
        source = null
        lastPositionMs = 0; lastDurationMs = 0
    }

    private fun watch(req: PlayRequest) {
        watchJob = scope.launch {
            engine.snapshot.collect { s ->
                if (s.positionMs > 0) lastPositionMs = s.positionMs
                if (s.durationMs > 0) lastDurationMs = s.durationMs
                applyRemembered(s)
                when (s.state) {
                    EngineState.PLAYING -> internal.update {
                        if (it.phase != Phase.ACTIVE) it.copy(phase = Phase.ACTIVE, message = null) else it
                    }
                    EngineState.ENDED ->
                        if (req.isLive) reconnect(req) else finished(req)
                    EngineState.ERROR -> reconnect(req)
                    else -> Unit
                }
            }
        }
        if (!req.isLive) {
            saveJob = scope.launch {
                while (isActive) {
                    delay(SAVE_EVERY_MS)
                    if (engine.snapshot.value.state == EngineState.PLAYING) {
                        saveOrClear(req, lastPositionMs, lastDurationMs)
                    }
                }
            }
        }
    }

    /** The title's subtitles / audio, once each list of tracks is known (not recorded again). */
    private fun applyRemembered(s: EngineSnapshot) {
        if (remembered == null && handSubtitle == null && handAudio == null) return
        if (s.state != EngineState.PLAYING) return
        val apply = TitleTracks.apply(s, remembered)
        if (!subtitleApplied && s.subtitleTracks.isNotEmpty()) {
            subtitleApplied = true
            val id = handSubtitle?.on(s.subtitleTracks)
            handSubtitle = id?.let { HandPick(it, handSubtitle?.name) }
            (id ?: apply.subtitle)?.let(engine::selectSubtitle)
        }
        if (!audioApplied && s.audioTracks.isNotEmpty()) {
            audioApplied = true
            val id = handAudio?.on(s.audioTracks)?.takeIf { it >= 0 }
            handAudio = id?.let { HandPick(it, handAudio?.name) }
            (id ?: apply.audio)?.let(engine::selectAudio)
        }
    }

    /** Subtitles picked in the player: selected, and remembered for the title (by language). */
    fun chooseSubtitle(trackId: Int) {
        engine.selectSubtitle(trackId)
        handSubtitle = HandPick(trackId, engine.snapshot.value.subtitleTracks.firstOrNull { it.id == trackId }?.name)
        val lang = if (trackId < 0) TrackChoice.OFF
        else engine.snapshot.value.subtitleTracks.firstOrNull { it.id == trackId }?.let(TrackChoice::remember) ?: return
        remember(subtitle = lang)
    }

    /** Audio picked in the player: selected, and remembered for the title (by language). */
    fun chooseAudio(trackId: Int) {
        engine.selectAudio(trackId)
        handAudio = HandPick(trackId, engine.snapshot.value.audioTracks.firstOrNull { it.id == trackId }?.name)
        val lang = engine.snapshot.value.audioTracks.firstOrNull { it.id == trackId }?.let(TrackChoice::remember) ?: return
        remember(audio = lang)
    }

    private fun remember(subtitle: String? = null, audio: String? = null) {
        val req = internal.value.request ?: return
        val t = titles ?: return
        remembered = (remembered ?: Remembered(null, null)).let { it.copy(subtitle = subtitle ?: it.subtitle, audio = audio ?: it.audio) }
        persistScope.launch { runCatching { t.chose(req, subtitle, audio) } }
    }

    private fun reconnect(req: PlayRequest) {
        val src = source ?: return
        // The snapshot can repeat ERROR/ENDED while other fields change: one attempt at a time.
        if (internal.value.phase == Phase.RECONNECTING || internal.value.phase == Phase.FAILED) return
        val attempt = internal.value.reconnectAttempt + 1
        if (attempt > MAX_RECONNECTS) {
            fail("La connexion au flux a été perdue.")
            return
        }
        internal.update { it.copy(phase = Phase.RECONNECTING, reconnectAttempt = attempt) }
        scope.launch {
            delay(RECONNECT_DELAY_MS * attempt)
            if (internal.value.phase != Phase.RECONNECTING || source !== src) return@launch
            subtitleApplied = false; audioApplied = false
            engine.open(src, if (req.isLive) 0 else lastPositionMs)
            internal.update { it.copy(phase = Phase.STARTING) }
            // Reset the counter once playback has held for a while.
            delay(STABLE_AFTER_MS)
            if (internal.value.phase == Phase.ACTIVE) internal.update { it.copy(reconnectAttempt = 0) }
        }
    }

    private fun finished(req: PlayRequest) {
        if (internal.value.phase == Phase.ENDED) return
        internal.update { it.copy(phase = Phase.ENDED) }
        saveJob?.cancel()
        persistScope.launch { progress.clear(req) }
        releaseLock()
    }

    private fun fail(message: String) {
        internal.update { it.copy(phase = Phase.FAILED, message = message) }
        saveJob?.cancel()
        engine.stop()
        releaseLock()
    }

    private fun releaseLock() {
        token?.let { t -> lock?.release(t) }
        token = null
        lock = null
    }

    private suspend fun saveOrClear(req: PlayRequest, positionMs: Long, durationMs: Long, watchedRatio: Double = WATCHED_RATIO) {
        when {
            durationMs > 0 && positionMs >= durationMs * watchedRatio -> progress.clear(req)
            positionMs >= MIN_RESUME_MS -> progress.save(req, positionMs, durationMs)
        }
    }

    companion object {
        const val MAX_RECONNECTS = 3
        const val RECONNECT_DELAY_MS = 2_000L
        const val STABLE_AFTER_MS = 30_000L
        const val SAVE_EVERY_MS = 10_000L
        const val MIN_RESUME_MS = 30_000L
        const val WATCHED_RATIO = 0.95
        const val NEXT_WATCHED_RATIO = 0.85
    }
}
