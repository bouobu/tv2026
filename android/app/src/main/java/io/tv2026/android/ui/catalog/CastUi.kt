package io.tv2026.android.ui.catalog

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.foundation.focusGroup
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import io.tv2026.android.core.data.CastRepository
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.ui.common.CenteredMessage
import io.tv2026.android.ui.common.LocalTvMode
import io.tv2026.android.ui.common.TvKeepFocusedVisible
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvInitialFocus
import io.tv2026.android.ui.common.tvReturnFocus
import io.tv2026.android.ui.common.tvGridItem
import io.tv2026.android.ui.common.userMessage

/** What the actor page needs: TMDB id when known, else it is found by name. */
data class ActorRef(
    val id: Long?, val name: String, val photo: String?,
    /** Opened from a series (page or search): the page starts on its "Séries" tab. */
    val series: Boolean = false,
) {
    fun route(): String =
        "person?id=${id ?: 0}&name=${Uri.encode(name)}&photo=${Uri.encode(photo.orEmpty())}&series=$series"

    companion object {
        const val ROUTE = "person?id={id}&name={name}&photo={photo}&series={series}"
    }
}

/**
 * "Distribution": the title's actors with their photos (TMDB). Without a TMDB key, the
 * provider's cast text as before ("Avec : …"), since an actor's titles can't be found.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
@Composable
fun CastRow(kind: CatalogKind, id: Long, providerTmdb: Long?, providerCast: String?, onOpenActor: (ActorRef) -> Unit) {
    val c = appContainer()
    val hasKey by c.tmdbKey.hasKey.collectAsStateWithLifecycle()
    if (!hasKey) {
        providerCast?.takeIf { it.isNotBlank() }?.let { Meta(listOf("Avec : $it")) }
        return
    }
    var actors by remember(kind, id) { mutableStateOf(c.cast.castCached(kind, id)) }
    LaunchedEffect(kind, id) { if (actors == null) actors = c.cast.cast(kind, id, providerTmdb, providerCast) }
    val list = actors?.takeIf { it.isNotEmpty() } ?: return
    // Back from an actor's page: the focus returns to that actor, not to "Lire".
    var opened by rememberSaveable(kind, id) { mutableStateOf<String?>(null) }
    val tv = LocalTvMode.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Distribution", style = MaterialTheme.typography.titleMedium)
        // TV: coming into the row (down from "Lire"…) lands on the actor last focused in it, or
        // the first — not on whichever card happens to sit below the button.
        val requesters = remember(list) { HashMap<String, FocusRequester>() }
        val placed = remember(list) { HashSet<String>() }
        var last by remember(list) { mutableStateOf<String?>(null) }
        LazyRow(
            modifier = Modifier.focusProperties {
                enter = {
                    val k = last?.takeIf { it in placed } ?: list.map(::keyOf).firstOrNull { it in placed }
                    k?.let(requesters::get) ?: FocusRequester.Default
                }
            }.focusGroup(),
            contentPadding = if (tv) PaddingValues(horizontal = 8.dp, vertical = 10.dp) else PaddingValues(0.dp),
            horizontalArrangement = Arrangement.spacedBy(if (tv) 16.dp else 12.dp),
        ) {
            items(list, key = ::keyOf) { a ->
                val key = keyOf(a)
                val me = requesters.getOrPut(key) { FocusRequester() }
                DisposableEffect(key) { placed += key; onDispose { placed -= key } }
                ActorCard(a, Modifier.focusRequester(me).onFocusChanged { if (it.hasFocus) last = key }.tvInitialFocus(opened == key) { opened = null }) {
                    opened = key
                    onOpenActor(ActorRef(a.id, a.name, a.photo, series = kind == CatalogKind.SERIES))
                }
            }
        }
    }
}

/**
 * Films / Séries search: the actors whose name matches (TMDB), above the titles. Their titles
 * can't be searched in the catalogue itself: the provider sends the cast only film by film.
 */
@Composable
fun SearchActorsRow(actors: List<CastRepository.Actor>, onOpenActor: (ActorRef) -> Unit) {
    if (actors.isEmpty()) return
    val tv = LocalTvMode.current
    Column(Modifier.padding(horizontal = if (tv) 24.dp else 16.dp)) {
        Text("Acteurs", style = MaterialTheme.typography.titleSmall)
        LazyRow(
            contentPadding = if (tv) PaddingValues(horizontal = 4.dp, vertical = 10.dp) else PaddingValues(vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(if (tv) 16.dp else 12.dp),
        ) {
            items(actors, key = ::keyOf) { a ->
                // Back from the actor's page: the focus returns to this card.
                ActorCard(a, Modifier.tvReturnFocus("actor:${keyOf(a)}"), small = true) { onOpenActor(ActorRef(a.id, a.name, a.photo)) }
            }
        }
    }
}

private fun keyOf(a: CastRepository.Actor) = a.id?.toString() ?: "n:${a.name}"

@Composable
private fun ActorCard(a: CastRepository.Actor, modifier: Modifier, small: Boolean = false, onClick: () -> Unit) {
    val tv = LocalTvMode.current
    val size = when { small && tv -> 72.dp; small -> 56.dp; tv -> 96.dp; else -> 72.dp }
    Column(
        modifier.width(size + 16.dp).tvFocus(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        ActorPhoto(a.photo, size)
        Text(a.name, maxLines = 2, minLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
            style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(top = 4.dp))
        Text(a.role.orEmpty(), maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun ActorPhoto(url: String?, size: androidx.compose.ui.unit.Dp) {
    Box(
        Modifier.size(size).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant),
        contentAlignment = Alignment.Center,
    ) {
        Icon(Icons.Default.Person, null, Modifier.size(size / 2), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        if (url != null) AsyncImage(url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
    }
}

/** An actor's page: the films and series of the catalogue they play in. */
@Composable
fun ActorScreen(ref: ActorRef, onBack: () -> Unit, onOpenMovie: (Long) -> Unit, onOpenSeries: (Long) -> Unit) {
    val cast = appContainer().cast
    val load = rememberLoadSaving(ref) {
        val actor = ref.id?.let { ref } ?: cast.findActor(ref.name)?.let { ActorRef(it.id, it.name, it.photo ?: ref.photo, ref.series) }
            ?: throw NoSuchElementException("« ${ref.name} » est introuvable sur TMDB.")
        actor to (cast.titlesWith(actor.id!!) ?: throw NoSuchElementException("Filmographie introuvable sur TMDB."))
    }
    // Kept across a visit to a title's page: same tab, same scroll, focus back on that poster.
    val movieGrid = rememberLazyGridState()
    val showGrid = rememberLazyGridState()
    // TV: up / down go exactly one row (as in Films / Séries).
    val movieFocus = io.tv2026.android.ui.common.rememberTvGridFocus()
    val showFocus = io.tv2026.android.ui.common.rememberTvGridFocus()
    var opened by rememberSaveable(ref) { mutableStateOf<String?>(null) }
    /** null until chosen: films, unless the actor has none here. */
    var seriesTab by rememberSaveable(ref) { mutableStateOf<Boolean?>(null) }
    // Arriving: the focus goes to the first poster. Not after a tab change (it stays on the tab).
    var autoFocus by remember(ref) { mutableStateOf(true) }
    val tv = LocalTvMode.current
    DetailScaffold(ref.name, onBack) { mod ->
        when (load) {
            Load.Loading -> CenteredMessage("Recherche des films et séries…", mod.fillMaxSize(), loading = true)
            is Load.Error -> CenteredMessage(load.message, mod.fillMaxSize())
            is Load.Ready -> {
                val (actor, titles) = load.data
                val movies = titles.movies.map { PosterItem(it.streamId, it.displayName.ifEmpty { it.name }, it.streamIcon, it.rating, it.year, it.versionCount) }
                val shows = titles.shows.map { PosterItem(it.seriesId, it.displayName.ifEmpty { it.name }, it.cover, it.rating, it.year, it.versionCount) }
                val series = seriesTab ?: (movies.isEmpty() || (ref.series && shows.isNotEmpty()))
                val (prefix, items) = if (series) "s" to shows else "m" to movies
                val focusOn = opened ?: items.firstOrNull()?.let { "$prefix:${it.id}" }?.takeIf { autoFocus }
                Column(mod.fillMaxSize()) {
                    // Fixed above the grid: the tabs stay at hand however far the list goes.
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = if (tv) 24.dp else 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        ActorPhoto(actor.photo, if (tv) 80.dp else 64.dp)
                        Column(Modifier.weight(1f)) {
                            Text(actor.name, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Meta(listOf(countLabel(movies.size, shows.size)))
                        }
                    }
                    if (movies.isNotEmpty() && shows.isNotEmpty()) Row(
                        Modifier.padding(horizontal = if (tv) 24.dp else 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        listOf(false to "Films (${movies.size})", true to "Séries (${shows.size})").forEach { (isSeries, label) ->
                            FilterChip(
                                selected = series == isSeries,
                                onClick = { if (series != isSeries) { autoFocus = false; seriesTab = isSeries } },
                                label = { Text(label) },
                                modifier = Modifier.tvFocus(RoundedCornerShape(8.dp), 1.05f),
                            )
                        }
                    }
                    androidx.compose.runtime.key(series) {
                        TvKeepFocusedVisible {
                            LazyVerticalGrid(
                                state = if (series) showGrid else movieGrid,
                                columns = GridCells.Adaptive(minSize = if (tv) 130.dp else 110.dp),
                                contentPadding = if (tv) PaddingValues(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 48.dp) else PaddingValues(12.dp),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                                modifier = Modifier.fillMaxSize(),
                            ) {
                                val state = if (series) showGrid else movieGrid
                                val gridFocus = if (series) showFocus else movieFocus
                                items(items.size, key = { "$prefix:${items[it].id}" }) { i ->
                                    val p = items[i]
                                    val key = "$prefix:${p.id}"
                                    Box(Modifier.tvGridItem(i, state, gridFocus).tvInitialFocus(focusOn == key) { opened = null; autoFocus = false }) {
                                        PosterCard(p, focusKey = key) {
                                            opened = key
                                            if (series) onOpenSeries(p.id) else onOpenMovie(p.id)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun countLabel(movies: Int, shows: Int): String = when {
    movies == 0 && shows == 0 -> "Aucun film ni série avec cet acteur dans votre catalogue."
    else -> listOfNotNull(
        movies.takeIf { it > 0 }?.let { if (it == 1) "1 film" else "$it films" },
        shows.takeIf { it > 0 }?.let { if (it == 1) "1 série" else "$it séries" },
    ).joinToString(" · ") + " dans votre catalogue"
}

/** Like the detail pages' loader, keyed by the actor. */
@Composable
private fun <T> rememberLoadSaving(key: Any, fetch: suspend () -> T): Load<T> {
    var state by remember(key) { mutableStateOf<Load<T>>(Load.Loading) }
    LaunchedEffect(key) {
        state = try { Load.Ready(fetch()) } catch (e: Exception) { Load.Error(e.message?.takeIf { e is NoSuchElementException } ?: e.userMessage()) }
    }
    return state
}

/**
 * "Dans le même esprit": titles of the catalogue like this one (TMDB recommendations, else
 * its provider category), under Distribution. Loaded after the page, like the cast; hidden
 * when there is none.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
@Composable
fun RelatedRow(kind: CatalogKind, id: Long, titles: io.tv2026.android.core.data.CastRepository.Titles?, onOpen: (CatalogKind, Long) -> Unit) {
    val t = titles ?: return
    val items = if (kind == CatalogKind.VOD) t.movies.map { PosterItem(it.streamId, it.displayName.ifEmpty { it.name }, it.streamIcon, it.rating, it.year, it.versionCount) }
        else t.shows.map { PosterItem(it.seriesId, it.displayName.ifEmpty { it.name }, it.cover, it.rating, it.year, it.versionCount, it.groupKey) }
    if (items.isEmpty()) return
    // Back from a title opened here: the focus returns to it.
    var opened by rememberSaveable(kind, id) { mutableStateOf<Long?>(null) }
    val tv = LocalTvMode.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Dans le même esprit", style = MaterialTheme.typography.titleMedium)
        // TV: coming into the row lands on the title last focused in it, or the first.
        val requesters = remember(items) { HashMap<Long, FocusRequester>() }
        val placed = remember(items) { HashSet<Long>() }
        var last by remember(items) { mutableStateOf<Long?>(null) }
        LazyRow(
            modifier = Modifier.focusProperties {
                enter = {
                    val k = last?.takeIf { it in placed } ?: items.map { it.id }.firstOrNull { it in placed }
                    k?.let(requesters::get) ?: FocusRequester.Default
                }
            }.focusGroup(),
            contentPadding = if (tv) PaddingValues(horizontal = 8.dp, vertical = 10.dp) else PaddingValues(0.dp),
            horizontalArrangement = Arrangement.spacedBy(if (tv) 16.dp else 12.dp),
        ) {
            items(items, key = { it.id }) { p ->
                val me = requesters.getOrPut(p.id) { FocusRequester() }
                DisposableEffect(p.id) { placed += p.id; onDispose { placed -= p.id } }
                Box(
                    Modifier.width(if (tv) 150.dp else 110.dp).focusRequester(me)
                        .onFocusChanged { if (it.hasFocus) last = p.id }
                        .tvInitialFocus(opened == p.id) { opened = null },
                ) {
                    PosterCard(p, focusKey = "rel:${p.id}") { opened = p.id; onOpen(kind, p.id) }
                }
            }
        }
    }
}

/**
 * "Dans le même esprit" of a page, asked for as soon as the page opens (not when its row is
 * scrolled to: on a slow box, TMDB's answer would come after the user got there). Known
 * already (back from a title opened from it): there on the first frame, so the page's list
 * can restore its position down to it.
 */
@Composable
fun rememberRelated(kind: CatalogKind, id: Long, providerTmdb: Long?): io.tv2026.android.core.data.CastRepository.Titles? {
    val c = appContainer()
    var titles by remember(kind, id) { mutableStateOf(c.cast.relatedCached(kind, id)) }
    LaunchedEffect(kind, id) { if (titles == null) titles = runCatching { c.cast.related(kind, id, providerTmdb) }.getOrNull() }
    return titles
}
