package io.tv2026.android.core.player

import android.content.Context
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import io.tv2026.android.core.net.XtreamClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout

/**
 * libVLC implementation of [PlayerEngine].
 *
 * - Hardware decoding when the device supports the codec, software (FFmpeg)
 *   fallback otherwise: MPEG-2, VC-1, Xvid, DTS, TrueHD… all play.
 * - Auto-deinterlacing for 1080i live channels.
 * - HTTP reconnect; the provider's 302 → signed URL is followed by VLC itself
 *   and never stored (rule from the desktop app).
 */
class VlcPlayerEngine(context: Context) : PlayerEngine {
    private val libVlc = LibVLC(context.applicationContext, OPTIONS).apply {
        setUserAgent("TV2026", XtreamClient.USER_AGENT)
    }
    private val player = MediaPlayer(libVlc)
    private val _snapshot = MutableStateFlow(EngineSnapshot())
    override val snapshot: StateFlow<EngineSnapshot> = _snapshot.asStateFlow()
    private var released = false
    /** VLC must have its surface before playback starts, or the video output fails for good. */
    private var attached = false
    private var playWhenAttached = false

    init {
        player.setEventListener { e -> onEvent(e) }
    }

    override fun createVideoView(parent: ViewGroup): View = VLCVideoLayout(parent.context)

    override fun attach(view: View) {
        if (released) return
        player.detachViews()
        // subtitles rendered by VLC (full ASS styling), SurfaceView (best for HDR / performance)
        player.attachViews(view as VLCVideoLayout, null, true, false)
        attached = true
        applyScale(_snapshot.value.scale)
        if (playWhenAttached) {
            playWhenAttached = false
            player.play()
        }
    }

    override fun detach() {
        if (released) return
        attached = false
        player.detachViews()
    }

    override fun open(source: MediaSource, startMs: Long) {
        if (released) return
        val media = Media(libVlc, Uri.parse(source.uri)).apply {
            setHWDecoderEnabled(true, false)
            addOption(":network-caching=${if (source.isLive) LIVE_CACHE_MS else VOD_CACHE_MS}")
            // As with ExoPlayer: the French sound when there are several.
            addOption(":audio-language=fr,fre,fra,french")
            if (startMs > 0) addOption(":start-time=${startMs / 1000.0}")
        }
        _snapshot.update { EngineSnapshot(state = EngineState.OPENING, scale = it.scale) }
        player.media = media
        media.release() // the player keeps its own reference
        player.setAudioDelay(avOffsetUs)
        if (attached) player.play() else playWhenAttached = true
    }

    override fun play() { if (!released) player.play() }
    override fun pause() { if (!released && player.isPlaying) player.pause() }
    override fun seekTo(ms: Long) {
        if (released || !player.isSeekable) return
        player.setTime(ms.coerceAtLeast(0), true)
        _snapshot.update { it.copy(positionMs = ms) }
    }
    override fun stop() {
        if (released) return
        playWhenAttached = false
        player.stop()
        _snapshot.update { it.copy(state = EngineState.IDLE) }
    }

    override fun selectAudio(trackId: Int) {
        if (released) return
        player.setAudioTrack(trackId)
        refreshTracks()
    }

    override fun selectSubtitle(trackId: Int) {
        if (released) return
        player.setSpuTrack(trackId)
        refreshTracks()
    }

    override fun setScale(scale: VideoScale) {
        if (released) return
        applyScale(scale)
        _snapshot.update { it.copy(scale = scale) }
    }

    // libVLC's audio delay: negative plays the sound earlier, i.e. ahead of a late output.
    override fun setAvOffset(soundLateMs: Long) {
        avOffsetUs = -soundLateMs * 1000
        if (!released) player.setAudioDelay(avOffsetUs)
    }
    private var avOffsetUs = 0L

    override fun release() {
        if (released) return
        released = true
        player.setEventListener(null)
        player.stop()
        player.detachViews()
        player.release()
        libVlc.release()
    }

    private fun applyScale(scale: VideoScale) {
        player.videoScale = when (scale) {
            VideoScale.FIT -> MediaPlayer.ScaleType.SURFACE_BEST_FIT
            VideoScale.FILL -> MediaPlayer.ScaleType.SURFACE_FIT_SCREEN
            VideoScale.STRETCH -> MediaPlayer.ScaleType.SURFACE_FILL
            VideoScale.ORIGINAL -> MediaPlayer.ScaleType.SURFACE_ORIGINAL
            VideoScale.RATIO_16_9 -> MediaPlayer.ScaleType.SURFACE_16_9
            VideoScale.RATIO_4_3 -> MediaPlayer.ScaleType.SURFACE_4_3
            VideoScale.RATIO_16_10 -> MediaPlayer.ScaleType.SURFACE_16_10
            VideoScale.RATIO_2_1 -> MediaPlayer.ScaleType.SURFACE_2_1
            VideoScale.RATIO_221 -> MediaPlayer.ScaleType.SURFACE_221_1
            VideoScale.RATIO_235 -> MediaPlayer.ScaleType.SURFACE_235_1
            VideoScale.RATIO_239 -> MediaPlayer.ScaleType.SURFACE_239_1
            VideoScale.RATIO_5_4 -> MediaPlayer.ScaleType.SURFACE_5_4
        }
    }

    private fun refreshTracks() {
        // Named like ExoPlayer's ("Français · 5.1 · AC3") from what the stream declares; VLC's own
        // names ("Piste 1 - [Français]") when it declares nothing. VLC's "Disable" entry (id -1)
        // is left out: the menu has its own "off".
        if (released) return
        val details = runCatching {
            val media = player.media ?: return@runCatching emptyMap()
            try { (0 until media.trackCount).mapNotNull { media.getTrack(it) }.associateBy { it.id to it.type } } finally { media.release() }
        }.getOrDefault(emptyMap())
        fun list(a: Array<MediaPlayer.TrackDescription>?, type: Int, audio: Boolean) = a.orEmpty().filter { it.id >= 0 }
            .mapIndexed { n, d ->
                val t = details[d.id to type]
                val name = if (t == null || (t.language.isNullOrBlank() && t.description.isNullOrBlank())) {
                    d.name?.let(::cleanVlcName) ?: "Piste ${n + 1}"
                } else {
                    TrackNames.name(
                        n, t.description, t.language, audio,
                        channels = (t as? org.videolan.libvlc.interfaces.IMedia.AudioTrack)?.channels ?: 0,
                        codec = TrackNames.codecFromFourcc(t.codec),
                    )
                }
                Track(d.id, name, t?.language?.takeIf { it.isNotBlank() })
            }
        _snapshot.update {
            it.copy(
                audioTracks = list(player.audioTracks, org.videolan.libvlc.interfaces.IMedia.Track.Type.Audio, audio = true),
                audioTrack = player.audioTrack,
                subtitleTracks = list(player.spuTracks, org.videolan.libvlc.interfaces.IMedia.Track.Type.Text, audio = false),
                subtitleTrack = player.spuTrack,
            )
        }
    }

    private fun onEvent(e: MediaPlayer.Event) {
        // An event queued before release() arrives after it: the player is gone.
        if (released) return
        when (e.type) {
            MediaPlayer.Event.Opening -> _snapshot.update { it.copy(state = EngineState.OPENING) }
            MediaPlayer.Event.Buffering -> _snapshot.update {
                val pct = e.buffering
                it.copy(
                    bufferingPercent = pct,
                    state = when {
                        pct < 100f && it.state != EngineState.PAUSED -> EngineState.BUFFERING
                        pct >= 100f && it.state == EngineState.BUFFERING ->
                            if (player.isPlaying) EngineState.PLAYING else EngineState.PAUSED
                        else -> it.state
                    },
                )
            }
            MediaPlayer.Event.Playing -> {
                _snapshot.update { it.copy(state = EngineState.PLAYING, seekable = player.isSeekable) }
                refreshTracks()
            }
            MediaPlayer.Event.Paused -> _snapshot.update { it.copy(state = EngineState.PAUSED) }
            MediaPlayer.Event.Stopped -> _snapshot.update {
                // VLC sends Stopped after EndReached/EncounteredError: keep those final states.
                if (it.state == EngineState.ENDED || it.state == EngineState.ERROR) it else it.copy(state = EngineState.IDLE)
            }
            MediaPlayer.Event.EndReached -> _snapshot.update { it.copy(state = EngineState.ENDED) }
            MediaPlayer.Event.EncounteredError -> _snapshot.update { it.copy(state = EngineState.ERROR) }
            // Length and seekability asked for here too: some streams never send their events,
            // which left the progress bar hidden.
            MediaPlayer.Event.TimeChanged -> _snapshot.update {
                it.copy(
                    positionMs = e.timeChanged,
                    durationMs = if (it.durationMs > 0) it.durationMs else player.length.coerceAtLeast(0),
                    seekable = it.seekable || player.isSeekable,
                )
            }
            MediaPlayer.Event.LengthChanged -> _snapshot.update { it.copy(durationMs = e.lengthChanged) }
            MediaPlayer.Event.SeekableChanged -> _snapshot.update { it.copy(seekable = e.seekable) }
            MediaPlayer.Event.ESAdded, MediaPlayer.Event.ESDeleted, MediaPlayer.Event.ESSelected -> refreshTracks()
        }
    }

    /** "Piste 1 - [Français]" → "Français"; "Track 2" stays. */
    private fun cleanVlcName(name: String): String =
        Regex("\\[([^\\]]+)]").find(name)?.groupValues?.get(1)?.trim()?.takeIf { it.isNotEmpty() } ?: name

    private companion object {
        const val LIVE_CACHE_MS = 3000
        const val VOD_CACHE_MS = 2000
        val OPTIONS = arrayListOf(
            "--http-reconnect",
            "--audio-time-stretch",
            "--deinterlace=-1",          // auto: only interlaced sources
            "--deinterlace-mode=yadif",
            "--avcodec-skiploopfilter=0",
            "--subsdec-encoding=Windows-1252", // legacy French .srt files
            // Subtitles like ExoPlayer's: white, black outline, no shadow, no box.
            "--freetype-color=16777215",
            "--freetype-outline-color=0",
            "--freetype-outline-thickness=4",
            "--freetype-shadow-opacity=0",
            "--freetype-background-opacity=0",
            "--freetype-rel-fontsize=16",
            "--quiet",
        )
    }
}
