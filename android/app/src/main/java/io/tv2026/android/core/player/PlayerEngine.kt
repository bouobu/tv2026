package io.tv2026.android.core.player

import android.view.ViewGroup
import kotlinx.coroutines.flow.StateFlow

/**
 * Video engine abstraction. libVLC is the default (widest codec/container
 * coverage, like mpv on desktop). An ExoPlayer engine can be added later
 * (HDR / Dolby Vision on Android TV boxes) without touching the UI or the
 * playback controller.
 */
interface PlayerEngine {
    val snapshot: StateFlow<EngineSnapshot>

    /** Creates the engine's video surface view (call from the UI thread). */
    fun createVideoView(parent: ViewGroup): android.view.View

    fun attach(view: android.view.View)
    fun detach()

    /** Opens [source] and starts playing at [startMs] (0 = beginning). */
    fun open(source: MediaSource, startMs: Long = 0)
    fun play()
    fun pause()
    fun seekTo(ms: Long)
    fun stop()
    fun selectAudio(trackId: Int)
    /** -1 disables subtitles. */
    fun selectSubtitle(trackId: Int)
    fun setScale(scale: VideoScale)
    /**
     * Sound / picture sync: the sound reaches the speakers [soundLateMs] after the picture
     * (Bluetooth sound bars, ~100–300 ms), so the picture is held back by as much. Negative:
     * the sound is early. Applies immediately, also during playback.
     */
    fun setAvOffset(soundLateMs: Long)
    fun release()
}

/** [uri] may embed provider credentials: never log or display it. */
data class MediaSource(val uri: String, val isLive: Boolean, val isNetwork: Boolean)

enum class EngineState { IDLE, OPENING, BUFFERING, PLAYING, PAUSED, ENDED, ERROR }

/** Picture format. [ratio] forces a display aspect (width / height) instead of the video's own. */
enum class VideoScale(val label: String, val ratio: Pair<Int, Int>? = null) {
    FIT("Adapter"),
    FILL("Zoom"),
    STRETCH("Étirer"),
    ORIGINAL("Original"),
    RATIO_16_9("16:9", 16 to 9),
    RATIO_4_3("4:3", 4 to 3),
    RATIO_16_10("16:10", 16 to 10),
    RATIO_2_1("2:1", 2 to 1),
    RATIO_221("2.21:1", 221 to 100),
    RATIO_235("2.35:1", 235 to 100),
    RATIO_239("2.39:1", 239 to 100),
    RATIO_5_4("5:4", 5 to 4),
}

/** Which engine plays the video. */
enum class PlayerKind(val label: String) {
    VLC("VLC"),
    EXO("ExoPlayer"),
}

/** [lang]: the language the file gives the track (any spelling), when it gives one. */
data class Track(val id: Int, val name: String, val lang: String? = null)

data class EngineSnapshot(
    val state: EngineState = EngineState.IDLE,
    val positionMs: Long = 0,
    val durationMs: Long = 0,
    val seekable: Boolean = false,
    val bufferingPercent: Float = 0f,
    val audioTracks: List<Track> = emptyList(),
    val audioTrack: Int = -1,
    val subtitleTracks: List<Track> = emptyList(),
    val subtitleTrack: Int = -1,
    val scale: VideoScale = VideoScale.FIT,
)
