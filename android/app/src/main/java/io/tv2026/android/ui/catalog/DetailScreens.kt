package io.tv2026.android.ui.catalog

import androidx.compose.ui.focus.focusProperties
import io.tv2026.android.ui.common.tvSelectedChip
import io.tv2026.android.ui.common.tvChipRow
import androidx.compose.material.icons.filled.CheckCircle
import io.tv2026.android.core.data.playRequest
import io.tv2026.android.core.data.episodeAfter
import io.tv2026.android.core.data.episodesInOrder
import androidx.compose.foundation.layout.height
import androidx.compose.ui.focus.focusRequester
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvInitialFocus
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.clickable
import androidx.compose.ui.Alignment
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.download.DownloadKind
import io.tv2026.android.core.download.DownloadRequest
import io.tv2026.android.core.download.DownloadStatus
import io.tv2026.android.ui.downloads.DownloadButton
import io.tv2026.android.ui.downloads.DownloadIconButton
import io.tv2026.android.ui.downloads.rememberDownload
import io.tv2026.android.ui.downloads.rememberEnqueue
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.ui.player.PlayerActivity
import io.tv2026.android.ui.player.formatTime
import io.tv2026.android.core.model.SeriesInfo
import io.tv2026.android.core.model.VodInfo
import io.tv2026.android.ui.common.CenteredMessage
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.formatDuration
import io.tv2026.android.ui.common.userMessage

/** Loading / error / data, for the one-shot detail fetches. */
sealed interface Load<out T> {
    data object Loading : Load<Nothing>
    data class Error(val message: String) : Load<Nothing>
    data class Ready<T>(val data: T) : Load<T>
}

@Composable
private fun <T> rememberLoad(key: Any, fetch: suspend () -> T): Load<T> {
    var state by remember(key) { mutableStateOf<Load<T>>(Load.Loading) }
    LaunchedEffect(key) {
        state = try {
            Load.Ready(fetch())
        } catch (e: Exception) {
            Load.Error(e.userMessage())
        }
    }
    return state
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DetailScaffold(title: String, onBack: () -> Unit, content: @Composable (Modifier) -> Unit) {
    // Nested in the main Scaffold, which already applies the system-bar insets.
    Scaffold(
        contentWindowInsets = WindowInsets(0),
        topBar = {
            TopAppBar(
                title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { IconButton(onClick = onBack, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Retour") } },
                windowInsets = WindowInsets(0),
            )
        },
    ) { padding -> content(Modifier.padding(padding)) }
}

/**
 * Room under the last row (posters "Dans le même esprit"): the list can scroll it fully into
 * view, with the focused poster's zoom and outline, instead of stopping at its bottom edge.
 */
private fun detailPadding(tv: Boolean) =
    androidx.compose.foundation.layout.PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = if (tv) 64.dp else 32.dp)

@Composable
private fun PlayButtons(resumeMs: Long?, onPlay: () -> Unit, seen: Boolean = false, arrival: androidx.compose.runtime.MutableState<Boolean>, download: @Composable () -> Unit) {
    // On TV the remote starts on "Lire": OK right away plays the film.
    val tv = io.tv2026.android.ui.common.LocalTvMode.current
    val playFocus = remember { androidx.compose.ui.focus.FocusRequester() }
    // Once per visit ([arrival] is the page's): scrolled out of sight (long page) and back, it
    // must not take the focus again from where the user is.
    if (tv) androidx.compose.runtime.LaunchedEffect(Unit) { if (!arrival.value) { arrival.value = true; runCatching { playFocus.requestFocus() } } }
    @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    androidx.compose.foundation.layout.FlowRow(
        horizontalArrangement = Arrangement.spacedBy(if (tv) 20.dp else 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Button(onClick = onPlay, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f).focusRequester(playFocus)) {
            Icon(Icons.Default.PlayArrow, null)
            Text(if (resumeMs != null) "Reprendre à ${formatTime(resumeMs)}" else if (seen) "Revoir" else "Lire")
        }
        download()
    }
}

@Composable
fun MovieDetailScreen(streamId: Long, onBack: () -> Unit, onOpenActor: (ActorRef) -> Unit, onOpenTitle: (io.tv2026.android.core.db.CatalogKind, Long) -> Unit = { _, _ -> }) {
    val repo = appContainer().catalog
    val versions by remember(streamId) { repo.vodVersions(streamId) }.collectAsStateWithLifecycle(emptyList())
    // Starts on the copy last watched, else the one that was tapped (the grid filter's preferred).
    var selected by rememberSaveable(streamId) { mutableLongStateOf(streamId) }
    val picked = rememberSaveable(streamId) { androidx.compose.runtime.mutableStateOf(false) }
    RestoreWatchedVersion(io.tv2026.android.core.db.CatalogKind.VOD, versions.map { it.streamId }, picked) { selected = it }
    val load = rememberLoad(selected) { repo.vodInfo(selected) }
    val title = versions.firstOrNull()?.displayName?.takeIf { it.isNotEmpty() } ?: (load as? Load.Ready)?.data?.name ?: ""
    DetailScaffold(title, onBack) { mod ->
        Column(mod.fillMaxSize()) {
            VersionPicker(
                versions.map { VersionOption(it.streamId, it.versionLabel, it.containerExtension, it.name, sourceOf(it.streamId)) },
                selected,
            ) { selected = it; picked.value = true }
            val body = Modifier.weight(1f)
            when (load) {
                Load.Loading -> CenteredMessage("Chargement…", body, loading = true)
                is Load.Error -> CenteredMessage(load.message, body)
                is Load.Ready -> MovieBody(load.data, body, onOpenActor, onOpenTitle)
            }
        }
    }
}

/**
 * One copy of a title, for the picker. [providerName]: the provider's own title for it;
 * [source]: which provider it comes from (null with a single provider).
 */
data class VersionOption(val id: Long, val label: String, val ext: String?, val providerName: String, val source: String? = null)

/** Name of the provider a title comes from, when there are several providers. */
@Composable
internal fun sourceOf(id: Long): String? {
    val providers by appContainer().catalog.providers.collectAsStateWithLifecycle()
    if (providers.size < 2) return null
    val p = io.tv2026.android.core.data.ProviderIds.provider(id)
    return providers.firstOrNull { it.id == p }?.name
}

/**
 * "Version : FR · 4K ▾" — shown only when the provider lists several copies.
 * Each entry also shows the provider's own title, so nothing is hidden by the grouping.
 */
@Composable
fun VersionPicker(options: List<VersionOption>, selected: Long, onSelect: (Long) -> Unit) {
    if (options.size < 2) return
    var open by remember { mutableStateOf(false) }
    fun text(i: Int, o: VersionOption) = listOfNotNull(
        o.label.ifEmpty { "Version ${i + 1}" },
        o.ext?.takeIf { it.isNotBlank() }?.uppercase(),
    ).joinToString(" · ") + (o.source?.let { " — $it" } ?: "")
    val current = options.indexOfFirst { it.id == selected }.coerceAtLeast(0)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text("Version :", style = MaterialTheme.typography.bodyMedium)
        // Takes the remaining width and truncates, so the count always stays visible.
        OutlinedButton(onClick = { open = true }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f).weight(1f, fill = false)) {
            Text(text(current, options[current]), maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false))
            Icon(Icons.Default.ArrowDropDown, null)
        }
        Text("${options.size} disponibles", style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
    if (open) {
        // A full-width dialog rather than a dropdown: long provider titles get room
        // to wrap, and 20+ copies scroll.
        AlertDialog(
            onDismissRequest = { open = false },
            confirmButton = { TextButton(onClick = { open = false }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Fermer") } },
            title = { Text("Choisir la version") },
            text = {
                // Opens scrolled to, and focused on, the current version.
                // Only on opening: scrolled away and back, the current line must not take the focus again.
                var arriving by remember { mutableStateOf(true) }
                LazyColumn(state = androidx.compose.foundation.lazy.rememberLazyListState(current)) {
                    itemsIndexed(options, key = { _, o -> o.id }) { i, o ->
                        val isCurrent = o.id == selected
                        Row(
                            Modifier.fillMaxWidth().tvInitialFocus(isCurrent && arriving) { arriving = false }.tvFocus(zoom = 1f)
                                .clickable { open = false; onSelect(o.id) }
                                .padding(vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(Modifier.width(24.dp)) {
                                if (isCurrent) Icon(Icons.Default.Check, "Version actuelle", tint = MaterialTheme.colorScheme.primary)
                            }
                            Column(Modifier.weight(1f)) {
                                Text(text(i, o), style = MaterialTheme.typography.titleSmall,
                                    color = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                                Text(o.providerName, style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        if (i < options.lastIndex) HorizontalDivider()
                    }
                }
            },
        )
    }
}

@Composable
private fun MovieBody(info: VodInfo, modifier: Modifier, onOpenActor: (ActorRef) -> Unit, onOpenTitle: (io.tv2026.android.core.db.CatalogKind, Long) -> Unit) {
    val context = LocalContext.current
    val progressDao = appContainer().database.progressDao()
    val resume by remember(info.streamId) { progressDao.observe(MediaKind.MOVIE, info.streamId) }.collectAsStateWithLifecycle(null)
    val tv = io.tv2026.android.ui.common.LocalTvMode.current
    // "Lire" takes the focus once per visit of the page (kept across a title opened from here).
    val arrival = rememberSaveable(info.streamId) { mutableStateOf(false) }
    val related = rememberRelated(io.tv2026.android.core.db.CatalogKind.VOD, info.streamId, info.tmdbId)
    // TV: scrolls only enough to show the focused element whole (the default puts it at a third
    // of the height: the posters of the last row were cut at the bottom).
    io.tv2026.android.ui.common.TvKeepFocusedVisible {
    LazyColumn(modifier.fillMaxSize(), contentPadding = detailPadding(tv),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        // TV: the buttons sit beside the poster. Below it, focusing "Lire" made the list
        // scroll (TV pivot scrolling) and pushed the poster off the top of the screen.
        val playRow: @Composable () -> Unit = {
            val dl = rememberDownload(DownloadKind.MOVIE, info.streamId)
            PlayButtons(
                resume?.takeIf { it.resumable }?.positionMs,
                onPlay = { PlayerActivity.start(context, PlayRequest(PlayKind.MOVIE, info.streamId, info.containerExtension, info.name, image = info.posterUrl)) },
                seen = resume?.finished == true,
                arrival = arrival,
            ) {
                DownloadButton(dl) {
                    DownloadRequest(DownloadKind.MOVIE, info.streamId, info.name, info.containerExtension, image = info.posterUrl)
                }
                MyListButton(io.tv2026.android.core.db.CatalogKind.VOD, info.streamId, info.name, info.posterUrl)
                io.tv2026.android.ui.common.OnTvButton { PlayRequest(PlayKind.MOVIE, info.streamId, info.containerExtension, info.name, image = info.posterUrl) }
            }
            if (dl?.status == DownloadStatus.COMPLETED) Meta(listOf("Lecture depuis le fichier téléchargé, sans connexion."))
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Poster(info.posterUrl, Modifier.width(if (tv) 180.dp else 130.dp))
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(info.name, style = MaterialTheme.typography.titleLarge)
                    info.title?.takeIf { it != info.name }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                    Meta(listOfNotNull(info.year?.toString(), formatDuration(info.durationSecs), info.genre))
                    info.rating?.takeIf { it > 0 }?.let { Text("★ %.1f".format(it)) }
                    info.director?.let { Meta(listOf("Réalisation : $it")) }
                    if (tv) {
                        androidx.compose.foundation.layout.Spacer(Modifier.height(12.dp))
                        playRow()
                        info.plot?.let { Text(it, style = MaterialTheme.typography.bodyMedium, maxLines = 6) }
                    }
                }
            }
        }
        if (!tv) item { playRow() }
        if (!tv) info.plot?.let { item { Text(it, style = MaterialTheme.typography.bodyMedium) } }
        item(key = "cast") { CastRow(io.tv2026.android.core.db.CatalogKind.VOD, info.streamId, info.tmdbId, info.cast, onOpenActor) }
        info.trailer?.let { url ->
            item {
                OutlinedButton(onClick = { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) {
                    Text("Bande-annonce")
                }
            }
        }
        // Last: the page is about this film first.
        item(key = "related") { RelatedRow(io.tv2026.android.core.db.CatalogKind.VOD, info.streamId, related, onOpenTitle) }
    }
    }
}

@Composable
fun SeriesDetailScreen(seriesId: Long, onBack: () -> Unit, onOpenActor: (ActorRef) -> Unit, onOpenTitle: (io.tv2026.android.core.db.CatalogKind, Long) -> Unit = { _, _ -> }) {
    val repo = appContainer().catalog
    val versions by remember(seriesId) { repo.seriesVersions(seriesId) }.collectAsStateWithLifecycle(emptyList())
    var selected by rememberSaveable(seriesId) { mutableLongStateOf(seriesId) }
    val picked = rememberSaveable(seriesId) { androidx.compose.runtime.mutableStateOf(false) }
    RestoreWatchedVersion(io.tv2026.android.core.db.CatalogKind.SERIES, versions.map { it.seriesId }, picked) { selected = it }
    val load = rememberLoad(selected) { repo.seriesInfo(selected) }
    val title = versions.firstOrNull()?.displayName?.takeIf { it.isNotEmpty() } ?: (load as? Load.Ready)?.data?.name ?: ""
    DetailScaffold(title, onBack) { mod ->
        Column(mod.fillMaxSize()) {
            VersionPicker(
                versions.map { VersionOption(it.seriesId, it.versionLabel, null, it.name, sourceOf(it.seriesId)) },
                selected,
            ) { selected = it; picked.value = true }
            val body = Modifier.weight(1f)
            when (load) {
                Load.Loading -> CenteredMessage("Chargement…", body, loading = true)
                is Load.Error -> CenteredMessage(load.message, body)
                is Load.Ready -> {
                    // New episodes of this title: by place in the series, so in whichever copy is shown.
                    val unseen by appContainer().newEpisodes.unseen.collectAsStateWithLifecycle(emptyMap())
                    val group = versions.firstOrNull()?.groupKey
                    val fresh = remember(unseen, group) { group?.let { unseen[it] }.orEmpty().mapTo(HashSet()) { it.position } }
                    SeriesBody(load.data, body, onOpenActor, fresh, onOpenTitle)
                }
            }
        }
    }
}

@Composable
private fun SeriesBody(
    info: SeriesInfo, modifier: Modifier, onOpenActor: (ActorRef) -> Unit, newPositions: Set<Int> = emptySet(),
    onOpenTitle: (io.tv2026.android.core.db.CatalogKind, Long) -> Unit = { _, _ -> },
) {
    fun isNew(ep: io.tv2026.android.core.model.Episode) = io.tv2026.android.core.data.NewEpisodes.position(ep) in newPositions
    val context = LocalContext.current
    val progressDao = appContainer().database.progressDao()
    // null until read: the season shown on arrival must not be picked from empty data.
    val progressOrNull by remember(info.seriesId) { progressDao.observeAll(MediaKind.EPISODE) }.collectAsStateWithLifecycle(null)
    // Only real resume points: finished episodes (kept for "en cours") and the next one
    // queued there (not started) are not "in progress".
    val progress = progressOrNull.orEmpty().filter { it.resumable }
    val resumeById = progress.associate { it.mediaId to it }
    val watchedOrNull by remember(info.seriesId) { progressDao.observeWatchedEpisodes(info.seriesId) }.collectAsStateWithLifecycle(null)
    val watched = watchedOrNull.orEmpty()
    val loaded = progressOrNull != null && watchedOrNull != null
    val watchedIds = remember(watched) { watched.mapTo(HashSet()) { it.mediaId } }
    val tv = io.tv2026.android.ui.common.LocalTvMode.current
    // Where to pick up: the episode in progress (latest), else the one after the last watched,
    // else the first. Its season is the one shown on arrival.
    val ordered = remember(info) { info.episodesInOrder() }
    val inProgress = progress.filter { it.parentId == info.seriesId && ordered.any { e -> e.episodeId == it.mediaId } }
        .maxByOrNull { it.updatedAt }
    val target = inProgress?.let { p -> ordered.first { it.episodeId == p.mediaId } }
        ?: watched.firstOrNull()?.let { info.episodeAfter(it.mediaId) }
        ?: ordered.firstOrNull()?.takeIf { watched.isEmpty() }
    var seasonIndex by rememberSaveable(info.seriesId) { mutableIntStateOf(0) }
    var seasonChosen by rememberSaveable(info.seriesId) { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(target?.season, loaded) {
        if (!seasonChosen && loaded && target != null) {
            info.seasons.indexOfFirst { it.seasonNumber == target.season }.takeIf { it >= 0 }?.let { seasonIndex = it }
            seasonChosen = true
        }
    }
    val season = info.seasons.getOrNull(seasonIndex)
    // Episodes the provider sends without a summary: TMDB's (French), when there is a key.
    val c = appContainer()
    val hasKey by c.tmdbKey.hasKey.collectAsStateWithLifecycle()
    val missingPlot = season?.episodes?.any { it.plot.isNullOrBlank() } == true
    val tmdbPlots by androidx.compose.runtime.produceState(emptyMap<Int, String>(), info.seriesId, season?.seasonNumber, hasKey && missingPlot) {
        value = emptyMap()
        if (hasKey && missingPlot && season != null) value = c.cast.episodePlots(info.seriesId, season.seasonNumber)
    }
    val seasonChips = io.tv2026.android.ui.common.rememberTvChipRow()
    // The row opens scrolled to the season shown (one chip before it shows there are more).
    val seasonRow = androidx.compose.foundation.lazy.rememberLazyListState()
    androidx.compose.runtime.LaunchedEffect(seasonChosen) {
        if (seasonChosen) seasonRow.scrollToItem((seasonIndex - 1).coerceAtLeast(0))
    }
    val arrival = rememberSaveable(info.seriesId) { mutableStateOf(false) }
    val related = rememberRelated(io.tv2026.android.core.db.CatalogKind.SERIES, info.seriesId, null)
    val resumeRow: @Composable () -> Unit = {
        target?.let { ep ->
            val left = ordered.size - ordered.indexOf(ep)
            val pos = resumeById[ep.episodeId]?.positionMs
            val label = "S${ep.season} É${ep.episodeNum}"
            val focus = remember { androidx.compose.ui.focus.FocusRequester() }
            // Once per visit (see PlayButtons).
            if (tv) androidx.compose.runtime.LaunchedEffect(Unit) { if (!arrival.value) { arrival.value = true; runCatching { focus.requestFocus() } } }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Button(
                    onClick = { PlayerActivity.start(context, info.playRequest(ep)) },
                    modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f).focusRequester(focus),
                ) {
                    Icon(Icons.Default.PlayArrow, null)
                    Text(
                        when {
                            pos != null -> "Reprendre $label à ${formatTime(pos)}"
                            watched.isNotEmpty() -> "Épisode suivant : $label"
                            else -> "Lire $label"
                        },
                    )
                }
                Meta(listOf(ep.title, if (left > 1) "$left épisodes restants" else "Dernier épisode"))
                io.tv2026.android.ui.common.OnTvButton { info.playRequest(ep) }
            }
        }
    }
    // TV: scrolls only enough to show the focused element whole (the default puts it at a third
    // of the height: the posters of the last row were cut at the bottom).
    io.tv2026.android.ui.common.TvKeepFocusedVisible {
    LazyColumn(modifier.fillMaxSize(), contentPadding = detailPadding(tv),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Poster(info.cover, Modifier.width(130.dp))
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(info.name, style = MaterialTheme.typography.titleLarge)
                    Meta(listOfNotNull(info.year?.toString(), info.genre, "${info.seasons.size} saison(s)"))
                    info.rating?.takeIf { it > 0 }?.let { Text("★ %.1f".format(it)) }
                    // TV: beside the poster (as for films), so focusing it doesn't scroll the page.
                    if (tv) { androidx.compose.foundation.layout.Spacer(Modifier.height(8.dp)); resumeRow() }
                    MyListButton(io.tv2026.android.core.db.CatalogKind.SERIES, info.seriesId, info.name, info.cover)
                }
            }
        }
        if (!tv && target != null) item { resumeRow() }
        info.plot?.let { item { Text(it, style = MaterialTheme.typography.bodyMedium) } }
        item(key = "cast") { CastRow(io.tv2026.android.core.db.CatalogKind.SERIES, info.seriesId, null, info.cast, onOpenActor) }
        if (info.seasons.isEmpty()) {
            item { Meta(listOf("Aucun épisode disponible.")) }
        } else {
            item {
                // TV: room around the chips for the focus outline (the row clips its content).
                LazyRow(
                    Modifier.tvChipRow(seasonChips),
                    state = seasonRow,
                    contentPadding = if (tv) androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 10.dp)
                        else androidx.compose.foundation.layout.PaddingValues(0.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(info.seasons.size) { i ->
                        val hasNew = info.seasons[i].episodes.any(::isNew)
                        FilterChip(i == seasonIndex, { seasonIndex = i }, { Text("Saison ${info.seasons[i].seasonNumber}" + if (hasNew) " · nouveau" else "") }, modifier = Modifier.tvSelectedChip(seasonChips, i == seasonIndex).tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(8.dp), 1.05f))
                    }
                }
            }
            season?.takeIf { it.episodes.isNotEmpty() }?.let { s ->
                item {
                    val enqueue = rememberEnqueue()
                    OutlinedButton(onClick = { s.episodes.forEach { enqueue(episodeRequest(info, it)) } }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) {
                        Icon(Icons.Default.Download, null)
                        Text("Télécharger la saison ${s.seasonNumber} (${s.episodes.size})")
                    }
                }
            }
            items(season?.episodes ?: emptyList(), key = { it.episodeId }) { ep ->
                // The download button sits inside the (focusable) row, so no direction reaches
                // it on its own: right from the episode goes to it, left comes back.
                val rowFocus = remember { androidx.compose.ui.focus.FocusRequester() }
                val downloadFocus = remember { androidx.compose.ui.focus.FocusRequester() }
                Column(
                    Modifier.fillMaxWidth().focusRequester(rowFocus)
                        .focusProperties { right = downloadFocus }
                        .tvFocus(zoom = 1f, selfOnly = true).clickable {
                        PlayerActivity.start(context, info.playRequest(ep))
                    },
                ) {
                    // Being watched again: its progress (bar) rather than the ✓.
                    val seen = ep.episodeId in watchedIds && ep.episodeId !in resumeById
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        // ✓ = watched to the end; ▶ otherwise.
                        if (seen) Icon(Icons.Default.CheckCircle, "Vu", tint = MaterialTheme.colorScheme.primary)
                        else Icon(Icons.Default.PlayArrow, null, tint = MaterialTheme.colorScheme.primary)
                        // Title (and "Nouveau" right after it) take the width: the download button stays in line.
                        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                            Text("${ep.episodeNum}. ${ep.title}", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f, fill = false))
                            if (isNew(ep)) Text(
                                "Nouveau",
                                Modifier.padding(start = 8.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(4.dp))
                                    .background(MaterialTheme.colorScheme.primary).padding(horizontal = 5.dp, vertical = 1.dp),
                                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onPrimary,
                            )
                        }
                        DownloadIconButton(
                            rememberDownload(DownloadKind.EPISODE, ep.episodeId),
                            Modifier.focusRequester(downloadFocus).focusProperties { left = rowFocus },
                        ) {
                            episodeRequest(info, ep)
                        }
                    }
                    Meta(listOfNotNull(
                        formatDuration(ep.durationSecs),
                        ep.containerExtension.uppercase(),
                        resumeById[ep.episodeId]?.let { "reprise à ${formatTime(it.positionMs)}" },
                        if (seen) "vu" else null,
                    ))
                    // How far into the episode: a short bar under "reprise à …".
                    resumeById[ep.episodeId]?.takeIf { it.durationMs > 0 }?.let { p ->
                        androidx.compose.material3.LinearProgressIndicator(
                            progress = { (p.positionMs.toFloat() / p.durationMs).coerceIn(0f, 1f) },
                            modifier = Modifier.padding(top = 2.dp).width(220.dp).height(4.dp),
                            drawStopIndicator = {},
                            gapSize = 0.dp,
                        )
                    }
                    (ep.plot?.takeIf { it.isNotBlank() } ?: tmdbPlots[ep.episodeNum])
                        ?.let { Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis) }
                    HorizontalDivider(Modifier.padding(top = 8.dp))
                }
            }
        }
        // After the episodes: the page is about this series first.
        item(key = "related") { RelatedRow(io.tv2026.android.core.db.CatalogKind.SERIES, info.seriesId, related, onOpenTitle) }
    }
    }
}

private fun episodeRequest(info: SeriesInfo, ep: io.tv2026.android.core.model.Episode) = DownloadRequest(
    kind = DownloadKind.EPISODE, streamId = ep.episodeId, name = "${info.name} S${ep.season}É${ep.episodeNum}",
    containerExtension = ep.containerExtension, image = info.cover, seriesId = info.seriesId,
    seriesName = info.name, season = ep.season, episodeNum = ep.episodeNum, episodeTitle = ep.title,
)

@Composable
private fun Poster(url: String?, modifier: Modifier) {
    Box(modifier.aspectRatio(2f / 3f).clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
        if (url != null) AsyncImage(url, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
    }
}

@Composable
internal fun Meta(parts: List<String>) {
    if (parts.isNotEmpty()) {
        Text(parts.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * Once the title's copies are known: the version last watched (its memory, synced). [picked]:
 * a version already chosen on this page (by hand, or restored) — then nothing changes. Marked
 * only once the lookup is done, so a rotation meanwhile simply looks again.
 */
@Composable
private fun RestoreWatchedVersion(
    kind: io.tv2026.android.core.db.CatalogKind,
    copies: List<Long>,
    picked: androidx.compose.runtime.MutableState<Boolean>,
    onRestore: (Long) -> Unit,
) {
    val choices = appContainer().titleChoices
    androidx.compose.runtime.LaunchedEffect(copies.isNotEmpty()) {
        if (picked.value || copies.isEmpty()) return@LaunchedEffect
        val id = runCatching { choices.latestOf(kind, copies) }.getOrNull()
        if (picked.value) return@LaunchedEffect
        picked.value = true
        id?.let(onRestore)
    }
}
