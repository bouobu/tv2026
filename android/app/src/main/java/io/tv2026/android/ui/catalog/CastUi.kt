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
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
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
import io.tv2026.android.ui.common.userMessage

/** What the actor page needs: TMDB id when known, else it is found by name. */
data class ActorRef(val id: Long?, val name: String, val photo: String?) {
    fun route(): String = "person?id=${id ?: 0}&name=${Uri.encode(name)}&photo=${Uri.encode(photo.orEmpty())}"

    companion object {
        const val ROUTE = "person?id={id}&name={name}&photo={photo}"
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
    var actors by remember(kind, id) { mutableStateOf<List<CastRepository.Actor>?>(null) }
    LaunchedEffect(kind, id) { actors = c.cast.cast(kind, id, providerTmdb, providerCast) }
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
                ActorCard(a, Modifier.focusRequester(me).onFocusChanged { if (it.hasFocus) last = key }.tvInitialFocus(opened == key)) {
                    opened = key
                    onOpenActor(ActorRef(a.id, a.name, a.photo))
                }
            }
        }
    }
}

private fun keyOf(a: CastRepository.Actor) = a.id?.toString() ?: "n:${a.name}"

@Composable
private fun ActorCard(a: CastRepository.Actor, modifier: Modifier, onClick: () -> Unit) {
    val tv = LocalTvMode.current
    val size = if (tv) 96.dp else 72.dp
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
        val actor = ref.id?.let { ref } ?: cast.findActor(ref.name)?.let { ActorRef(it.id, it.name, it.photo ?: ref.photo) }
            ?: throw NoSuchElementException("« ${ref.name} » est introuvable sur TMDB.")
        actor to (cast.titlesWith(actor.id!!) ?: throw NoSuchElementException("Filmographie introuvable sur TMDB."))
    }
    // Kept across a visit to a title's page: same scroll, focus back on that poster.
    val grid = rememberLazyGridState()
    var opened by rememberSaveable(ref) { mutableStateOf<String?>(null) }
    val tv = LocalTvMode.current
    DetailScaffold(ref.name, onBack) { mod ->
        when (load) {
            Load.Loading -> CenteredMessage("Recherche des films et séries…", mod.fillMaxSize(), loading = true)
            is Load.Error -> CenteredMessage(load.message, mod.fillMaxSize())
            is Load.Ready -> {
                val (actor, titles) = load.data
                val movies = titles.movies.map { PosterItem(it.streamId, it.displayName.ifEmpty { it.name }, it.streamIcon, it.rating, it.year, it.versionCount) }
                val shows = titles.shows.map { PosterItem(it.seriesId, it.displayName.ifEmpty { it.name }, it.cover, it.rating, it.year, it.versionCount) }
                val first = movies.firstOrNull()?.let { "m:${it.id}" } ?: shows.firstOrNull()?.let { "s:${it.id}" }
                val focusOn = opened ?: first
                TvKeepFocusedVisible {
                    LazyVerticalGrid(
                        state = grid,
                        columns = GridCells.Adaptive(minSize = if (tv) 130.dp else 110.dp),
                        contentPadding = if (tv) PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 48.dp) else PaddingValues(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = mod.fillMaxSize(),
                    ) {
                        item(key = "header", span = { GridItemSpan(maxLineSpan) }) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                                ActorPhoto(actor.photo, if (tv) 120.dp else 88.dp)
                                Column {
                                    Text(actor.name, style = MaterialTheme.typography.titleLarge)
                                    Meta(listOf(countLabel(movies.size, shows.size)))
                                }
                            }
                        }
                        section("Films", "m", movies, focusOn, { opened = it }, onOpenMovie)
                        section("Séries", "s", shows, focusOn, { opened = it }, onOpenSeries)
                    }
                }
            }
        }
    }
}

private fun androidx.compose.foundation.lazy.grid.LazyGridScope.section(
    title: String, prefix: String, items: List<PosterItem>, focusOn: String?,
    remember: (String) -> Unit, open: (Long) -> Unit,
) {
    if (items.isEmpty()) return
    item(key = "title-$prefix", span = { GridItemSpan(maxLineSpan) }) {
        Text("$title (${items.size})", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 8.dp))
    }
    items(items, key = { "$prefix:${it.id}" }) { p ->
        val key = "$prefix:${p.id}"
        Box(Modifier.tvInitialFocus(focusOn == key)) {
            PosterCard(p, focusKey = key) { remember(key); open(p.id) }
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
