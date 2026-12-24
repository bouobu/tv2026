package io.tv2026.android.ui.player

import kotlinx.coroutines.flow.collectLatest
import io.tv2026.android.core.data.memory
import io.tv2026.android.core.player.isBluetoothOutput
import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import io.tv2026.android.core.data.playRequest
import io.tv2026.android.core.data.episodeAfter
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.runtime.mutableStateOf
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewModelScope
import io.tv2026.android.AppContainer
import io.tv2026.android.Tv2026App
import io.tv2026.android.core.player.EngineState
import io.tv2026.android.core.download.DownloadKind
import io.tv2026.android.core.player.Phase
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.player.PlaybackController
import io.tv2026.android.core.player.ExoPlayerEngine
import io.tv2026.android.core.player.PlayerKind
import io.tv2026.android.core.player.SwitchableEngine
import io.tv2026.android.core.player.VlcPlayerEngine
import io.tv2026.android.ui.common.factory
import io.tv2026.android.ui.theme.Tv2026Theme
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class PlayerViewModel(private val container: AppContainer, context: Context) : ViewModel() {
    private val settings = container.settings
    val engine = SwitchableEngine(settings.player.value, viewModelScope) { kind ->
        when (kind) {
            PlayerKind.VLC -> VlcPlayerEngine(context)
            PlayerKind.EXO -> ExoPlayerEngine(context)
        }
    }
    val controller = PlaybackController(
        engine = engine,
        locks = container.connectionLocks,
        progress = container.playbackProgress,
        // A finished download plays from disk (offline, no provider connection).
        resolveUrl = { req ->
            val local = when (req.kind) {
                PlayKind.MOVIE -> container.downloads.localFile(DownloadKind.MOVIE, req.id)
                PlayKind.EPISODE -> container.downloads.localFile(DownloadKind.EPISODE, req.id)
                PlayKind.LIVE, PlayKind.REPLAY -> null
            }
            local?.let { android.net.Uri.fromFile(it).toString() } ?: container.catalog.mediaUrl(req)
        },
        scope = viewModelScope,
        persistScope = container.appScope,
        titles = container.titleChoices.memory { kind, id ->
            if (kind == io.tv2026.android.core.db.CatalogKind.SERIES) container.database.catalogDao().seriesCopyIds(id)
            else container.database.catalogDao().vodCopyIds(id)
        },
    )

    /**
     * The episode after the one playing (next in the season, else first of the next season),
     * for the "Épisode suivant" button; null for films, the last episode, or offline.
     */
    val nextEpisode = kotlinx.coroutines.flow.MutableStateFlow<PlayRequest?>(null)

    init {
        viewModelScope.launch {
            // Latest only: a slow answer for the channel just left must not hold up, or land in,
            // the banner of the one now playing.
            controller.state.map { it.request }.distinctUntilChanged().collectLatest { req ->
                if (req?.isLive == true) {
                    runCatching { container.liveChannels.recordWatched(req.id) }
                    onNow.value = null
                    onNow.value = runCatching { container.catalog.shortEpg(req.id).firstOrNull()?.title }.getOrNull()
                }
                nextEpisode.value = null
                val seriesId = req?.parentId?.takeIf { req.kind == PlayKind.EPISODE } ?: return@collectLatest
                nextEpisode.value = runCatching {
                    val info = container.catalog.seriesInfo(seriesId)
                    info.episodeAfter(req.id)?.let(info::playRequest)
                }.getOrNull()
            }
        }
    }

    fun playNext() { nextEpisode.value?.let(controller::openNext) }

    // ---- Live: zapping through the list the channel was opened from, "Récentes".

    val zapper = io.tv2026.android.core.player.Zapper(viewModelScope, open = ::openChannel)
    /** Whether Up/Down zap (a live channel opened from a list). */
    val zapping = kotlinx.coroutines.flow.MutableStateFlow(false)
    /** The channel the banner shows: the one being zapped to, else the one playing. */
    val bannerChannel = zapper.target
        .map { id -> id?.let { container.catalog.live(it) } }
        .stateIn(viewModelScope, kotlinx.coroutines.flow.SharingStarted.Eagerly, null)
    /** What is on now on the channel playing (provider's guide), for the banner. */
    val onNow = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

    /** The channel shown in the banner: what is on (local guide) and what follows. */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val bannerGuide = bannerChannel
        .mapLatest { ch ->
            if (ch == null) return@mapLatest null to null
            val now = System.currentTimeMillis() / 1000
            runCatching { io.tv2026.android.core.epg.GuideLayout.nowAndNext(container.guideReader.row(ch, now - 6 * 3_600, now + 12 * 3_600), now) }
                .getOrDefault(null to null)
        }
        .stateIn(viewModelScope, kotlinx.coroutines.flow.SharingStarted.Eagerly, null to null)
    val favorites = container.liveChannels.favoriteIds
        .map { it.toSet() }
        .stateIn(viewModelScope, kotlinx.coroutines.flow.SharingStarted.Eagerly, emptySet())

    fun toggleFavorite(id: Long) { viewModelScope.launch { runCatching { container.liveChannels.toggleFavorite(id) } } }

    fun startZapping(req: PlayRequest, list: io.tv2026.android.core.data.LiveList?) {
        zapping.value = false
        // At once, not after the lookups below: a zap waiting would open over [req].
        zapper.stop()
        if (!req.isLive) return
        viewModelScope.launch {
            // Opened from elsewhere (a reminder, "Ce soir"): its favourites, else its provider.
            val l = list ?: io.tv2026.android.core.data.LiveList.around(
                req.id, favorite = runCatching { container.liveChannels.favoriteIds.first().contains(req.id) }.getOrDefault(false),
            )
            val ids = runCatching { container.catalog.liveIds(l) }.getOrDefault(emptyList())
            zapper.start(io.tv2026.android.core.player.ChannelRing(ids), req.id)
            zapping.value = ids.size > 1
        }
    }

    private fun openChannel(id: Long) {
        viewModelScope.launch {
            val ch = container.catalog.live(id) ?: return@launch
            controller.open(PlayRequest(PlayKind.LIVE, id, "ts", ch.name, ch.number?.let { "Chaîne $it" }, image = ch.icon))
        }
    }

    /** Sound / picture sync for the current output (Bluetooth or not), in ms the sound is late. */
    val avOffsetMs = kotlinx.coroutines.flow.MutableStateFlow(0L)
    val bluetooth = kotlinx.coroutines.flow.MutableStateFlow(false)
    private val appContext = context.applicationContext

    private fun applyRoute() {
        val bt = isBluetoothOutput(appContext)
        bluetooth.value = bt
        avOffsetMs.value = settings.avOffsetMs(bt)
        engine.setAvOffset(avOffsetMs.value)
    }

    fun setAvOffset(ms: Long) {
        settings.setAvOffsetMs(bluetooth.value, ms)
        avOffsetMs.value = ms
        engine.setAvOffset(ms)
    }

    // The sound bar connected / disconnected while playing: switch to that output's setting.
    private val routeCallback = object : android.media.AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out android.media.AudioDeviceInfo>) = applyRoute()
        override fun onAudioDevicesRemoved(removed: Array<out android.media.AudioDeviceInfo>) = applyRoute()
    }

    init {
        applyRoute()
        appContext.getSystemService(android.media.AudioManager::class.java)
            ?.registerAudioDeviceCallback(routeCallback, android.os.Handler(android.os.Looper.getMainLooper()))
    }

    /** Switches VLC ↔ ExoPlayer now, resuming at the same position; remembered as the default. */
    fun switchEngine(kind: PlayerKind) {
        settings.setPlayer(kind)
        if (engine.switchTo(kind)) controller.reload()
    }

    override fun onCleared() {
        appContext.getSystemService(android.media.AudioManager::class.java)?.unregisterAudioDeviceCallback(routeCallback)
        controller.close()
        engine.release()
    }
}

/**
 * Fullscreen player. Own task (see manifest) so picture-in-picture behaves:
 * Home while playing → PiP; opening another title while in PiP replaces it.
 */
class PlayerActivity : ComponentActivity() {
    private val vm: PlayerViewModel by viewModels {
        val container = (application as Tv2026App).container
        factory { PlayerViewModel(container, applicationContext) }
    }
    private val inPip = mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        setContent {
            Tv2026Theme {
                val next by vm.nextEpisode.collectAsState()
                // Same TV / phone choice as the main screen (pick lists open on the current choice…).
                val uiMode by (application as Tv2026App).container.settings.uiMode.collectAsState()
                val tv = androidx.compose.runtime.remember(uiMode) { io.tv2026.android.ui.common.useTvLayout(uiMode, this) }
                androidx.compose.runtime.CompositionLocalProvider(io.tv2026.android.ui.common.LocalTvMode provides tv) {
                PlayerScreen(
                    vm.engine, vm.controller, inPip = inPip.value, onClose = ::finish, onSwitchEngine = vm::switchEngine,
                    nextEpisode = next, onNext = vm::playNext,
                    avOffsetMs = vm.avOffsetMs.collectAsState().value, bluetooth = vm.bluetooth.collectAsState().value,
                    onAvOffset = vm::setAvOffset,
                    zap = if (vm.zapping.collectAsState().value) LiveZap(
                        channel = vm.bannerChannel.collectAsState().value,
                        onNow = vm.onNow.collectAsState().value,
                        guide = vm.bannerGuide.collectAsState().value,
                        favorite = vm.bannerChannel.collectAsState().value?.streamId?.let { it in vm.favorites.collectAsState().value } ?: false,
                        toggleFavorite = { vm.bannerChannel.value?.let { vm.toggleFavorite(it.streamId) } },
                        hasPrevious = vm.zapper.hasPrevious.collectAsState().value,
                        step = vm.zapper::step,
                        previous = vm.zapper::previous,
                    ) else null,
                )
                io.tv2026.android.ui.live.ReminderBanner()
                }
            }
        }
        if (savedInstanceState == null) intent.toPlayRequest()?.let { open(it, intent) } ?: finish()
        // Keep the auto-enter PiP flag in step with the playback state.
        if (hasPip) {
            lifecycleScope.launch {
                vm.controller.state
                    .map { pipWanted() }
                    .distinctUntilChanged()
                    .collect { runCatching { setPictureInPictureParams(pipParams()) } }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.toPlayRequest()?.let { open(it, intent) }
    }

    private fun open(req: PlayRequest, intent: Intent) {
        vm.controller.open(req)
        vm.startZapping(req, intent.toLiveList())
    }

    /** PiP makes sense while something is (or is about to be) on screen. */
    private fun pipWanted(): Boolean {
        val ui = vm.controller.state.value
        return ui.request != null && ui.phase != Phase.FAILED && ui.phase != Phase.ENDED &&
            ui.engine.state != EngineState.PAUSED
    }

    private fun pipParams(): PictureInPictureParams =
        PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).apply {
            // Android 12+: the system enters PiP by itself on Home / gesture navigation.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setAutoEnterEnabled(pipWanted())
        }.build()

    private val hasPip by lazy { packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        // Before Android 12 (no auto-enter), enter PiP manually.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && hasPip && pipWanted()) {
            runCatching { enterPictureInPictureMode(pipParams()) }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip.value = isInPictureInPictureMode
    }

    override fun onStop() {
        super.onStop()
        // Not in PiP (screen off, PiP window dismissed, app switched): a paused
        // live stream is useless and would hold the single provider connection,
        // so close it; VOD just pauses and keeps its position.
        if (!isInPictureInPictureMode) {
            if (vm.controller.state.value.request?.isLive == true) finish() else vm.controller.pause()
        }
    }

    /** Hardware media keys (Bluetooth headsets, TV remotes). D-pad is handled in Compose. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val c = vm.controller
        when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> c.togglePause()
            KeyEvent.KEYCODE_MEDIA_PLAY -> c.play()
            KeyEvent.KEYCODE_MEDIA_PAUSE -> c.pause()
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> c.seekBy(30_000)
            KeyEvent.KEYCODE_MEDIA_REWIND -> c.seekBy(-10_000)
            KeyEvent.KEYCODE_MEDIA_STOP -> finish()
            // Remotes with channel keys: channel up = next in the list.
            KeyEvent.KEYCODE_CHANNEL_UP -> if (vm.zapping.value) vm.zapper.step(+1) else return super.onKeyDown(keyCode, event)
            KeyEvent.KEYCODE_CHANNEL_DOWN -> if (vm.zapping.value) vm.zapper.step(-1) else return super.onKeyDown(keyCode, event)
            KeyEvent.KEYCODE_LAST_CHANNEL -> if (vm.zapping.value) vm.zapper.previous() else return super.onKeyDown(keyCode, event)
            else -> return super.onKeyDown(keyCode, event)
        }
        return true
    }

    companion object {
        private const val X_KIND = "kind"
        private const val X_ID = "id"
        private const val X_EXT = "ext"
        private const val X_TITLE = "title"
        private const val X_SUBTITLE = "subtitle"
        private const val X_PARENT = "parent"
        private const val X_IMAGE = "image"
        private const val X_REPLAY_START = "replay_start"
        private const val X_START_TEXT = "start_text"
        private const val X_DURATION = "duration_min"
        private const val X_LIST = "list"
        private const val X_LIST_PROVIDER = "list_provider"
        private const val X_LIST_CATEGORY = "list_category"
        private const val X_LIST_SPECIAL = "list_special"
        private const val X_LIST_SEARCH = "list_search"

        /** [list]: for a live channel, the list it was opened from (Up/Down zap through it). */
        fun start(context: Context, req: PlayRequest, list: io.tv2026.android.core.data.LiveList? = null) {
            context.startActivity(
                intent(context, req, list)
                    // From another device (Sur la TV): started by the app, not a screen.
                    .apply { if (context !is android.app.Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) },
            )
        }

        /** The intent playing [req] (also for a reminder's notification). */
        fun intent(context: Context, req: PlayRequest, list: io.tv2026.android.core.data.LiveList? = null): Intent =
                Intent(context, PlayerActivity::class.java)
                    .putExtra(X_KIND, req.kind.name)
                    .putExtra(X_ID, req.id)
                    .putExtra(X_EXT, req.ext)
                    .putExtra(X_TITLE, req.title)
                    .putExtra(X_SUBTITLE, req.subtitle)
                    .putExtra(X_PARENT, req.parentId ?: -1L)
                    .putExtra(X_IMAGE, req.image)
                    .putExtra(X_REPLAY_START, req.replayStart ?: -1L)
                    .putExtra(X_START_TEXT, req.startText)
                    .putExtra(X_DURATION, req.durationMin ?: -1)
                    .apply {
                        if (list != null) {
                            putExtra(X_LIST, true)
                            putExtra(X_LIST_PROVIDER, list.provider ?: -1)
                            putExtra(X_LIST_CATEGORY, list.category)
                            putExtra(X_LIST_SPECIAL, list.special?.name)
                            putExtra(X_LIST_SEARCH, list.search)
                        }
                    }

        private fun Intent.toLiveList(): io.tv2026.android.core.data.LiveList? {
            if (!getBooleanExtra(X_LIST, false)) return null
            return io.tv2026.android.core.data.LiveList(
                provider = getIntExtra(X_LIST_PROVIDER, -1).takeIf { it >= 0 },
                category = getStringExtra(X_LIST_CATEGORY),
                special = getStringExtra(X_LIST_SPECIAL)?.let { runCatching { io.tv2026.android.core.data.LiveSpecial.valueOf(it) }.getOrNull() },
                search = getStringExtra(X_LIST_SEARCH) ?: "",
            )
        }

        private fun Intent.toPlayRequest(): PlayRequest? {
            val kind = getStringExtra(X_KIND)?.let { runCatching { PlayKind.valueOf(it) }.getOrNull() } ?: return null
            val id = getLongExtra(X_ID, -1).takeIf { it >= 0 } ?: return null
            return PlayRequest(
                kind, id, getStringExtra(X_EXT) ?: "", getStringExtra(X_TITLE) ?: "", getStringExtra(X_SUBTITLE),
                parentId = getLongExtra(X_PARENT, -1).takeIf { it >= 0 },
                image = getStringExtra(X_IMAGE),
                replayStart = getLongExtra(X_REPLAY_START, -1).takeIf { it >= 0 },
                startText = getStringExtra(X_START_TEXT),
                durationMin = getIntExtra(X_DURATION, -1).takeIf { it > 0 },
            )
        }
    }
}

