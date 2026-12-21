package io.tv2026.android.ui.home

import androidx.compose.ui.input.key.onPreviewKeyEvent
import io.tv2026.android.ui.common.tvReturnFocus
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import io.tv2026.android.ui.common.LocalTvMode
import io.tv2026.android.ui.common.tvFocus
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import io.tv2026.android.core.data.ContinueItem
import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.ui.catalog.PosterCard
import io.tv2026.android.ui.catalog.PosterItem
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.player.PlayerActivity
import io.tv2026.android.ui.player.formatTime
import kotlinx.coroutines.launch
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import io.tv2026.android.core.data.HomeRepository
import io.tv2026.android.ui.common.factory
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn

/** Accueil: "Ma liste", "Continuer à regarder", then (with a TMDB key) this week's trending titles. */
@Composable
fun HomeScreen(onOpenMovie: (Long) -> Unit, onOpenSeries: (Long) -> Unit, onOpenSettings: () -> Unit) {
    val container = appContainer()
    val home = container.home
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // Kept by the view model while a detail page is open: coming back, the rows are there on
    // the first frame, so the lists restore their scroll and the opened card gets the focus.
    val vm: HomeViewModel = viewModel(factory = factory { HomeViewModel(home, container.newEpisodes, container.myList) })
    val resumeOrNull by vm.resume.collectAsStateWithLifecycle()
    val hasKey by home.hasTmdbKey.collectAsStateWithLifecycle()
    val moviesOrNull by vm.movies.collectAsStateWithLifecycle()
    val showsOrNull by vm.shows.collectAsStateWithLifecycle()
    val myListOrNull by vm.myList.collectAsStateWithLifecycle()
    // At most every 12 h (the repository decides); quiet on failure, Réglages shows errors.
    LaunchedEffect(hasKey) { if (hasKey) home.refreshTrending() }
    val resume = resumeOrNull ?: return
    val movies = moviesOrNull ?: return
    val shows = showsOrNull ?: return
    val myList = myListOrNull ?: return

    val removeFocus = remember { mutableMapOf<String, FocusRequester>() }
    // "Ce soir à la TV": what starts in the next hours on favourite and recent channels.
    val showTonight by container.settings.homeTonight.collectAsStateWithLifecycle()
    val tonight by androidx.compose.runtime.produceState(emptyList<Pair<io.tv2026.android.core.db.LiveStreamEntity, io.tv2026.android.core.epg.EpgProgrammeEntity>>(), showTonight) {
        if (!showTonight) { value = emptyList(); return@produceState }
        while (true) {
            value = runCatching {
                val dao = container.database.liveDao()
                val ids = (dao.favorites().map { it.streamId } + dao.recents().map { it.streamId }).distinct().take(40)
                container.guideReader.tonight(ids.mapNotNull { container.catalog.live(it) }, System.currentTimeMillis() / 1000)
            }.getOrDefault(emptyList())
            kotlinx.coroutines.delay(5 * 60_000)
        }
    }
    var sheet by remember { androidx.compose.runtime.mutableStateOf<Pair<io.tv2026.android.core.db.LiveStreamEntity, io.tv2026.android.core.epg.EpgProgrammeEntity>?>(null) }
    val reminded = io.tv2026.android.ui.live.rememberReminderKeys()
    val remind = io.tv2026.android.ui.live.rememberReminderToggle()
    sheet?.let { (ch, p) ->
        val live = { PlayerActivity.start(context, io.tv2026.android.core.player.PlayRequest(io.tv2026.android.core.player.PlayKind.LIVE, ch.streamId, "ts", ch.name, ch.number?.let { "Chaîne $it" }, image = ch.icon)) }
        io.tv2026.android.ui.live.ProgrammeSheet(
            ch, io.tv2026.android.core.epg.GuideLayout.Slot(p.start, p.stop, p), System.currentTimeMillis() / 1000,
            onWatch = { sheet = null; live() }, onDismiss = { sheet = null },
            onReplay = { prog -> sheet = null; scope.launch { runCatching { container.catalog.replayRequest(ch, prog) }.onSuccess { PlayerActivity.start(context, it) }
                .onFailure { android.widget.Toast.makeText(context, "Replay non disponible pour ce programme.", android.widget.Toast.LENGTH_LONG).show() } } },
            reminded = io.tv2026.android.core.reminder.Reminders.key(ch.streamId, p.start) in reminded,
            onRemind = { prog -> sheet = null; remind(ch, prog) },
        )
    }

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        item(key = "title") { Text("Accueil", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(horizontal = 16.dp)) }

        if (myList.isNotEmpty()) item(key = "my-list") {
            Row("Ma liste") {
                items(myList, key = { "l:${it.entry.kind}:${it.entry.id}" }) { item ->
                    val e = item.entry
                    val key = "l:${e.kind}:${e.id}"
                    ListCard(
                        e.title, e.image,
                        if (e.kind == io.tv2026.android.core.db.CatalogKind.VOD) "Film" else "Série",
                        versions = item.versions,
                        progress = 0f, newEpisodes = 0, playIcon = false,
                        onPlay = { if (e.kind == io.tv2026.android.core.db.CatalogKind.VOD) onOpenMovie(e.id) else onOpenSeries(e.id) },
                        onRemove = {
                            // As in "en cours": the focus moves to the neighbouring card first.
                            val i = myList.indexOf(item)
                            val next = myList.getOrNull(i + 1) ?: myList.getOrNull(i - 1)
                            next?.let { removeFocus["l:${it.entry.kind}:${it.entry.id}"] }?.let { runCatching { it.requestFocus() } }
                            scope.launch { container.myList.remove(e.kind, e.id) }
                        },
                        removeFocus = removeFocus.getOrPut(key) { FocusRequester() },
                        focusKey = key,
                    )
                }
            }
        }

        if (tonight.isNotEmpty()) item(key = "tonight") {
            Row("Ce soir à la TV") {
                items(tonight, key = { (ch, p) -> "t:${ch.streamId}:${p.start}" }) { (ch, p) ->
                    TonightCard(ch, p, reminded = io.tv2026.android.core.reminder.Reminders.key(ch.streamId, p.start) in reminded) { sheet = ch to p }
                }
            }
        }

        val resumeMovies = resume.filter { it.kind == MediaKind.MOVIE }
        val resumeEpisodes = resume.filter { it.kind == MediaKind.EPISODE }
        for ((title, list) in listOf("Films en cours" to resumeMovies, "Séries en cours" to resumeEpisodes)) {
            if (list.isEmpty()) continue
            item(key = title) {
                Row(title) {
                    items(list, key = { "${it.kind}:${it.id}" }) { item ->
                        val key = "${item.kind}:${item.id}"
                        ContinueCard(
                            item,
                            // Opens the page (the exact version watched, "Reprendre" ready, episodes
                            // left…) rather than playing straight away.
                            onPlay = {
                                when {
                                    item.kind == MediaKind.MOVIE -> onOpenMovie(item.id)
                                    item.parentId != null -> onOpenSeries(item.parentId)
                                    else -> PlayerActivity.start(context, item.request())
                                }
                            },
                            onRemove = {
                                // Remote: move to the neighbouring card before this one disappears,
                                // otherwise the focus falls back to the side menu.
                                val i = list.indexOf(item)
                                val next = list.getOrNull(i + 1) ?: list.getOrNull(i - 1)
                                next?.let { removeFocus["${it.kind}:${it.id}"] }?.let { runCatching { it.requestFocus() } }
                                scope.launch { home.removeContinue(item) }
                            },
                            removeFocus = removeFocus.getOrPut(key) { FocusRequester() },
                            focusKey = "c:$key",
                        )
                    }
                }
            }
        }
        if (hasKey && movies.isNotEmpty()) {
            item(key = "trending-movies") {
                Row("Tendances films") {
                    items(movies, key = { it.streamId }) { v ->
                        Box(Modifier.width(posterWidth())) {
                            PosterCard(PosterItem(v.streamId, v.displayName.ifEmpty { v.name }, v.streamIcon, v.rating, v.year, v.versionCount), focusKey = "tm:${v.streamId}") {
                                onOpenMovie(v.streamId)
                            }
                        }
                    }
                }
            }
        }
        if (hasKey && shows.isNotEmpty()) {
            item(key = "trending-series") {
                Row("Tendances séries") {
                    items(shows, key = { it.seriesId }) { s ->
                        Box(Modifier.width(posterWidth())) {
                            PosterCard(PosterItem(s.seriesId, s.displayName.ifEmpty { s.name }, s.cover, s.rating, s.year, s.versionCount), focusKey = "ts:${s.seriesId}") {
                                onOpenSeries(s.seriesId)
                            }
                        }
                    }
                }
            }
        }

        // Explanations for empty rows.
        item(key = "hints") {
            // TV: not left of the cards above, or "left" from a card would land on the button
            // below instead of the side menu.
            Column(Modifier.padding(horizontal = if (LocalTvMode.current) 24.dp else 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (resume.isEmpty()) Hint("Les films et séries commencés apparaîtront ici, pour reprendre où vous en étiez.")
                if (!hasKey) {
                    Hint("Pour voir les films et séries tendance de la semaine, ajoutez une clé TMDB (gratuite) dans les Réglages.")
                    TextButton(onClick = onOpenSettings, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Ouvrir les Réglages") }
                } else if (movies.isEmpty() && shows.isEmpty()) {
                    Hint("Aucune tendance de la semaine trouvée dans votre catalogue. Lancez « Tout mettre à jour » dans les Réglages si ce n'est pas fait.")
                }
            }
        }
    }
}

@Composable
private fun Row(title: String, content: androidx.compose.foundation.lazy.LazyListScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.titleMedium)
        LazyRow(
            contentPadding = if (LocalTvMode.current) PaddingValues(horizontal = 20.dp, vertical = 14.dp) else PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            content = content,
        )
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/**
 * Poster with the progress bar; tap opens its page. Removing (by hand only — finished titles
 * stay): ✕ on the poster (phone), "Retirer" under it (TV), or a long press.
 */
@Composable
private fun ContinueCard(item: ContinueItem, onPlay: () -> Unit, onRemove: () -> Unit, removeFocus: FocusRequester, focusKey: String) =
    ListCard(
        item.title, item.image,
        when {
            item.kind == MediaKind.MOVIE -> if (item.finished) "Vu" else "Reprise à ${formatTime(item.positionMs)}"
            item.finished -> listOfNotNull("Vu", item.subtitle).joinToString(" · ")
            item.upNext -> "À suivre : ${item.subtitle.orEmpty()}"
            else -> item.subtitle.orEmpty()
        },
        item.progress, item.newEpisodes, playIcon = true, onPlay, onRemove, removeFocus, focusKey,
    )

/** A card of the rows with "Retirer": "en cours" and "Ma liste". */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ListCard(
    title: String, image: String?, line: String, progress: Float, newEpisodes: Int, playIcon: Boolean,
    onPlay: () -> Unit, onRemove: () -> Unit, removeFocus: FocusRequester, focusKey: String,
    versions: Int = 1,
) {
    var menu by remember { mutableStateOf(false) }
    val tv = LocalTvMode.current
    // TV: OK resumes, a long OK press opens the menu (Compose doesn't turn a held key into a
    // long click). Both halves of the press are handled here, so clickable never sees them.
    var held by remember { mutableStateOf(false) }
    val remote = if (!tv) Modifier else Modifier.onPreviewKeyEvent { e ->
        if (e.key != Key.DirectionCenter && e.key != Key.Enter && e.key != Key.NumPadEnter) return@onPreviewKeyEvent false
        when (e.type) {
            // A new press resets: when the menu opens, the release goes to the menu, not here.
            KeyEventType.KeyDown -> if (e.nativeKeyEvent.repeatCount == 0) held = false
                else if (!held) { held = true; menu = true }
            KeyEventType.KeyUp -> { if (!held) onPlay(); held = false }
        }
        true
    }
    Column(Modifier.width(posterWidth())) {
    Column(
        Modifier.fillMaxWidth().focusRequester(removeFocus).tvReturnFocus(focusKey).then(remote).tvFocus()
            .combinedClickable(onClick = onPlay, onLongClick = { menu = true }),
    ) {
        Box(
            Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(8.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant),
        ) {
            if (image != null) {
                AsyncImage(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            } else {
                Text(title, Modifier.align(Alignment.TopCenter).padding(8.dp), style = MaterialTheme.typography.labelMedium)
            }
            if (playIcon) Icon(
                Icons.Default.PlayArrow, "Reprendre", tint = Color.White,
                modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(50)).background(Color(0x99000000)).padding(6.dp),
            )
            // Visible remove button (long press does the same). On TV the remote can't reach a
            // button inside the card: "Retirer" sits under it instead.
            if (!tv) IconButton(
                onClick = onRemove,
                modifier = Modifier.align(Alignment.TopEnd).size(36.dp).tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f),
            ) {
                Icon(
                    Icons.Default.Close, "Retirer de la liste", tint = Color.White,
                    modifier = Modifier.clip(RoundedCornerShape(50)).background(Color(0x99000000)).padding(3.dp).size(18.dp),
                )
            }
            if (newEpisodes > 0) io.tv2026.android.ui.catalog.NewEpisodesBadge(newEpisodes, Modifier.align(Alignment.TopStart).padding(4.dp))
            // Same badge as the posters in "Tendance" and the catalogue.
            if (versions > 1) Text(
                "$versions versions",
                Modifier.align(Alignment.BottomStart).padding(4.dp).clip(RoundedCornerShape(4.dp))
                    .background(Color(0xCC000000)).padding(horizontal = 4.dp, vertical = 1.dp),
                style = MaterialTheme.typography.labelSmall, color = Color.White,
            )
            if (progress > 0f) LinearProgressIndicator(
                progress = { progress },
                modifier = Modifier.fillMaxWidth().align(Alignment.BottomCenter),
            )
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Retirer de la liste") }, onClick = { menu = false; onRemove() })
            }
        }
        Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(top = 4.dp))
        Text(
            line,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    // TV: down from the poster lands here; down again goes to the next row.
    if (tv) androidx.compose.material3.TextButton(
        onClick = onRemove,
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 2.dp),
        modifier = Modifier.padding(top = 4.dp).tvFocus(RoundedCornerShape(50), 1.05f),
    ) {
        Icon(Icons.Default.Close, null, Modifier.size(16.dp))
        Text("Retirer", Modifier.padding(start = 4.dp), style = MaterialTheme.typography.labelMedium)
    }
    }
}

@Composable
private fun posterWidth() = if (LocalTvMode.current) 150.dp else 120.dp

/** Null until loaded: the page is drawn once, complete (see [HomeScreen]). */
class HomeViewModel(home: HomeRepository, newEpisodes: io.tv2026.android.core.data.NewEpisodes, myList: io.tv2026.android.core.data.MyList) : ViewModel() {
    val myList: StateFlow<List<io.tv2026.android.core.data.MyListItem>?> = myList.items.stateIn(viewModelScope, SharingStarted.Eagerly, null)
    /** Series with new episodes come first in their row, with a badge. */
    val resume: StateFlow<List<ContinueItem>?> =
        kotlinx.coroutines.flow.combine(home.continueWatching, newEpisodes.unseen) { list, unseen ->
            list.map { c -> c.groupKey?.let { unseen[it] }?.let { c.copy(newEpisodes = it.size) } ?: c }
                .sortedByDescending { it.newEpisodes > 0 }
        }.stateIn(viewModelScope, SharingStarted.Eagerly, null)
    val movies: StateFlow<List<io.tv2026.android.core.db.VodStreamEntity>?> = home.trendingMovies.stateIn(viewModelScope, SharingStarted.Eagerly, null)
    val shows: StateFlow<List<io.tv2026.android.core.db.SeriesEntity>?> = home.trendingSeries.stateIn(viewModelScope, SharingStarted.Eagerly, null)
}

/** A programme of "Ce soir à la TV": channel, time, title. */
@Composable
private fun TonightCard(
    ch: io.tv2026.android.core.db.LiveStreamEntity,
    p: io.tv2026.android.core.epg.EpgProgrammeEntity,
    reminded: Boolean,
    onOpen: () -> Unit,
) {
    val shape = androidx.compose.foundation.shape.RoundedCornerShape(10.dp)
    val now = System.currentTimeMillis() / 1000
    val time = if (p.start <= now) "En cours" else io.tv2026.android.ui.live.hhmm(p.start)
    androidx.compose.material3.Surface(
        shape = shape, color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.width(220.dp).tvFocus(shape, 1.05f).clickable(onClick = onOpen),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            androidx.compose.foundation.layout.Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(28.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(4.dp)).background(MaterialTheme.colorScheme.surface)) {
                    if (ch.icon != null) coil.compose.AsyncImage(ch.icon, null, Modifier.fillMaxSize().padding(2.dp), contentScale = androidx.compose.ui.layout.ContentScale.Fit)
                }
                Text(ch.name, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (reminded) androidx.compose.material3.Icon(Icons.Default.Notifications, "Rappel prévu", Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
            }
            Text(time, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            Text(p.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
        }
    }
}
