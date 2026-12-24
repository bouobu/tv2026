package io.tv2026.android.core.player

import android.view.View
import android.view.ViewGroup
import io.tv2026.android.core.connection.ConnectionLock
import io.tv2026.android.core.connection.ConnectionLocks
import io.tv2026.android.core.connection.LockHolder
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeEngine : PlayerEngine {
    val opens = mutableListOf<Pair<MediaSource, Long>>()
    var stops = 0
    private val _s = MutableStateFlow(EngineSnapshot())
    override val snapshot: StateFlow<EngineSnapshot> = _s
    fun emit(f: (EngineSnapshot) -> EngineSnapshot) = _s.update(f)

    override fun createVideoView(parent: ViewGroup): View = throw UnsupportedOperationException()
    override fun attach(view: View) = Unit
    override fun detach() = Unit
    override fun open(source: MediaSource, startMs: Long) {
        opens += source to startMs
        _s.value = EngineSnapshot(state = EngineState.OPENING)
    }
    override fun play() = emit { it.copy(state = EngineState.PLAYING) }
    override fun pause() = emit { it.copy(state = EngineState.PAUSED) }
    override fun seekTo(ms: Long) = emit { it.copy(positionMs = ms) }
    override fun stop() { stops++; emit { it.copy(state = EngineState.IDLE) } }
    val selected = mutableListOf<String>()
    override fun selectAudio(trackId: Int) { selected += "audio $trackId" }
    override fun selectSubtitle(trackId: Int) { selected += "sub $trackId" }
    var lastScale: VideoScale? = null
    var released = false
    override fun setScale(scale: VideoScale) { lastScale = scale }
    override fun setAvOffset(soundLateMs: Long) {}
    override fun release() { released = true }
}

private class MemProgress : ProgressStore {
    val saved = mutableMapOf<Long, Pair<Long, Long>>()
    override suspend fun get(req: PlayRequest) = saved[req.id]?.first
    override suspend fun save(req: PlayRequest, positionMs: Long, durationMs: Long) { saved[req.id] = positionMs to durationMs }
    override suspend fun clear(req: PlayRequest) { saved.remove(req.id) }
}

private class MemTitles(var remembered: Remembered?) : TitleMemory {
    val log = mutableListOf<String>()
    override suspend fun played(req: PlayRequest) { log += "played ${req.id}" }
    override suspend fun choice(req: PlayRequest) = remembered
    override suspend fun chose(req: PlayRequest, subtitle: String?, audio: String?) { log += "chose $subtitle $audio" }
}

@OptIn(ExperimentalCoroutinesApi::class)
class PlaybackControllerTest {
    private val movie = PlayRequest(PlayKind.MOVIE, 42, "mkv", "Film")
    private val live = PlayRequest(PlayKind.LIVE, 7, "ts", "TF")
    private val engine = FakeEngine()
    private val locks = ConnectionLocks()
    private val lock = locks.of(0)
    private val progress = MemProgress()

    private fun TestScope.controller() = PlaybackController(
        engine, locks, progress,
        resolveUrl = { "http://p/${it.kind}/u/p/${it.id}" },
        scope = backgroundScope,
    )

    private fun playingAt(pos: Long, dur: Long = 6_000_000) =
        engine.emit { it.copy(state = EngineState.PLAYING, positionMs = pos, durationMs = dur, seekable = true) }

    @Test
    fun open_takesPlaybackLock_andClose_releasesAndSaves() = runTest {
        val c = controller()
        c.open(movie); runCurrent()
        assertEquals(LockHolder.PLAYBACK, lock.current())
        assertEquals(1, engine.opens.size)
        assertEquals(0L, engine.opens[0].second)
        playingAt(120_000); runCurrent()
        assertEquals(Phase.ACTIVE, c.state.value.phase)
        c.close(); runCurrent()
        assertFalse(lock.isBusy())
        assertEquals(120_000L, progress.saved[42]?.first)
    }

    @Test
    fun open_resumesFromSavedPosition() = runTest {
        progress.saved[42] = 600_000L to 6_000_000L
        val c = controller()
        c.open(movie); runCurrent()
        assertEquals(600_000L, engine.opens.single().second)
        assertEquals(600_000L, c.state.value.resumedFromMs)
    }

    @Test
    fun waitsForBusyConnection_andPreemptsDownload() = runTest {
        val preempted = mutableListOf<LockHolder>()
        lock.onPreemptRequested { preempted += it }
        val dl = lock.acquire(LockHolder.DOWNLOAD)
        val c = controller()
        c.open(movie); runCurrent()
        assertEquals(Phase.WAITING_CONNECTION, c.state.value.phase)
        assertEquals(listOf(LockHolder.DOWNLOAD), preempted)
        assertTrue(engine.opens.isEmpty())
        lock.release(dl); runCurrent()
        assertEquals(1, engine.opens.size)
        assertEquals(LockHolder.PLAYBACK, lock.current())
    }

    @Test
    fun vodError_reconnectsAtLastPosition_thenFailsAndReleases() = runTest {
        val c = controller()
        c.open(movie); runCurrent()
        playingAt(300_000); runCurrent()
        repeat(PlaybackController.MAX_RECONNECTS) { i ->
            engine.emit { it.copy(state = EngineState.ERROR) }; runCurrent()
            assertEquals(Phase.RECONNECTING, c.state.value.phase)
            advanceTimeBy(PlaybackController.RECONNECT_DELAY_MS * (i + 1) + 1); runCurrent()
            assertEquals(300_000L, engine.opens.last().second)
        }
        assertEquals(1 + PlaybackController.MAX_RECONNECTS, engine.opens.size)
        assertTrue(lock.isBusy()) // still ours while retrying
        engine.emit { it.copy(state = EngineState.ERROR) }; runCurrent()
        assertEquals(Phase.FAILED, c.state.value.phase)
        assertFalse(lock.isBusy())
    }

    @Test
    fun repeatedErrorSnapshots_triggerOneReconnect() = runTest {
        val c = controller()
        c.open(movie); runCurrent()
        engine.emit { it.copy(state = EngineState.ERROR) }; runCurrent()
        engine.emit { it.copy(state = EngineState.ERROR, positionMs = 5) }; runCurrent()
        assertEquals(1, c.state.value.reconnectAttempt)
    }

    @Test
    fun liveEndOfStream_isReconnectedFromLiveEdge() = runTest {
        val c = controller()
        c.open(live); runCurrent()
        engine.emit { it.copy(state = EngineState.PLAYING, positionMs = 90_000) }; runCurrent()
        engine.emit { it.copy(state = EngineState.ENDED) }; runCurrent()
        assertEquals(Phase.RECONNECTING, c.state.value.phase)
        advanceTimeBy(PlaybackController.RECONNECT_DELAY_MS + 1); runCurrent()
        assertEquals(0L, engine.opens.last().second)
        assertTrue(engine.opens.last().first.isLive)
    }

    @Test
    fun vodEnd_clearsProgress_andReleasesLock() = runTest {
        progress.saved[42] = 600_000L to 6_000_000L
        val c = controller()
        c.open(movie); runCurrent()
        engine.emit { it.copy(state = EngineState.ENDED) }; runCurrent()
        assertEquals(Phase.ENDED, c.state.value.phase)
        assertNull(progress.saved[42])
        assertFalse(lock.isBusy())
    }

    @Test
    fun progressRules_shortNotSaved_nearEndCleared_periodicSave() = runTest {
        val c = controller()
        c.open(movie); runCurrent()
        playingAt(10_000); runCurrent()
        advanceTimeBy(PlaybackController.SAVE_EVERY_MS + 1); runCurrent()
        assertNull(progress.saved[42]) // < 30 s
        playingAt(2_000_000); runCurrent()
        advanceTimeBy(PlaybackController.SAVE_EVERY_MS + 1); runCurrent()
        assertEquals(2_000_000L, progress.saved[42]?.first)
        playingAt(5_900_000); runCurrent() // 98 %
        c.close(); runCurrent()
        assertNull(progress.saved[42])
    }

    @Test
    fun openingAnotherTitle_releasesThenReacquires() = runTest {
        val c = controller()
        c.open(movie); runCurrent()
        c.open(live); runCurrent()
        assertEquals(2, engine.opens.size)
        assertTrue(engine.stops >= 1)
        assertEquals(LockHolder.PLAYBACK, lock.current())
        c.close(); runCurrent()
        assertFalse(lock.isBusy())
    }

    @Test
    fun urlFailure_failsWithoutTakingLock() = runTest {
        val c = PlaybackController(engine, locks, progress, resolveUrl = { error("no creds") }, scope = backgroundScope)
        c.open(movie); runCurrent()
        assertEquals(Phase.FAILED, c.state.value.phase)
        assertFalse(lock.isBusy())
    }

    @Test
    fun switchingEngine_reopensSameStreamAtPosition_keepingTheConnection() = runTest {
        val vlc = FakeEngine(); val exo = FakeEngine()
        val sw = SwitchableEngine(PlayerKind.VLC, backgroundScope) { if (it == PlayerKind.VLC) vlc else exo }
        val c = PlaybackController(sw, locks, progress, resolveUrl = { "http://p/m/${it.id}" }, scope = backgroundScope)
        c.open(movie); runCurrent()
        sw.setScale(VideoScale.RATIO_4_3)
        vlc.emit { it.copy(state = EngineState.PLAYING, positionMs = 754_000, durationMs = 6_000_000, seekable = true) }; runCurrent()
        assertTrue(sw.switchTo(PlayerKind.EXO))
        c.reload(); runCurrent()
        assertTrue(vlc.released)
        assertEquals(VideoScale.RATIO_4_3, exo.lastScale)
        assertEquals("http://p/m/42", exo.opens.single().first.uri)
        assertEquals(754_000L, exo.opens.single().second)
        assertEquals(LockHolder.PLAYBACK, lock.current())
        assertFalse("same kind is a no-op", sw.switchTo(PlayerKind.EXO))
        exo.emit { it.copy(state = EngineState.PLAYING, positionMs = 760_000) }; runCurrent()
        assertEquals(760_000L, c.state.value.engine.positionMs)
    }

    private val tracks = { s: EngineSnapshot -> s.copy(
        state = EngineState.PLAYING,
        audioTracks = listOf(Track(0, "Français", "fre")),
        subtitleTracks = listOf(Track(4, "English", "eng"), Track(7, "Français", "fre")),
    ) }

    @Test
    fun autoApply_doesNotRecord() = runTest {
        val titles = MemTitles(Remembered("fr", null))
        val c = PlaybackController(engine, locks, progress, resolveUrl = { "http://p/x" }, scope = backgroundScope, titles = titles)
        c.open(movie); runCurrent()
        engine.emit(tracks); runCurrent()
        engine.emit { it.copy(positionMs = 5_000) }; runCurrent()
        assertEquals("applied once", listOf("sub 7"), engine.selected)
        assertEquals("only the copy played is recorded", listOf("played 42"), titles.log)
    }

    @Test
    fun choosingInThePlayer_recordsTheLanguage() = runTest {
        val titles = MemTitles(null)
        val c = PlaybackController(engine, locks, progress, resolveUrl = { "http://p/x" }, scope = backgroundScope, titles = titles)
        c.open(movie); runCurrent()
        engine.emit(tracks); runCurrent()
        c.chooseSubtitle(4); runCurrent()
        c.chooseSubtitle(-1); runCurrent()
        c.chooseAudio(0); runCurrent()
        assertEquals(listOf("sub 4", "sub -1", "audio 0"), engine.selected)
        assertEquals(listOf("played 42", "chose en|English null", "chose off null", "chose null fr|Français"), titles.log)
    }

    @Test
    fun afterReload_titleChoiceAppliedAgain_butAHandPickWins() = runTest {
        val titles = MemTitles(Remembered("fr", null))
        val c = PlaybackController(engine, locks, progress, resolveUrl = { "http://p/x" }, scope = backgroundScope, titles = titles)
        c.open(movie); runCurrent()
        engine.emit(tracks); runCurrent()
        c.reload(); runCurrent()
        engine.emit(tracks); runCurrent()
        assertEquals("put back after the reload", listOf("sub 7", "sub 7"), engine.selected)

        // A track picked by hand with no language: not remembered, but kept through a reload.
        engine.selected.clear()
        engine.emit { it.copy(subtitleTracks = it.subtitleTracks + Track(9, "Piste 3")) }; runCurrent()
        c.chooseSubtitle(9); runCurrent()
        c.reload(); runCurrent()
        engine.emit { tracks(it).copy(subtitleTracks = tracks(it).subtitleTracks + Track(9, "Piste 3")) }; runCurrent()
        assertEquals(listOf("sub 9", "sub 9"), engine.selected)
    }

    @Test
    fun engineSwitch_handPickFoundAgainByName_notByItsOldNumber() = runTest {
        // VLC numbers tracks by stream id (4, 7, 9), ExoPlayer 0, 1, 2: a number kept across the
        // switch would pick another track, or none.
        val titles = MemTitles(null)
        val c = PlaybackController(engine, locks, progress, resolveUrl = { "http://p/x" }, scope = backgroundScope, titles = titles)
        c.open(movie); runCurrent()
        engine.emit { tracks(it).copy(subtitleTracks = tracks(it).subtitleTracks + Track(9, "Piste 3")) }; runCurrent()
        c.chooseSubtitle(9); runCurrent()
        engine.selected.clear()
        c.reload(); runCurrent()
        engine.emit { it.copy(state = EngineState.PLAYING, subtitleTracks = listOf(Track(0, "English", "eng"), Track(1, "Français", "fre"), Track(2, "Piste 3"))) }; runCurrent()
        assertEquals(listOf("sub 2"), engine.selected)

        // "Désactivés" stays off on the other engine too.
        c.chooseSubtitle(-1); runCurrent()
        engine.selected.clear()
        c.reload(); runCurrent()
        engine.emit { it.copy(state = EngineState.PLAYING, subtitleTracks = listOf(Track(4, "English", "eng"))) }; runCurrent()
        assertEquals(listOf("sub -1"), engine.selected)
    }
}
