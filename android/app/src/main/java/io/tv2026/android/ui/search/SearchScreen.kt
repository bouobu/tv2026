package io.tv2026.android.ui.search

import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.mapLatest
import androidx.compose.material.icons.filled.Search
import io.tv2026.android.ui.common.LocalTvMode
import io.tv2026.android.ui.common.SEARCH_ACTORS_MS
import io.tv2026.android.ui.common.SEARCH_DEBOUNCE_MS
import io.tv2026.android.ui.common.rememberSearchSettled
import io.tv2026.android.ui.common.TvKeepFocusedVisible
import io.tv2026.android.ui.common.TvTitle
import io.tv2026.android.ui.common.rememberTvField
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvKeyboard
import io.tv2026.android.ui.common.tvTextField
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.paging.LoadState
import androidx.paging.PagingData
import androidx.paging.cachedIn
import androidx.paging.compose.LazyPagingItems
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemKey
import androidx.paging.map
import coil.compose.AsyncImage
import io.tv2026.android.core.data.CatalogRepository
import io.tv2026.android.core.data.LiveList
import io.tv2026.android.core.db.LiveStreamEntity
import io.tv2026.android.core.db.SortOrder
import io.tv2026.android.ui.catalog.PosterCard
import io.tv2026.android.ui.catalog.PosterItem
import io.tv2026.android.ui.common.CenteredMessage
import io.tv2026.android.ui.common.Dock
import io.tv2026.android.ui.common.Pill
import io.tv2026.android.ui.common.VoiceSearchButton
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.factory
import io.tv2026.android.ui.common.searchFieldColors
import io.tv2026.android.ui.live.livePlayRequest
import io.tv2026.android.ui.player.PlayerActivity
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map

@OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
class SearchViewModel(repo: CatalogRepository, cast: io.tv2026.android.core.data.CastRepository) : ViewModel() {
    val query = MutableStateFlow("")
    private val settled = query.map { it.trim() }.debounce(SEARCH_DEBOUNCE_MS)

    /** Actors matching the search (TMDB), as in Films and Séries: their page lists their titles. */
    val actors = query.debounce(500).mapLatest { cast.findActors(it) }
        .stateIn(viewModelScope, kotlinx.coroutines.flow.SharingStarted.WhileSubscribed(5000), io.tv2026.android.core.data.CastRepository.Found("", emptyList()))

    private fun <T : Any> results(pager: (String) -> Flow<PagingData<T>>): Flow<PagingData<T>> =
        settled.flatMapLatest { if (it.isEmpty()) flowOf(PagingData.empty()) else pager(it) }.cachedIn(viewModelScope)

    val movies = results { s ->
        repo.vodPager(null, s, SortOrder.RECENT).map { pd ->
            pd.map { PosterItem(it.streamId, it.displayName.ifEmpty { it.name }, it.streamIcon, it.rating, it.year, it.versionCount) }
        }
    }
    val series = results { s ->
        repo.seriesPager(null, s, SortOrder.RECENT).map { pd ->
            pd.map { PosterItem(it.seriesId, it.displayName.ifEmpty { it.name }, it.cover, it.rating, it.year, it.versionCount, it.groupKey) }
        }
    }
    val channels = results { s -> repo.livePager(LiveList(search = s)) }
}

/** Films, series and channels at once. Phone: the field just above the keyboard; TV: at the top. */
@Composable
fun SearchScreen(
    onBack: () -> Unit, onOpenActor: (io.tv2026.android.ui.catalog.ActorRef) -> Unit, onOpenMovie: (Long) -> Unit, onOpenSeries: (Long) -> Unit,
) {
    val container = appContainer()
    val vm: SearchViewModel = viewModel(factory = factory { SearchViewModel(container.catalog, container.cast) })
    val query by vm.query.collectAsStateWithLifecycle()
    val found by vm.actors.collectAsStateWithLifecycle()
    val actors = found.actors
    val settled = rememberSearchSettled(query)
    val actorsDone = found.query == query || rememberSearchSettled(query, SEARCH_ACTORS_MS)
    val movies = vm.movies.collectAsLazyPagingItems()
    val series = vm.series.collectAsLazyPagingItems()
    val channels = vm.channels.collectAsLazyPagingItems()
    val context = LocalContext.current
    val keyboard = LocalSoftwareKeyboardController.current
    val field = remember { FocusRequester() }
    // The keyboard opens with the page, not when coming back from a result.
    var arrived by rememberSaveable { mutableStateOf(false) }
    val tv = LocalTvMode.current
    LaunchedEffect(Unit) { if (!tv && !arrived) { arrived = true; runCatching { field.requestFocus() } } }

    Column(Modifier.fillMaxSize()) {
        if (tv) Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            val edit = rememberTvField()
            TvTitle("Recherche")
            OutlinedTextField(
                query, { vm.query.value = it }, Modifier.weight(1f).focusRequester(field).tvTextField(edit), readOnly = edit.readOnly,
                singleLine = true, shape = Pill, colors = searchFieldColors(), keyboardOptions = tvKeyboard(),
                placeholder = { Text("Film, série, chaîne…", maxLines = 1) }, leadingIcon = { Icon(Icons.Default.Search, null) },
            )
            if (query.isNotEmpty()) IconButton({ runCatching { field.requestFocus() }; vm.query.value = "" }, Modifier.tvFocus(Pill, 1.1f)) { Icon(Icons.Default.Clear, "Effacer") }
            VoiceSearchButton("Que cherchez-vous ?") { vm.query.value = it }
        }
        Box(Modifier.weight(1f)) {
            val all = listOf(movies, series, channels)
            when {
                query.isBlank() -> CenteredMessage("Cherchez un film, une série ou une chaîne.")
                all.all { it.itemCount == 0 } && actors.isEmpty() ->
                    if (settled && actorsDone && all.all { it.loadState.refresh is LoadState.NotLoading }) CenteredMessage("Aucun résultat pour « ${query.trim()} ».")
                else -> TvKeepFocusedVisible(before = 52.dp) { LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (actors.isNotEmpty()) item(key = "actors") { io.tv2026.android.ui.catalog.SearchActorsRow(actors, onOpenActor) }
                    posters("Films", movies, onOpenMovie)
                    posters("Séries", series, onOpenSeries)
                    if (channels.itemCount > 0) {
                        item(key = "Chaînes") { Title("Chaînes") }
                        items(channels.itemCount, key = channels.itemKey { "ch:${it.streamId}" }) { i ->
                            channels[i]?.let { ch -> Channel(ch) { PlayerActivity.start(context, livePlayRequest(ch)) } }
                        }
                    }
                } }
            }
        }
        if (!tv) Dock {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Retour") }
            OutlinedTextField(
                query, { vm.query.value = it }, Modifier.weight(1f).focusRequester(field),
                singleLine = true, shape = Pill, colors = searchFieldColors(),
                placeholder = { Text("Film, série, chaîne…", maxLines = 1) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
                trailingIcon = {
                    Row {
                        if (query.isNotEmpty()) IconButton({ vm.query.value = "" }) { Icon(Icons.Default.Clear, "Effacer") }
                        VoiceSearchButton("Que cherchez-vous ?") { vm.query.value = it }
                    }
                },
            )
        }
    }
}

@Composable
private fun Title(text: String) = Text(text, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.titleMedium)

private fun androidx.compose.foundation.lazy.LazyListScope.posters(title: String, list: LazyPagingItems<PosterItem>, onOpen: (Long) -> Unit) {
    if (list.itemCount == 0) return
    item(key = title) {
        Column {
            Title(title)
            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp, vertical = if (LocalTvMode.current) 12.dp else 0.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                items(list.itemCount, key = list.itemKey { it.id }) { i ->
                    Box(Modifier.width(112.dp)) { list[i]?.let { p -> PosterCard(p, focusKey = "$title:${p.id}") { onOpen(p.id) } } }
                }
            }
        }
    }
}

@Composable
private fun Channel(ch: LiveStreamEntity, onWatch: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().tvFocus(zoom = 1f, inside = true).clickable(onClick = onWatch).heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(44.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
            ch.icon?.let { AsyncImage(it, null, Modifier.fillMaxSize().padding(4.dp), contentScale = ContentScale.Fit) }
        }
        Text(ch.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
