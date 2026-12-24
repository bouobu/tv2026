package io.tv2026.android.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.verticalScroll
import io.tv2026.android.ui.common.compactHeight
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.runtime.mutableIntStateOf
import io.tv2026.android.ui.common.LocalPageFocus
import io.tv2026.android.ui.common.PageFocus
import androidx.compose.ui.focus.onFocusChanged
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.focusRequester
import android.content.Intent
import android.os.Bundle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import io.tv2026.android.core.download.DownloadService
import kotlinx.coroutines.launch
import androidx.compose.material.icons.filled.Download
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import io.tv2026.android.Tv2026App
import io.tv2026.android.ui.downloads.DownloadsScreen
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import io.tv2026.android.ui.common.LocalTvMode
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.useTvLayout
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.ui.catalog.CatalogScreen
import io.tv2026.android.ui.catalog.MovieDetailScreen
import io.tv2026.android.ui.catalog.SeriesDetailScreen
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.home.HomeScreen
import io.tv2026.android.ui.live.LiveScreen
import io.tv2026.android.ui.settings.SettingsScreen
import io.tv2026.android.ui.theme.Tv2026Theme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        openRequest.value = intent?.getStringExtra(EXTRA_OPEN)
        setContent {
            Tv2026Theme {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize()) {
                    AppRoot(openRequest)
                    io.tv2026.android.ui.live.ReminderBanner()
                }
            }
        }
        checkCatalogUpdates()
    }

    private val openRequest = mutableStateOf<String?>(null)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra(EXTRA_OPEN)?.let { openRequest.value = it }
    }

    /**
     * Automatic catalogue update, checked while this screen is visible: a while after it
     * appears (start, wake from standby, back from the player), then every 30 min — the box
     * often stays on this app for days. Never starts during playback (the player covers it).
     */
    private fun checkCatalogUpdates() {
        val c = (application as Tv2026App).container
        lifecycleScope.launch {
            repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
                kotlinx.coroutines.delay(UPDATE_FIRST_CHECK_MS)
                while (true) {
                    c.updater.updateIfDue(c.settings.autoUpdateHours.value)
                    // The guide, once a day: here rather than at process start, which alarms and
                    // boot also cause (no import in a process nobody looks at).
                    // App scope: the player covering this screen doesn't cancel an import.
                    c.appScope.launch { runCatching { c.guide.refresh(force = false) } }
                    kotlinx.coroutines.delay(UPDATE_CHECK_EVERY_MS)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        // Back in the foreground: downloads held by the system's background limit may resume.
        val c = (application as Tv2026App).container
        c.downloads.releaseHold()
        // The genre lookup stops when the system freezes the app in the background (Samsung
        // does as soon as it leaves the screen): pick it up again.
        if (c.tmdbKey.hasKey.value) c.genres.start()
        lifecycleScope.launch {
            if (c.database.downloadDao().pendingCount() > 0) DownloadService.start(this@MainActivity)
        }
    }

    companion object {
        const val UPDATE_FIRST_CHECK_MS = 15_000L
        const val UPDATE_CHECK_EVERY_MS = 30 * 60_000L
        const val EXTRA_OPEN = "open"
        const val OPEN_DOWNLOADS = "downloads"
    }
}

private enum class Tab(val route: String, val label: String, val icon: ImageVector) {
    HOME("home", "Accueil", Icons.Default.Home),
    MOVIES("movies", "Films", Icons.Default.Movie),
    SERIES("series", "Séries", Icons.Default.VideoLibrary),
    LIVE("live", "Direct", Icons.Default.LiveTv),
    DOWNLOADS("downloads", "Fichiers", Icons.Default.Download),
    SETTINGS("settings", "Réglages", Icons.Default.Settings),
}

@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
@Composable
private fun AppRoot(openRequest: MutableState<String?>) {
    val nav = rememberNavController()
    val open by openRequest
    LaunchedEffect(open) {
        if (open == MainActivity.OPEN_DOWNLOADS) {
            nav.navigate(Tab.DOWNLOADS.route) { launchSingleTop = true }
            openRequest.value = null
        }
    }
    val creds by appContainer().catalog.credentials.collectAsStateWithLifecycle()
    val start = remember0(if (creds.configured) Tab.HOME.route else Tab.SETTINGS.route)
    val backStack by nav.currentBackStackEntryAsState()
    val dest = backStack?.destination
    val onTab = Tab.entries.any { t -> dest?.hierarchy?.any { it.route == t.route } == true }

    val uiMode by appContainer().settings.uiMode.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val tv = remember(uiMode) { useTvLayout(uiMode, context) }
    fun isCurrent(tab: Tab) = dest?.hierarchy?.any { it.route == tab.route } == true
    val currentTab = Tab.entries.firstOrNull { isCurrent(it) }
    // TV: after a tab change, the focus goes into the new page, at its top (the
    // menu item if the page has nothing to focus). Coming back from a detail page
    // keeps the focus where Compose restores it (the poster).
    // TV: entering a page from the menu goes back to where the focus was in it, or to the
    // top of the page (its first focusable element) after a tab change — not to whatever is
    // geometrically nearest the menu item (a field half-way down Réglages…).
    // One per tab: during the transition the old page is still composed and must not be picked.
    val pageFocus = remember { Tab.entries.associateWith { PageFocus() } }
    val tabFocus = remember { Tab.entries.associateWith { FocusRequester() } }
    var lastTab by remember { mutableStateOf<Tab?>(null) }
    /** Menu item holding the focus, if any. */
    var railFocused by remember { mutableStateOf<Tab?>(null) }
    /** Bumped by OK on the tab already shown: go into its page. */
    var enterCurrent by remember { mutableIntStateOf(0) }
    /** Remote keys pressed so far (not state: read by the loop below only). */
    val keys = remember { intArrayOf(0) }
    LaunchedEffect(currentTab, onTab, enterCurrent) {
        val previous = lastTab
        if (onTab) lastTab = currentTab
        val changed = previous != null && previous != currentTab
        if (changed && currentTab != null) pageFocus.getValue(currentTab).disarm()
        if (tv && onTab && currentTab != null && (changed || enterCurrent > 0)) {
            // The page composes, then loads its rows (Accueil: several queries, slow on the
            // box): wait up to 3 s for its first element, as long as the focus is still on
            // this tab in the menu (moving in the menu meanwhile cancels it).
            val page = pageFocus.getValue(currentTab)
            val deadline = System.nanoTime() + 3_000_000_000L
            // A request can go out before the element is placed and do nothing, and the first
            // element can vanish as the rows arrive (Accueil), sending the focus back to the
            // menu: put it back into the page each time — until a key is pressed, so it never
            // fights the user.
            val keysAtStart = keys[0]
            while (System.nanoTime() < deadline && keys[0] == keysAtStart) {
                if (railFocused == currentTab) page.target()?.let { runCatching { it.requestFocus() } }
                androidx.compose.runtime.withFrameNanos { }
            }
        }
    }
    fun goTo(tab: Tab) = nav.navigate(tab.route) {
        popUpTo(nav.graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
    /** Detail page opened from a tab: coming back, the focus returns to the card. */
    fun openDetail(tab: Tab, route: String) { pageFocus.getValue(tab).arm(); nav.navigate(route) }
    @Composable
    fun Page(tab: Tab, content: @Composable () -> Unit) =
        CompositionLocalProvider(LocalPageFocus provides pageFocus.getValue(tab), content = content)
    val host: @Composable (Modifier) -> Unit = { m ->
        // No fade between screens: the side menu (or bottom bar) appears and disappears at once
        // when a detail page opens or closes, so a fade made the menu change before the page did.
        NavHost(
            nav, startDestination = start, modifier = m,
            enterTransition = { androidx.compose.animation.EnterTransition.None },
            exitTransition = { androidx.compose.animation.ExitTransition.None },
            popEnterTransition = { androidx.compose.animation.EnterTransition.None },
            popExitTransition = { androidx.compose.animation.ExitTransition.None },
        ) {
            composable(Tab.HOME.route) { Page(Tab.HOME) {
                HomeScreen(
                    onOpenMovie = { id -> openDetail(Tab.HOME, "movie/$id") },
                    onOpenSeries = { id -> openDetail(Tab.HOME, "show/$id") },
                    onOpenSettings = {
                        nav.navigate(Tab.SETTINGS.route) {
                            popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                            launchSingleTop = true
                            restoreState = true
                        }
                    },
                )
            } }
            composable(Tab.MOVIES.route) { Page(Tab.MOVIES) {
                CatalogScreen(CatalogKind.VOD, onOpenActor = { a -> openDetail(Tab.MOVIES, a.route()) }) { id -> openDetail(Tab.MOVIES, "movie/$id") }
            } }
            composable(Tab.SERIES.route) { Page(Tab.SERIES) {
                CatalogScreen(CatalogKind.SERIES, onOpenActor = { a -> openDetail(Tab.SERIES, a.copy(series = true).route()) }) { id -> openDetail(Tab.SERIES, "show/$id") }
            } }
            composable(Tab.LIVE.route) { Page(Tab.LIVE) { LiveScreen() } }
            composable(Tab.DOWNLOADS.route) { Page(Tab.DOWNLOADS) { DownloadsScreen() } }
            composable(Tab.SETTINGS.route) { Page(Tab.SETTINGS) { SettingsScreen() } }
            composable("movie/{id}", listOf(navArgument("id") { type = NavType.LongType })) {
                MovieDetailScreen(
                    it.arguments!!.getLong("id"), { nav.popBackStack() }, { a -> nav.navigate(a.route()) },
                    onOpenTitle = { kind, id -> nav.navigate(if (kind == CatalogKind.VOD) "movie/$id" else "show/$id") },
                )
            }
            composable("show/{id}", listOf(navArgument("id") { type = NavType.LongType })) {
                SeriesDetailScreen(
                    it.arguments!!.getLong("id"), { nav.popBackStack() }, { a -> nav.navigate(a.route()) },
                    onOpenTitle = { kind, id -> nav.navigate(if (kind == CatalogKind.VOD) "movie/$id" else "show/$id") },
                )
            }
            composable(
                io.tv2026.android.ui.catalog.ActorRef.ROUTE,
                listOf(
                    navArgument("id") { type = NavType.LongType; defaultValue = 0L },
                    navArgument("name") { type = NavType.StringType; defaultValue = "" },
                    navArgument("photo") { type = NavType.StringType; defaultValue = "" },
                    navArgument("series") { type = NavType.BoolType; defaultValue = false },
                ),
            ) {
                val args = it.arguments!!
                val ref = io.tv2026.android.ui.catalog.ActorRef(
                    args.getLong("id").takeIf { id -> id > 0 }, args.getString("name").orEmpty(),
                    args.getString("photo")?.takeIf { p -> p.isNotEmpty() }, args.getBoolean("series"),
                )
                io.tv2026.android.ui.catalog.ActorScreen(
                    ref, onBack = { nav.popBackStack() },
                    onOpenMovie = { id -> nav.navigate("movie/$id") },
                    onOpenSeries = { id -> nav.navigate("show/$id") },
                )
            }
        }
    }

    val view = androidx.compose.ui.platform.LocalView.current
    CompositionLocalProvider(LocalTvMode provides tv) {
        if (tv) {
            // TV: side menu, and margins so the TV's overscan doesn't crop anything.
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Row(
                    Modifier.fillMaxSize()
                        .onPreviewKeyEvent {
                            val e = it.nativeKeyEvent
                            // Safety net: arrow repeats generated by the on-screen keyboard while it
                            // is hidden are a stuck keyboard (see tvTextField), not the user.
                            if (e.flags and android.view.KeyEvent.FLAG_SOFT_KEYBOARD != 0 && e.repeatCount > 0 &&
                                e.keyCode in DPAD_KEYS && !imeShown(view)
                            ) return@onPreviewKeyEvent true
                            if (e.action == android.view.KeyEvent.ACTION_DOWN) keys[0]++
                            false
                        }
                        .padding(horizontal = 32.dp, vertical = 18.dp),
                ) {
                    if (onTab) {
                        NavigationRail(
                            containerColor = MaterialTheme.colorScheme.background,
                            // The menu is left only towards the page.
                            modifier = Modifier.focusProperties {
                                exit = { if (it == FocusDirection.Up || it == FocusDirection.Down || it == FocusDirection.Left) FocusRequester.Cancel else FocusRequester.Default }
                                // Coming from the page, land on the current tab.
                                enter = { currentTab?.let(tabFocus::getValue) ?: FocusRequester.Default }
                            }.focusGroup(),
                        ) {
                            Spacer(Modifier.weight(1f))
                            Tab.entries.forEach { tab ->
                                NavigationRailItem(
                                    selected = isCurrent(tab),
                                    onClick = { if (tab == currentTab) enterCurrent++ else goTo(tab) },
                                    icon = { Icon(tab.icon, null) },
                                    label = { Text(tab.label, maxLines = 1, softWrap = false) },
                                    modifier = Modifier.focusRequester(tabFocus.getValue(tab))
                                        .onFocusChanged { if (it.isFocused) railFocused = tab else if (railFocused == tab) railFocused = null }
                                        .tvFocus(RoundedCornerShape(16.dp), inside = true),
                                )
                            }
                            Spacer(Modifier.weight(1f))
                        }
                    }
                    // From the page, only "left" goes to the menu (not the ends of a list).
                    var pageHasFocus by remember { mutableStateOf(false) }
                    host(
                        Modifier.weight(1f).fillMaxHeight()
                            .onFocusChanged { pageHasFocus = it.hasFocus }
                            .focusProperties {
                                // Block only the arrows: programmatic moves (Back → menu) must still get out.
                                exit = {
                                    if (it == FocusDirection.Up || it == FocusDirection.Down || it == FocusDirection.Right) FocusRequester.Cancel
                                    else FocusRequester.Default
                                }
                                // Same element as when we left (same tab), else the top of the page.
                                // Only for "right" from the menu: when the app itself puts the focus
                                // on an element of the page (a form that just opened…), it goes there.
                                enter = { dir ->
                                    if (dir != FocusDirection.Right) FocusRequester.Default
                                    else currentTab?.let { pageFocus.getValue(it).target() } ?: FocusRequester.Default
                                }
                            }.focusGroup(),
                    )
                    // Back from anywhere in a tab's page (deep in a long grid…) jumps to the
                    // menu; from the menu, Back behaves as usual. Declared after the NavHost so
                    // it takes precedence over its own back handling.
                    BackHandler(enabled = onTab && pageHasFocus && currentTab != null) {
                        runCatching { tabFocus.getValue(currentTab!!).requestFocus() }
                    }
                }
            }
        } else if (onTab && compactHeight()) {
            // Phone in landscape: the tabs on the side, the height left to the page (a bottom
            // bar took a fifth of it: two rows of the guide).
            Scaffold { padding ->
                Row(Modifier.fillMaxSize().padding(padding)) {
                    // The Scaffold already keeps clear of the system bars (insets once, not twice);
                    // six tabs don't fit every phone's height: the rail scrolls, centred when it fits.
                    NavigationRail(windowInsets = androidx.compose.foundation.layout.WindowInsets(0)) {
                        Column(
                            Modifier.fillMaxHeight().verticalScroll(androidx.compose.foundation.rememberScrollState()),
                            verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center,
                        ) {
                            Tab.entries.forEach { tab ->
                                NavigationRailItem(
                                    selected = isCurrent(tab),
                                    onClick = { if (tab == currentTab) enterCurrent++ else goTo(tab) },
                                    icon = { Icon(tab.icon, null) },
                                    label = { Text(tab.label, maxLines = 1, softWrap = false) },
                                )
                            }
                        }
                    }
                    host(Modifier.weight(1f).fillMaxHeight())
                }
            }
        } else {
            Scaffold(
                bottomBar = {
                    if (onTab) {
                        NavigationBar {
                            Tab.entries.forEach { tab ->
                                NavigationBarItem(
                                    selected = isCurrent(tab),
                                    onClick = { if (tab == currentTab) enterCurrent++ else goTo(tab) },
                                    icon = { Icon(tab.icon, null) },
                                    label = { Text(tab.label, maxLines = 1, softWrap = false) },
                                )
                            }
                        }
                    }
                },
            ) { padding -> host(Modifier.padding(padding)) }
        }
    }
}

/** The start destination is decided once, on first composition. */
@Composable
private fun remember0(value: String): String = androidx.compose.runtime.remember { value }

private fun imeShown(view: android.view.View): Boolean =
    androidx.core.view.ViewCompat.getRootWindowInsets(view)?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime()) == true

private val DPAD_KEYS = setOf(
    android.view.KeyEvent.KEYCODE_DPAD_LEFT, android.view.KeyEvent.KEYCODE_DPAD_RIGHT,
    android.view.KeyEvent.KEYCODE_DPAD_UP, android.view.KeyEvent.KEYCODE_DPAD_DOWN,
)
