package io.tv2026.android.ui.player

import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarBorder
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.SkipNext
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvInitialFocus
import android.widget.FrameLayout
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AspectRatio
import androidx.compose.material.icons.filled.Audiotrack
import androidx.compose.material.icons.filled.Forward30
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.SmartDisplay
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Subtitles
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.tv2026.android.core.player.EngineState
import io.tv2026.android.core.player.Phase
import io.tv2026.android.core.player.PlaybackController
import io.tv2026.android.core.player.PlaybackUi
import io.tv2026.android.core.player.PlayerKind
import io.tv2026.android.core.player.SwitchableEngine
import io.tv2026.android.core.player.Track
import io.tv2026.android.core.player.VideoScale
import kotlinx.coroutines.delay

private enum class TrackDialog { AUDIO, SUBTITLES, FORMAT, ENGINE, SYNC }

@Composable
fun PlayerScreen(
    engine: SwitchableEngine,
    controller: PlaybackController,
    inPip: Boolean,
    onClose: () -> Unit,
    onSwitchEngine: (PlayerKind) -> Unit,
    /** Episode after this one (series only): shows "Épisode suivant". */
    nextEpisode: PlayRequest? = null,
    onNext: () -> Unit = {},
    /** Sound / picture sync, ms the sound is late; remembered per output ([bluetooth] or not). */
    avOffsetMs: Long = 0,
    bluetooth: Boolean = false,
    onAvOffset: (Long) -> Unit = {},
    /** Live channel opened from a list: zapping (Up/Down, swipe, buttons) and its banner. */
    zap: LiveZap? = null,
) {
    val ui by controller.state.collectAsStateWithLifecycle()
    // The banner shows for a few seconds when the channel changes (or is being zapped to).
    var bannerAt by remember { mutableIntStateOf(0) }
    var bannerVisible by remember { mutableStateOf(false) }
    LaunchedEffect(zap?.channel?.streamId, bannerAt) {
        if (zap?.channel == null) return@LaunchedEffect
        bannerVisible = true
        delay(4_000)
        bannerVisible = false
    }
    val engineKind by engine.kind.collectAsStateWithLifecycle()
    var controlsVisible by remember { mutableStateOf(true) }
    var interaction by remember { mutableIntStateOf(0) } // bump to restart the auto-hide timer
    var dialog by remember { mutableStateOf<TrackDialog?>(null) }
    val rootFocus = remember { FocusRequester() }
    val playFocus = remember { FocusRequester() }
    val playing = ui.engine.state == EngineState.PLAYING

    fun poke() { controlsVisible = true; interaction++ }

    // Auto-hide while playing.
    LaunchedEffect(controlsVisible, interaction, playing, dialog) {
        if (controlsVisible && playing && dialog == null) {
            delay(4_000)
            controlsVisible = false
        }
    }
    LaunchedEffect(controlsVisible) {
        runCatching { if (controlsVisible) playFocus.requestFocus() else rootFocus.requestFocus() }
    }

    Box(
        Modifier.fillMaxSize().background(Color.Black)
            .focusRequester(rootFocus).focusable()
            .onPreviewKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                if (!controlsVisible) {
                    // TV remote with hidden controls: left/right seek, up/down change channel
                    // (live), OK on live shows the banner first, anything else shows the controls.
                    when (e.key) {
                        Key.DirectionLeft -> { controller.seekBy(-10_000); true }
                        Key.DirectionRight -> { controller.seekBy(30_000); true }
                        Key.DirectionUp -> { if (zap != null) zap.step(-1) else poke(); true }
                        Key.DirectionDown -> { if (zap != null) zap.step(+1) else poke(); true }
                        Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                            if (zap != null && !bannerVisible) bannerAt++ else poke()
                            true
                        }
                        Key.Back, Key.Escape -> {
                            // Leaving drops the stream (and reopening costs a provider connection).
                            val shown = bannerVisible && zap?.channel != null
                            if (io.tv2026.android.core.player.LiveBack.of(shown) == io.tv2026.android.core.player.LiveBack.HIDE_BANNER) {
                                bannerVisible = false; true
                            } else false
                        }
                        else -> { poke(); true }
                    }
                } else {
                    interaction++
                    false
                }
            },
    ) {
        // A new engine needs its own video view.
        key(engineKind) {
            // Captured value, not the live state: when this view goes away after a
            // switch, it must not detach the engine that replaced it.
            val viewKind = engineKind
            AndroidView(
                factory = { ctx ->
                    FrameLayout(ctx).also { frame ->
                        val video = engine.createVideoView(frame)
                        frame.addView(video)
                        engine.attach(video)
                    }
                },
                onRelease = { if (engine.kind.value == viewKind) engine.detach() },
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (inPip) return@Box

        // Tap anywhere toggles the controls; on a live channel, a swipe up/down changes channel.
        val density = androidx.compose.ui.platform.LocalDensity.current
        Box(
            Modifier.fillMaxSize()
                .then(
                    if (zap == null) Modifier else Modifier.pointerInput(zap.step) {
                        var dragged = 0f
                        val threshold = with(density) { 80.dp.toPx() }
                        detectVerticalDragGestures(
                            onDragStart = { dragged = 0f },
                            onDragEnd = {
                                // Swipe up = next, like scrolling down a list.
                                if (dragged <= -threshold) zap.step(+1) else if (dragged >= threshold) zap.step(-1)
                            },
                        ) { _, dy -> dragged += dy }
                    },
                )
                .clickable(remember { MutableInteractionSource() }, indication = null) {
                    if (controlsVisible) controlsVisible = false else poke()
                },
        )

        StatusLayer(ui, controller, onClose, nextEpisode, onNext)

        val bannerChannel = zap?.channel
        AnimatedVisibility(bannerVisible && !controlsVisible && bannerChannel != null, enter = fadeIn(), exit = fadeOut(),
            modifier = Modifier.align(Alignment.BottomStart)) {
            if (bannerChannel != null) ChannelBanner(bannerChannel, onNow = zap.onNow.takeIf { bannerChannel.streamId == ui.request?.id }, guide = zap.guide)
        }

        AnimatedVisibility(controlsVisible, enter = fadeIn(), exit = fadeOut()) {
            Controls(
                ui = ui,
                controller = controller,
                playFocus = playFocus,
                onClose = onClose,
                onInteract = { interaction++ },
                onTracks = { dialog = it },
                engineKind = engineKind,
                nextEpisode = nextEpisode,
                onNext = onNext,
                avOffsetMs = avOffsetMs,
                zap = zap,
            )
        }

        ResumeChip(ui, controller)
    }

    when (dialog) {
        TrackDialog.AUDIO -> TrackPicker("Piste audio", ui.engine.audioTracks, ui.engine.audioTrack, allowOff = false,
            onPick = { controller.chooseAudio(it); dialog = null }, onDismiss = { dialog = null })
        TrackDialog.SUBTITLES -> TrackPicker("Sous-titres", ui.engine.subtitleTracks, ui.engine.subtitleTrack, allowOff = true,
            onPick = { controller.chooseSubtitle(it); dialog = null }, onDismiss = { dialog = null })
        TrackDialog.FORMAT -> TrackPicker("Format de l'image", VideoScale.entries.map { Track(it.ordinal, it.label) },
            ui.engine.scale.ordinal, allowOff = false,
            onPick = { engine.setScale(VideoScale.entries[it]); dialog = null }, onDismiss = { dialog = null })
        TrackDialog.ENGINE -> TrackPicker("Lecteur vidéo", PlayerKind.entries.map { Track(it.ordinal, engineLabel(it)) },
            engineKind.ordinal, allowOff = false,
            onPick = { onSwitchEngine(PlayerKind.entries[it]); dialog = null }, onDismiss = { dialog = null })
        TrackDialog.SYNC -> TrackPicker(
            if (bluetooth) "Synchro son / image (Bluetooth)" else "Synchro son / image",
            AV_OFFSETS.mapIndexed { i, ms -> Track(i, avOffsetLabel(ms)) },
            AV_OFFSETS.indexOf(avOffsetMs).coerceAtLeast(0), allowOff = false,
            onPick = { onAvOffset(AV_OFFSETS[it]); dialog = null }, onDismiss = { dialog = null })
        null -> Unit
    }
}

/** Sync choices, in ms the sound is late (Bluetooth adds ~100–300 ms). */
private val AV_OFFSETS: List<Long> = (-200L..800L step 50).toList()

private fun avOffsetLabel(ms: Long): String = when {
    ms == 0L -> "Aucun décalage"
    ms > 0 -> "Son en retard de $ms ms (image retardée)"
    else -> "Son en avance de ${-ms} ms"
}

internal fun engineLabel(k: PlayerKind): String = when (k) {
    PlayerKind.VLC -> "VLC — lit tous les formats (recommandé)"
    PlayerKind.EXO -> "ExoPlayer — décodeurs du téléphone, HDR"
}

/** Spinner / reconnecting / error / ended, centred over the video. */
@Composable
private fun StatusLayer(ui: PlaybackUi, controller: PlaybackController, onClose: () -> Unit, next: PlayRequest?, onNext: () -> Unit) {
    val e = ui.engine
    val busyText = when {
        ui.phase == Phase.WAITING_CONNECTION -> "Connexion au fournisseur…"
        ui.phase == Phase.RECONNECTING -> "Reconnexion (${ui.reconnectAttempt}/${PlaybackController.MAX_RECONNECTS})…"
        ui.phase == Phase.STARTING || e.state == EngineState.OPENING -> "Ouverture…"
        e.state == EngineState.BUFFERING ->
            if (e.bufferingPercent > 0f) "Mise en mémoire tampon ${e.bufferingPercent.toInt()} %" else "Mise en mémoire tampon…"
        else -> null
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        when {
            ui.phase == Phase.FAILED -> Panel {
                // A channel's replay flag is a promise the provider may not keep for every programme.
                val replay = ui.request?.kind == io.tv2026.android.core.player.PlayKind.REPLAY
                Text(if (replay) "Replay non disponible pour ce programme." else ui.message ?: "Lecture impossible.", color = Color.White)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = controller::retry, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Réessayer") }
                    OutlinedButton(onClick = onClose, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Fermer") }
                }
            }
            ui.phase == Phase.ENDED -> Panel {
                Text("Lecture terminée", color = Color.White)
                // End of an episode: "Épisode suivant" first, focused, so OK goes on.
                val nextFocus = remember { FocusRequester() }
                next?.let { n ->
                    Text(n.subtitle ?: "", color = Color(0xFFCBD5E1), style = MaterialTheme.typography.bodyMedium)
                    LaunchedEffect(n) { runCatching { nextFocus.requestFocus() } }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (next != null) Button(onClick = onNext, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f).focusRequester(nextFocus)) {
                        Icon(Icons.Default.SkipNext, null); Text("Épisode suivant")
                    }
                    OutlinedButton(onClick = controller::retry, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Revoir") }
                    if (next == null) Button(onClick = onClose, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Fermer") }
                    else OutlinedButton(onClick = onClose, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Fermer") }
                }
            }
            busyText != null -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(color = Color.White)
                Text(busyText, color = Color.White, modifier = Modifier.padding(top = 12.dp))
            }
        }
    }
}

@Composable
private fun Panel(content: @Composable () -> Unit) {
    Column(
        Modifier.background(Color(0xCC000000), RoundedCornerShape(12.dp)).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) { content() }
}

@Composable
private fun Controls(
    ui: PlaybackUi,
    controller: PlaybackController,
    playFocus: FocusRequester,
    onClose: () -> Unit,
    onInteract: () -> Unit,
    onTracks: (TrackDialog) -> Unit,
    engineKind: PlayerKind,
    nextEpisode: PlayRequest?,
    onNext: () -> Unit,
    avOffsetMs: Long,
    zap: LiveZap?,
) {
    val e = ui.engine
    val req = ui.request
    val live = req?.isLive == true
    val canSeek = !live && e.seekable && e.durationMs > 0
    Box(Modifier.fillMaxSize()) {
        // Top bar
        Row(
            Modifier.fillMaxWidth().align(Alignment.TopCenter)
                .background(Brush.verticalGradient(listOf(Color(0xCC000000), Color.Transparent)))
                .safeDrawingPadding().padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onClose, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Fermer", tint = Color.White) }
            Column(Modifier.weight(1f)) {
                Text(req?.title ?: "", color = Color.White, style = MaterialTheme.typography.titleMedium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                req?.subtitle?.let {
                    Text(it, color = Color(0xFFCBD5E1), style = MaterialTheme.typography.bodySmall, maxLines = 1)
                }
            }
            if (live) {
                Text("EN DIRECT", color = Color.White, style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.background(Color(0xFFDC2626), RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
            }
        }

        // Centre transport
        Row(Modifier.align(Alignment.Center), horizontalArrangement = Arrangement.spacedBy(32.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (zap != null) {
                IconButton(onClick = { zap.step(-1); onInteract() }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
                    Icon(Icons.Default.SkipPrevious, "Chaîne précédente dans la liste", tint = Color.White, modifier = Modifier.size(40.dp))
                }
            }
            if (canSeek) {
                IconButton(onClick = { controller.seekBy(-10_000); onInteract() }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
                    Icon(Icons.Default.Replay10, "Reculer de 10 s", tint = Color.White, modifier = Modifier.size(40.dp))
                }
            }
            IconButton(
                onClick = { controller.togglePause(); onInteract() },
                modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f).size(72.dp).focusRequester(playFocus),
            ) {
                val playing = e.state == EngineState.PLAYING || e.state == EngineState.BUFFERING
                Icon(if (playing) Icons.Default.Pause else Icons.Default.PlayArrow,
                    if (playing) "Pause" else "Lecture", tint = Color.White, modifier = Modifier.size(56.dp))
            }
            if (canSeek) {
                IconButton(onClick = { controller.seekBy(30_000); onInteract() }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
                    Icon(Icons.Default.Forward30, "Avancer de 30 s", tint = Color.White, modifier = Modifier.size(40.dp))
                }
            }
            if (zap != null) {
                IconButton(onClick = { zap.step(+1); onInteract() }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
                    Icon(Icons.Default.SkipNext, "Chaîne suivante dans la liste", tint = Color.White, modifier = Modifier.size(40.dp))
                }
            }
        }

        // Bottom: seek bar + track / format buttons
        Column(
            Modifier.fillMaxWidth().align(Alignment.BottomCenter)
                .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xCC000000))))
                .safeDrawingPadding().padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            if (canSeek) SeekBar(e.positionMs, e.durationMs, onSeek = { controller.seekTo(it); onInteract() }, onDrag = onInteract)
            // Scrolls when the screen is too narrow (portrait).
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (nextEpisode != null) TextIconButton(Icons.Default.SkipNext, "Épisode suivant") { onNext() }
                if (zap != null && zap.hasPrevious) TextIconButton(Icons.Default.History, "Chaîne précédente") { zap.previous(); onInteract() }
                if (zap?.channel != null) TextIconButton(
                    if (zap.favorite) Icons.Default.Star else Icons.Default.StarBorder,
                    if (zap.favorite) "Retirer des favoris" else "Favori",
                ) { zap.toggleFavorite(); onInteract() }
                TextIconButton(Icons.Default.Audiotrack, "Audio", enabled = e.audioTracks.size > 1) { onTracks(TrackDialog.AUDIO) }
                TextIconButton(Icons.Default.Subtitles, "Sous-titres", enabled = e.subtitleTracks.isNotEmpty()) { onTracks(TrackDialog.SUBTITLES) }
                TextIconButton(Icons.Default.GraphicEq, if (avOffsetMs == 0L) "Synchro" else "Synchro ${if (avOffsetMs > 0) "+" else ""}$avOffsetMs ms") { onTracks(TrackDialog.SYNC) }
                TextIconButton(Icons.Default.AspectRatio, e.scale.label) { onTracks(TrackDialog.FORMAT) }
                TextIconButton(Icons.Default.SmartDisplay, engineKind.label) { onTracks(TrackDialog.ENGINE) }
            }
        }
    }
}

@Composable
private fun SeekBar(positionMs: Long, durationMs: Long, onSeek: (Long) -> Unit, onDrag: () -> Unit) {
    var dragging by remember { mutableStateOf<Float?>(null) }
    // Remote: left/right move a target time (shown live); the seek happens once, on release.
    var keyTarget by remember { mutableStateOf<Long?>(null) }
    // After a seek, keep showing the requested time until the player gets there: otherwise
    // the bar jumps back to the old position for a moment (the visible glitch).
    var landing by remember { mutableStateOf<Long?>(null) }
    LaunchedEffect(positionMs) {
        landing?.let { if (kotlin.math.abs(positionMs - it) < 3_000) landing = null }
    }
    LaunchedEffect(landing) {
        if (landing != null) { delay(4_000); landing = null } // give up if the player never gets there
    }
    fun seek(to: Long) { landing = to; onSeek(to) }
    val shown = dragging ?: keyTarget?.let { it.toFloat() / durationMs }
        ?: landing?.let { it.toFloat() / durationMs } ?: (positionMs.toFloat() / durationMs).coerceIn(0f, 1f)
    Column {
        Slider(
            modifier = Modifier
                .tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(12.dp), 1f)
                .onPreviewKeyEvent { e ->
                    val dir = when (e.key) { Key.DirectionLeft -> -1; Key.DirectionRight -> 1; else -> 0 }
                    if (dir == 0) return@onPreviewKeyEvent false
                    if (e.type == KeyEventType.KeyDown) {
                        // Held key: 10 s, then 30 s, then 2 min per step.
                        val repeat = e.nativeKeyEvent.repeatCount
                        val step = when { repeat < 3 -> 10_000L; repeat < 15 -> 30_000L; else -> 120_000L }
                        keyTarget = ((keyTarget ?: positionMs) + dir * step).coerceIn(0L, durationMs)
                        onDrag()
                    } else if (e.type == KeyEventType.KeyUp) {
                        keyTarget?.let { seek(it) }
                        keyTarget = null
                    }
                    true
                },
            value = shown,
            onValueChange = { dragging = it; onDrag() },
            onValueChangeFinished = { dragging?.let { seek((it * durationMs).toLong()) }; dragging = null },
        )
        Row {
            Text(formatTime((shown * durationMs).toLong()), color = Color.White, style = MaterialTheme.typography.labelMedium)
            Spacer(Modifier.weight(1f))
            Text("-" + formatTime(durationMs - (shown * durationMs).toLong()), color = Color.White,
                style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun TextIconButton(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.tvFocus(RoundedCornerShape(20.dp))) {
        Icon(icon, null, tint = if (enabled) Color.White else Color.Gray)
        Spacer(Modifier.width(6.dp))
        Text(label, color = if (enabled) Color.White else Color.Gray)
    }
}

@Composable
private fun ResumeChip(ui: PlaybackUi, controller: PlaybackController) {
    var visible by remember(ui.resumedFromMs) { mutableStateOf(ui.resumedFromMs > 0) }
    LaunchedEffect(ui.resumedFromMs) { if (ui.resumedFromMs > 0) { delay(8_000); visible = false } }
    if (!visible) return
    Box(Modifier.fillMaxSize().safeDrawingPadding().padding(bottom = 96.dp, start = 16.dp), contentAlignment = Alignment.BottomStart) {
        Row(
            Modifier.background(Color(0xE6111827), RoundedCornerShape(8.dp)).padding(start = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Reprise à ${formatTime(ui.resumedFromMs)}", color = Color.White, style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = { controller.restart(); visible = false }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Recommencer") }
        }
    }
}

@Composable
private fun TrackPicker(
    title: String,
    tracks: List<Track>,
    selected: Int,
    allowOff: Boolean,
    onPick: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    // VLC lists a "Disable" pseudo-track (id -1) for subtitles: show it once, as "Désactivés".
    val options = buildList {
        if (allowOff) add(Track(-1, "Désactivés"))
        addAll(tracks.filter { it.id != -1 })
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Fermer") } },
        title = { Text(title) },
        text = {
            // Opens scrolled to the current choice (one line above it shows there is more).
            val start = options.indexOfFirst { it.id == selected }.coerceAtLeast(1) - 1
            // Only on opening: scrolled away and back, the current line must not take the focus again.
            var arriving by remember { mutableStateOf(true) }
            androidx.compose.foundation.lazy.LazyColumn(state = androidx.compose.foundation.lazy.rememberLazyListState(start)) {
                items(options.size) { i -> val t = options[i]
                    Row(
                        Modifier.fillMaxWidth().tvInitialFocus(t.id == selected && arriving) { arriving = false }.tvFocus(zoom = 1f).selectable(t.id == selected) { onPick(t.id) }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(t.id == selected, onClick = null) // the row handles the click: one focus stop per line
                        Text(t.name)
                    }
                }
            }
        },
    )
}

internal fun formatTime(ms: Long): String {
    val total = (ms.coerceAtLeast(0) / 1000)
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

/** Zapping in the live player: see PlayerViewModel.zapper. */
class LiveZap(
    /** The channel being zapped to, else the one playing. */
    val channel: io.tv2026.android.core.db.LiveStreamEntity?,
    /** On now on the channel playing, from the provider (null: unknown); [guide] comes first. */
    val onNow: String?,
    /** On now and next on the banner's channel, from the local guide. */
    val guide: Pair<io.tv2026.android.core.epg.EpgProgrammeEntity?, io.tv2026.android.core.epg.EpgProgrammeEntity?> = null to null,
    val favorite: Boolean = false,
    val toggleFavorite: () -> Unit = {},
    val hasPrevious: Boolean,
    val step: (Int) -> Unit,
    val previous: () -> Unit,
)

@Composable
private fun ChannelBanner(
    ch: io.tv2026.android.core.db.LiveStreamEntity,
    onNow: String?,
    guide: Pair<io.tv2026.android.core.epg.EpgProgrammeEntity?, io.tv2026.android.core.epg.EpgProgrammeEntity?>,
) {
    val (now, next) = guide
    Row(
        Modifier.safeDrawingPadding().padding(24.dp)
            .background(Color(0xE60F172A), RoundedCornerShape(12.dp)).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (ch.icon != null) coil.compose.AsyncImage(ch.icon, null, Modifier.size(56.dp), contentScale = androidx.compose.ui.layout.ContentScale.Fit)
        Column {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ch.number?.let { Text("$it", color = Color(0xFFFBBF24), style = MaterialTheme.typography.titleLarge) }
                Text(ch.name, color = Color.White, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            (now?.title ?: onNow)?.let { Text("Maintenant : $it", color = Color(0xFFCBD5E1), style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            if (now != null) androidx.compose.material3.LinearProgressIndicator(
                progress = { io.tv2026.android.core.epg.GuideCursor.progress(now, System.currentTimeMillis() / 1000) },
                modifier = Modifier.width(220.dp).padding(vertical = 4.dp),
            )
            next?.let {
                Text(
                    "Ensuite ${io.tv2026.android.ui.live.hhmm(it.start)} : ${it.title}",
                    color = Color(0xFF94A3B8), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
