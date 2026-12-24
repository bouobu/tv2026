package io.tv2026.android.core.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.SubtitleView
import io.tv2026.android.core.net.XtreamClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * ExoPlayer (Media3) implementation of [PlayerEngine], the alternative to VLC.
 *
 * Uses the device's hardware decoders only: best for HDR / Dolby Vision and
 * battery, but a codec the device lacks (DTS, MPEG-2…) will not play, unlike
 * with VLC. Must be used from the main thread.
 */
@OptIn(UnstableApi::class)
class ExoPlayerEngine(context: Context) : PlayerEngine {
    /** Read by the audio clock on the playback thread. */
    private val avOffsetUs = java.util.concurrent.atomic.AtomicLong(0)

    private val ctx = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    private val player: ExoPlayer = run {
        val http = DefaultHttpDataSource.Factory()
            .setUserAgent(XtreamClient.USER_AGENT)
            // The provider answers with a 302 to a signed URL, sometimes http ↔ https.
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(20_000)
        val extractors = DefaultExtractorsFactory()
            // IPTV MPEG-TS often lacks IDR frames / access-unit markers.
            .setTsExtractorFlags(
                DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES or DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS,
            )
            // Seeking in files without an index (some MKV / TS).
            .setConstantBitrateSeekingEnabled(true)
        ExoPlayer.Builder(ctx, OffsetRenderersFactory(ctx, avOffsetUs).setEnableDecoderFallback(true))
            .setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(ctx, http), extractors))
            .build()
            .apply {
                trackSelectionParameters = trackSelectionParameters.buildUpon()
                    .setPreferredAudioLanguage("fr")
                    .build()
            }
    }

    override fun setAvOffset(soundLateMs: Long) { avOffsetUs.set(soundLateMs * 1000) }

    private val _snapshot = MutableStateFlow(EngineSnapshot())
    override val snapshot: StateFlow<EngineSnapshot> = _snapshot.asStateFlow()
    private var released = false
    private var failed = false
    private var readyOnce = false

    private class Views(val frame: AspectRatioFrameLayout, val surface: SurfaceView, val subtitles: SubtitleView)
    private var views: Views? = null

    /** Track id (index in the snapshot lists) → group + index in that group. */
    private var audioRefs: List<Pair<Tracks.Group, Int>> = emptyList()
    private var textRefs: List<Pair<Tracks.Group, Int>> = emptyList()

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) = updateState()
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = updateState()
        override fun onPlayerError(error: PlaybackException) {
            failed = true
            updateState()
        }
        override fun onTracksChanged(tracks: Tracks) = refreshTracks(tracks)
        override fun onVideoSizeChanged(videoSize: VideoSize) = applyScale(_snapshot.value.scale)
        override fun onCues(cueGroup: CueGroup) { views?.subtitles?.setCues(cueGroup.cues) }
    }

    private val ticker = object : Runnable {
        override fun run() {
            if (released) return
            val d = player.duration
            _snapshot.update {
                it.copy(
                    positionMs = player.currentPosition.coerceAtLeast(0),
                    durationMs = if (d == C.TIME_UNSET || player.isCurrentMediaItemLive) 0 else d,
                    seekable = player.isCurrentMediaItemSeekable && !player.isCurrentMediaItemLive,
                )
            }
            main.postDelayed(this, TICK_MS)
        }
    }

    init {
        player.addListener(listener)
        main.post(ticker)
    }

    override fun createVideoView(parent: ViewGroup): View {
        val c = parent.context
        val root = FrameLayout(c)
        val frame = AspectRatioFrameLayout(c)
        val surface = SurfaceView(c)
        frame.addView(surface, FrameLayout.LayoutParams(MATCH, MATCH))
        root.addView(frame, FrameLayout.LayoutParams(MATCH, MATCH, Gravity.CENTER))
        // White text with a black outline, no box behind it: the system caption style (used
        // before) is a black background on many TVs, which hides the picture.
        val subtitles = SubtitleView(c).apply {
            setStyle(
                androidx.media3.ui.CaptionStyleCompat(
                    android.graphics.Color.WHITE, android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT,
                    androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_OUTLINE, android.graphics.Color.BLACK, null,
                ),
            )
            setUserDefaultTextSize()
        }
        root.addView(subtitles, FrameLayout.LayoutParams(MATCH, MATCH))
        root.tag = Views(frame, surface, subtitles)
        return root
    }

    override fun attach(view: View) {
        if (released) return
        val v = view.tag as? Views ?: return
        views = v
        player.setVideoSurfaceView(v.surface)
        applyScale(_snapshot.value.scale)
    }

    override fun detach() {
        if (released) return
        views?.let { player.clearVideoSurfaceView(it.surface) }
        views = null
    }

    override fun open(source: MediaSource, startMs: Long) {
        if (released) return
        failed = false
        readyOnce = false
        _snapshot.update { EngineSnapshot(state = EngineState.OPENING, scale = it.scale) }
        // The last video's picks don't carry over (subtitles turned off there would stay off
        // here): each video starts from the defaults, then gets its own choice.
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .clearOverrides()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .build()
        player.setMediaItem(MediaItem.fromUri(source.uri), startMs.coerceAtLeast(0))
        player.prepare()
        player.playWhenReady = true
    }

    override fun play() { if (!released) player.play() }
    override fun pause() { if (!released) player.pause() }

    override fun seekTo(ms: Long) {
        if (released || !player.isCurrentMediaItemSeekable) return
        player.seekTo(ms.coerceAtLeast(0))
        _snapshot.update { it.copy(positionMs = ms) }
    }

    override fun stop() {
        if (released) return
        player.stop()
        player.clearMediaItems()
        failed = false
        _snapshot.update { it.copy(state = EngineState.IDLE) }
    }

    override fun selectAudio(trackId: Int) {
        if (released) return
        val (group, i) = audioRefs.getOrNull(trackId) ?: return
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, i))
            .build()
    }

    override fun selectSubtitle(trackId: Int) {
        if (released) return
        val b = player.trackSelectionParameters.buildUpon()
        val ref = textRefs.getOrNull(trackId)
        if (trackId < 0 || ref == null) {
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
        } else {
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .setOverrideForType(TrackSelectionOverride(ref.first.mediaTrackGroup, ref.second))
        }
        player.trackSelectionParameters = b.build()
    }

    override fun setScale(scale: VideoScale) {
        if (released) return
        _snapshot.update { it.copy(scale = scale) }
        applyScale(scale)
    }

    override fun release() {
        if (released) return
        released = true
        main.removeCallbacks(ticker)
        player.removeListener(listener)
        views?.let { player.clearVideoSurfaceView(it.surface) }
        views = null
        player.release()
    }

    // ------------------------------------------------------------ internals

    private fun updateState() {
        if (released) return
        val state = when {
            failed -> EngineState.ERROR
            else -> when (player.playbackState) {
                Player.STATE_BUFFERING -> if (readyOnce) EngineState.BUFFERING else EngineState.OPENING
                Player.STATE_READY -> {
                    readyOnce = true
                    if (player.playWhenReady) EngineState.PLAYING else EngineState.PAUSED
                }
                Player.STATE_ENDED -> EngineState.ENDED
                else -> if (_snapshot.value.state == EngineState.OPENING) EngineState.OPENING else EngineState.IDLE
            }
        }
        _snapshot.update { it.copy(state = state, bufferingPercent = -1f) }
    }

    private fun applyScale(scale: VideoScale) {
        val v = views ?: return
        val size = player.videoSize
        val known = size.width > 0 && size.height > 0
        val natural = if (known) size.width * size.pixelWidthHeightRatio / size.height else 0f
        val lp = v.frame.layoutParams as FrameLayout.LayoutParams
        if (scale == VideoScale.ORIGINAL && known) {
            lp.width = (size.width * size.pixelWidthHeightRatio).toInt()
            lp.height = size.height
        } else {
            lp.width = MATCH
            lp.height = MATCH
        }
        lp.gravity = Gravity.CENTER
        v.frame.layoutParams = lp
        v.frame.resizeMode = when (scale) {
            VideoScale.FILL -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            VideoScale.STRETCH -> AspectRatioFrameLayout.RESIZE_MODE_FILL
            else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
        v.frame.setAspectRatio(scale.ratio?.let { (w, h) -> w.toFloat() / h } ?: natural)
    }

    private fun refreshTracks(tracks: Tracks) {
        val audio = mutableListOf<Pair<Tracks.Group, Int>>()
        val text = mutableListOf<Pair<Tracks.Group, Int>>()
        var audioSel = -1
        var textSel = -1
        for (g in tracks.groups) {
            for (i in 0 until g.length) {
                if (!g.isTrackSupported(i)) continue
                when (g.type) {
                    C.TRACK_TYPE_AUDIO -> { if (g.isTrackSelected(i)) audioSel = audio.size; audio += g to i }
                    C.TRACK_TYPE_TEXT -> { if (g.isTrackSelected(i)) textSel = text.size; text += g to i }
                }
            }
        }
        audioRefs = audio
        textRefs = text
        _snapshot.update {
            it.copy(
                audioTracks = audio.mapIndexed { n, (g, i) -> g.getTrackFormat(i).let { f -> Track(n, describe(f, n, audio = true), f.language) } },
                audioTrack = audioSel,
                subtitleTracks = text.mapIndexed { n, (g, i) -> g.getTrackFormat(i).let { f -> Track(n, describe(f, n, audio = false), f.language) } },
                subtitleTrack = textSel,
            )
        }
    }

    private fun describe(f: Format, n: Int, audio: Boolean) = TrackNames.name(
        n, f.label, f.language, audio, f.channelCount, TrackNames.codecFromMime(f.sampleMimeType),
        forced = f.selectionFlags and C.SELECTION_FLAG_FORCED != 0,
    )

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        const val TICK_MS = 500L
    }
}

/**
 * Sound / picture sync for ExoPlayer, which has no audio-delay setting: the audio renderer is
 * the playback clock the video follows, so reporting its position [offsetUs] earlier holds the
 * picture back by that much (sound late on a Bluetooth sound bar), while the sound itself
 * plays on untouched.
 */
@UnstableApi
private class OffsetRenderersFactory(context: Context, private val offsetUs: java.util.concurrent.atomic.AtomicLong) :
    DefaultRenderersFactory(context) {
    override fun buildAudioRenderers(
        context: Context, extensionRendererMode: Int, mediaCodecSelector: androidx.media3.exoplayer.mediacodec.MediaCodecSelector,
        enableDecoderFallback: Boolean, audioSink: androidx.media3.exoplayer.audio.AudioSink, eventHandler: android.os.Handler,
        eventListener: androidx.media3.exoplayer.audio.AudioRendererEventListener, out: ArrayList<androidx.media3.exoplayer.Renderer>,
    ) {
        super.buildAudioRenderers(context, extensionRendererMode, mediaCodecSelector, enableDecoderFallback, audioSink, eventHandler, eventListener, out)
        val i = out.indexOfFirst { it.javaClass == androidx.media3.exoplayer.audio.MediaCodecAudioRenderer::class.java }
        if (i < 0) return
        out[i] = object : androidx.media3.exoplayer.audio.MediaCodecAudioRenderer(
            context, codecAdapterFactory, mediaCodecSelector, enableDecoderFallback, eventHandler, eventListener, audioSink,
        ) {
            override fun getPositionUs(): Long = super.getPositionUs() - offsetUs.get()
        }
    }
}
