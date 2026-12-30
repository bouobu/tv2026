package io.tv2026.android.ui.catalog

import io.tv2026.android.ui.common.TvTitle
import io.tv2026.android.ui.common.Pill
import io.tv2026.android.ui.common.searchFieldColors
import io.tv2026.android.ui.theme.ZappColors
import io.tv2026.android.ui.common.rememberTvGridFocus
import io.tv2026.android.ui.common.tvGridItem
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import io.tv2026.android.ui.common.tvBackToTop
import io.tv2026.android.ui.common.rememberTvField
import io.tv2026.android.ui.common.tvTextField
import io.tv2026.android.ui.common.tvKeyboard
import io.tv2026.android.ui.common.LocalTvMode
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvInitialFocus
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import io.tv2026.android.ui.common.VoiceSearchButton
import io.tv2026.android.ui.common.tvReturnFocus
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.paging.PagingData
import androidx.paging.cachedIn
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemKey
import androidx.paging.map
import coil.compose.AsyncImage
import io.tv2026.android.core.data.CatalogRepository
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.db.CategoryEntity
import io.tv2026.android.core.db.GenreCount
import io.tv2026.android.core.db.GenreDao
import io.tv2026.android.core.data.GenreIndexer
import io.tv2026.android.core.db.SortOrder
import io.tv2026.android.ui.common.CenteredMessage
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.factory
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.mapLatest

/** What a poster grid shows — common to movies and series. */
data class PosterItem(
    val id: Long, val name: String, val image: String?, val rating: Double?, val year: Int?,
    /** Copies of this title in the catalogue (languages, qualities). */
    val versions: Int = 1,
    /** Series: its title group, to show its new episodes. */
    val groupKey: String = "",
)

/** What the filter button narrows the grid to. */
sealed interface CatalogFilter {
    data object All : CatalogFilter
    /** A TMDB genre (Action, Comédie…), from the title itself. */
    data class Genre(val id: Int) : CatalogFilter
    /** One of the provider's categories. */
    data class Category(val id: String) : CatalogFilter
}

private data class Query(val filter: CatalogFilter, val search: String, val sort: SortOrder, val frenchOnly: Boolean)

@OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
class CatalogViewModel(
    private val repo: CatalogRepository,
    genreDao: GenreDao,
    val kind: CatalogKind,
    cast: io.tv2026.android.core.data.CastRepository,
    private val settings: io.tv2026.android.core.settings.AppSettings,
    newEpisodesSource: io.tv2026.android.core.data.NewEpisodes,
) : ViewModel() {
    val frenchOnly = settings.frenchOnly
    /** Series: new episodes by title group (empty for films). */
    val newEpisodes: StateFlow<Map<String, List<io.tv2026.android.core.data.NewEpisode>>> =
        (if (kind == CatalogKind.SERIES) newEpisodesSource.unseen else kotlinx.coroutines.flow.flowOf(emptyMap()))
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyMap())
    fun setFrenchOnly(value: Boolean) { settings.setFrenchOnly(value) }
    val filter = MutableStateFlow<CatalogFilter>(CatalogFilter.All)
    val search = MutableStateFlow("")
    val sort = MutableStateFlow(SortOrder.RECENT)

    val categories = repo.categories(kind).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    /** Genres some title has, in French alphabetical order. */
    val genres = genreDao.counts(kind)
        .map { list -> val c = java.text.Collator.getInstance(java.util.Locale.FRENCH); list.sortedWith { a, b -> c.compare(a.name, b.name) } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    /** Actors matching the search (TMDB), shown above the titles. */
    val actors = search.debounce(500).mapLatest { cast.findActors(it) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), io.tv2026.android.core.data.CastRepository.Found("", emptyList()))
    val count: Flow<Int> = if (kind == CatalogKind.VOD) repo.vodCount() else repo.seriesCount()

    val items: Flow<PagingData<PosterItem>> =
        combine(filter, search.debounce(io.tv2026.android.ui.common.SEARCH_DEBOUNCE_MS), sort, settings.frenchOnly) { f, s, o, fr -> Query(f, s, o, fr) }
            .flatMapLatest { q ->
                val category = (q.filter as? CatalogFilter.Category)?.id
                val genre = (q.filter as? CatalogFilter.Genre)?.id
                if (kind == CatalogKind.VOD) {
                    repo.vodPager(category, q.search, q.sort, genre, q.frenchOnly).map { pd ->
                        pd.map { PosterItem(it.streamId, it.displayName.ifEmpty { it.name }, it.streamIcon, it.rating, it.year, it.versionCount) }
                    }
                } else {
                    repo.seriesPager(category, q.search, q.sort, genre, q.frenchOnly).map { pd ->
                        pd.map { PosterItem(it.seriesId, it.displayName.ifEmpty { it.name }, it.cover, it.rating, it.year, it.versionCount, it.groupKey) }
                    }
                }
            }
            .cachedIn(viewModelScope)
}

@Composable
fun CatalogScreen(kind: CatalogKind, onOpenActor: (ActorRef) -> Unit, onOpen: (Long) -> Unit) {
    val container = appContainer()
    val vm: CatalogViewModel = viewModel(key = kind.name, factory = factory { CatalogViewModel(container.catalog, container.database.genreDao(), kind, container.cast, container.settings, container.newEpisodes) })
    val categories by vm.categories.collectAsStateWithLifecycle()
    val filter by vm.filter.collectAsStateWithLifecycle()
    val genres by vm.genres.collectAsStateWithLifecycle()
    val hasTmdbKey by container.tmdbKey.hasKey.collectAsStateWithLifecycle()
    val genreProgress by container.genres.progress.collectAsStateWithLifecycle()
    val search by vm.search.collectAsStateWithLifecycle()
    val sort by vm.sort.collectAsStateWithLifecycle()
    val frenchOnly by vm.frenchOnly.collectAsStateWithLifecycle()
    val newEpisodes by vm.newEpisodes.collectAsStateWithLifecycle()
    val total by vm.count.collectAsStateWithLifecycle(-1)
    val items = vm.items.collectAsLazyPagingItems()
    val providerList by container.catalog.providers.collectAsStateWithLifecycle()
    val providerNames = providerList.takeIf { it.size > 1 }?.associate { it.id to it.name }
    val found by vm.actors.collectAsStateWithLifecycle()
    val actors = found.actors
    val settled = io.tv2026.android.ui.common.rememberSearchSettled(search)
    val actorsDone = found.query == search || io.tv2026.android.ui.common.rememberSearchSettled(search, io.tv2026.android.ui.common.SEARCH_ACTORS_MS)

    val gridState = androidx.compose.foundation.lazy.grid.rememberLazyGridState()
    val gridFocus = rememberTvGridFocus()
    // TV, back from a detail page: the grid came back one row off (its own saved position),
    // then jumped. Its exact position when the poster was opened is restored before the
    // first frame; tvReturnFocus then puts the focus back on that poster.
    var reopen by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(intArrayOf()) }
    val tvMode = LocalTvMode.current
    val searchFocus = remember { FocusRequester() }
    Column(Modifier.fillMaxSize()) {
        // Phone held upright: the search field and its buttons at the bottom, under the thumb.
        val atBottom = !LocalTvMode.current && !io.tv2026.android.ui.common.compactHeight()
        val searchRow: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {
            val searchField = rememberTvField()
            val tv = LocalTvMode.current
            if (tv) TvTitle(if (kind == CatalogKind.VOD) "Films" else "Séries")
            val searchActions: @Composable () -> Unit = {
                if (search.isNotEmpty()) IconButton(onClick = { vm.search.value = "" }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) { Icon(Icons.Default.Clear, "Effacer") }
                VoiceSearchButton(if (kind == CatalogKind.VOD) "Quel film ?" else "Quelle série ?") { vm.search.value = it }
            }
            OutlinedTextField(
                value = search,
                onValueChange = { vm.search.value = it },
                modifier = Modifier.weight(1f).focusRequester(searchFocus).tvTextField(searchField), readOnly = searchField.readOnly,
                singleLine = true, shape = Pill, colors = searchFieldColors(), keyboardOptions = tvKeyboard(),
                placeholder = { Text(if (kind == CatalogKind.VOD) "Rechercher un film" else "Rechercher une série") },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                // On TV the buttons sit next to the field, where the remote can reach them.
                trailingIcon = if (tv) null else ({ Row { searchActions() } }),
            )
            if (tv) searchActions()
            FilterButton(
                filter, genres, categories, hasTmdbKey, genreProgress[kind], providerNames,
                frenchOnly = frenchOnly, onFrenchOnly = vm::setFrenchOnly,
                kind = kind, onSelect = { vm.filter.value = it },
            )
            SortMenu(sort) { vm.sort.value = it }
        }
        if (!atBottom) Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, content = searchRow)
        Column(Modifier.weight(1f)) {
        listOfNotNull(filterLabel(filter, genres, categories, providerNames), "en français".takeIf { frenchOnly })
            .takeIf { it.isNotEmpty() }?.joinToString(" · ")?.let {
            Text(
                "Filtre : $it", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 24.dp, end = 24.dp, bottom = 4.dp),
            )
        }
        // Matching actors: a row of the grid (scrolls with it), or above the "no title" message.
        val actorRow = search.isNotBlank() && actors.isNotEmpty()
        if (actorRow && items.itemCount == 0) SearchActorsRow(actors, onOpenActor)
        // The actors arrive after the titles: a list still at its top shows their row (a row
        // added above the first visible one would otherwise stay just out of sight).
        androidx.compose.runtime.LaunchedEffect(actorRow) {
            if (actorRow && gridState.firstVisibleItemIndex <= 1) gridState.scrollToItem(0)
        }
        when {
            total == 0 -> CenteredMessage("Catalogue vide. Configurez le fournisseur puis « Tout mettre à jour » dans les Réglages.")
            // Only once this very search is over, actors included.
            items.itemCount == 0 && search.isNotBlank() && settled && actorsDone &&
                items.loadState.refresh is androidx.paging.LoadState.NotLoading -> CenteredMessage(
                if (actors.isNotEmpty()) "Aucun titre nommé « $search ». Choisissez un acteur ci-dessus pour voir ses ${if (kind == CatalogKind.VOD) "films" else "séries"}."
                else "Aucun résultat pour « $search ».",
            )
            items.itemCount == 0 && search.isBlank() && filter is CatalogFilter.Genre && items.loadState.refresh is androidx.paging.LoadState.NotLoading ->
                CenteredMessage("Aucun titre dans ce genre pour l'instant.")
            // Posters not there yet (first frames, coming back from a detail page): an empty
            // grid would lose its scroll position and jump back to it once they arrive.
            items.itemCount == 0 -> Box(Modifier.fillMaxSize())
            else -> io.tv2026.android.ui.common.TvKeepFocusedVisible {
                // Once, as the grid first appears (state writes only: safe during composition).
                remember {
                    reopen.takeIf { it.size == 3 && tvMode && it[0] < items.itemCount }
                        ?.also { gridState.requestScrollToItem(it[1], it[2]) } != null
                }
                // Then forgotten — once too: not on every recomposition (the click itself sets it).
                androidx.compose.runtime.LaunchedEffect(Unit) { reopen = intArrayOf() }
                LazyVerticalGrid(
                state = gridState,
                // TV: 5 posters per row on a 1080p screen. With 4, a poster with its title was about as
                // tall as the grid area: the focused (enlarged) one could not fit and was cut.
                columns = GridCells.Adaptive(minSize = if (LocalTvMode.current) 130.dp else 110.dp),
                // TV: the focused poster grows and gets an outline; leave room so it isn't clipped.
                contentPadding = if (LocalTvMode.current) PaddingValues(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 48.dp) else PaddingValues(12.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                // TV: Back deep in the grid → back to the top, on the search field.
                modifier = Modifier.fillMaxSize().tvBackToTop { gridState.scrollToItem(0); searchFocus.requestFocus() },
            ) {
                if (actorRow) item(key = "actors", span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                    SearchActorsRow(actors, onOpenActor)
                }
                val first = if (actorRow) 1 else 0
                items(items.itemCount, key = items.itemKey { it.id }) { i ->
                    Box(Modifier.tvGridItem(i, gridState, gridFocus, first)) {
                        items[i]?.let { PosterCard(it, newCount = newEpisodes[it.groupKey]?.size ?: 0) { reopen = intArrayOf(i, gridState.firstVisibleItemIndex, gridState.firstVisibleItemScrollOffset); onOpen(it.id) } }
                    }
                }
            } }
        }
        }
        if (atBottom) io.tv2026.android.ui.common.Dock(searchRow)
    }
}

@Composable
private fun SortMenu(current: SortOrder, onSelect: (SortOrder) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) { Icon(Icons.AutoMirrored.Filled.Sort, "Trier") }
        DropdownMenu(open, { open = false }) {
            listOf(SortOrder.RECENT to "Ajouts récents", SortOrder.NAME to "Titre (A–Z)", SortOrder.RATING to "Note")
                .forEach { (o, label) ->
                    DropdownMenuItem(
                        text = { Text(if (o == current) "✓ $label" else label) },
                        onClick = { onSelect(o); open = false },
                        modifier = Modifier.tvInitialFocus(o == current),
                    )
                }
        }
    }
}

/** Name of the current filter, null for "everything". */
private fun filterLabel(
    f: CatalogFilter, genres: List<GenreCount>, categories: List<CategoryEntity>,
    /** Provider names when there are several (their categories often share names). */
    providers: Map<Int, String>?,
): String? = when (f) {
    CatalogFilter.All -> null
    is CatalogFilter.Genre -> genres.firstOrNull { it.genreId == f.id }?.name ?: "genre"
    is CatalogFilter.Category -> (categories.firstOrNull { it.categoryId == f.id }?.categoryName ?: "catégorie") +
        (providers?.get(io.tv2026.android.core.data.ProviderIds.categoryProvider(f.id))?.let { " — $it" } ?: "")
}

/** One line of the filter list. */
private sealed interface FilterLine {
    data class Header(val text: String) : FilterLine
    data class Note(val text: String) : FilterLine
    data class Choice(val filter: CatalogFilter, val name: String, val count: Int? = null) : FilterLine
}

/**
 * Filter icon next to "Trier": opens the list of genres (TMDB: from the titles themselves),
 * then the provider's categories.
 */
@Composable
private fun FilterButton(
    current: CatalogFilter,
    genres: List<GenreCount>,
    categories: List<CategoryEntity>,
    hasTmdbKey: Boolean,
    progress: GenreIndexer.Progress?,
    providers: Map<Int, String>?,
    frenchOnly: Boolean,
    onFrenchOnly: (Boolean) -> Unit,
    kind: CatalogKind,
    onSelect: (CatalogFilter) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val active = current != CatalogFilter.All || frenchOnly
    val pill = androidx.compose.foundation.shape.RoundedCornerShape(50)
    // An icon like "Trier" (a name in the button made the top bar jump as it changed width).
    // A filter on: the icon turns to the accent colour with a dot; its name is shown under the bar.
    IconButton(onClick = { open = true }, modifier = Modifier.tvFocus(pill, 1.1f)) {
        androidx.compose.material3.BadgedBox(badge = { if (active) androidx.compose.material3.Badge() }) {
            Icon(Icons.Default.FilterList, "Filtrer", tint = if (active) MaterialTheme.colorScheme.primary else androidx.compose.material3.LocalContentColor.current)
        }
    }
    if (!open) return

    var query by remember { mutableStateOf("") }
    val searching = query.isNotBlank()
    val lines = buildList {
        add(FilterLine.Choice(CatalogFilter.All, if (kind == CatalogKind.VOD) "Tous les films" else "Toutes les séries"))
        add(FilterLine.Header("Genres"))
        when {
            searching -> Unit
            !hasTmdbKey -> add(FilterLine.Note("Ajoutez une clé TMDB dans les Réglages pour filtrer par genre (Action, Comédie…)."))
            progress != null && progress.done < progress.total -> add(FilterLine.Note("Recherche des genres en cours : ${"%,d".format(java.util.Locale.FRENCH, progress.done)} / ${"%,d".format(java.util.Locale.FRENCH, progress.total)} titres. La liste se complète au fur et à mesure."))
            genres.isEmpty() -> add(FilterLine.Note("Genres pas encore disponibles."))
        }
        genres.filter { io.tv2026.android.core.data.SearchText.matches(it.name, query) }
            .forEach { add(FilterLine.Choice(CatalogFilter.Genre(it.genreId), it.name, it.titles)) }
        if (categories.isNotEmpty()) {
            // Several providers: each one's categories under its name.
            val byProvider = categories.groupBy { io.tv2026.android.core.data.ProviderIds.categoryProvider(it.categoryId) }
            byProvider.forEach { (p, list) ->
                add(FilterLine.Header(providers?.get(p)?.let { "Catégories — $it" } ?: "Catégories du fournisseur"))
                list.filter { io.tv2026.android.core.data.SearchText.matches(it.categoryName, query) }
                    .forEach { add(FilterLine.Choice(CatalogFilter.Category(it.categoryId), it.categoryName)) }
            }
        }
    }.let { all ->
        // Searching: headers left without any line under them go.
        if (!searching) all
        else all.filterIndexed { i, l -> l !is FilterLine.Header || all.getOrNull(i + 1) is FilterLine.Choice }
    }
    val selectedIndex = lines.indexOfFirst { it is FilterLine.Choice && it.filter == current }.coerceAtLeast(0)
    androidx.compose.material3.AlertDialog(
        onDismissRequest = { open = false },
        confirmButton = { androidx.compose.material3.TextButton(onClick = { open = false }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Fermer") } },
        title = { Text("Filtrer") },
        text = {
            // Opens scrolled to, and focused on, the current choice.
            // Only on opening: scrolled away and back, the current line must not take the focus again.
            var arriving by remember { mutableStateOf(true) }
            // +1: the French switch comes first.
            androidx.compose.foundation.layout.Column {
            io.tv2026.android.ui.common.FilterSearchField(query, { query = it })
            androidx.compose.foundation.lazy.LazyColumn(state = androidx.compose.foundation.lazy.rememberLazyListState(selectedIndex.coerceAtLeast(0))) {
                if (!searching) item {
                    // A switch, not a choice: it stays on whatever else is picked, and the list stays open.
                    Row(
                        Modifier.fillMaxWidth().tvFocus(zoom = 1f, inside = true).clickable { onFrenchOnly(!frenchOnly) }.padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("Seulement en français", style = MaterialTheme.typography.bodyLarge)
                            Text("Les titres qui ont une version FR", style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        // The row takes the click (and the remote's focus): the switch only shows the state.
                        androidx.compose.material3.Switch(frenchOnly, onCheckedChange = null)
                    }
                }
                items(lines.size) { i ->
                    when (val line = lines[i]) {
                        is FilterLine.Header -> Text(
                            line.text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(top = 16.dp, bottom = 4.dp),
                        )
                        is FilterLine.Note -> Text(
                            line.text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(vertical = 4.dp),
                        )
                        is FilterLine.Choice -> {
                            val isCurrent = line.filter == current
                            Row(
                                Modifier.fillMaxWidth().tvInitialFocus(isCurrent && arriving) { arriving = false }.tvFocus(zoom = 1f, inside = true)
                                    .clickable { open = false; onSelect(line.filter) }
                                    .padding(horizontal = 8.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(Modifier.width(24.dp)) {
                                    if (isCurrent) Icon(Icons.Default.Check, "Choix actuel", tint = MaterialTheme.colorScheme.primary)
                                }
                                Text(
                                    line.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge,
                                    color = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                )
                                line.count?.let {
                                    Text("%,d".format(java.util.Locale.FRENCH, it), style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(end = 8.dp))
                                }
                            }
                        }
                    }
                }
            }
            }
        },
    )
}

/** "Nouvel épisode" / "3 nouveaux", on a series' poster or "en cours" card. */
@Composable
fun NewEpisodesBadge(count: Int, modifier: Modifier = Modifier) {
    Text(
        if (count == 1) "Nouvel épisode" else "$count nouveaux",
        modifier.clip(RoundedCornerShape(4.dp)).background(MaterialTheme.colorScheme.primary)
            .padding(horizontal = 5.dp, vertical = 2.dp),
        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onPrimary, maxLines = 1,
    )
}

@Composable
fun PosterCard(item: PosterItem, focusKey: Any = item.id, newCount: Int = 0, onClick: () -> Unit) {
    Column(Modifier.tvReturnFocus(focusKey).tvFocus().clickable(onClick = onClick)) {
        Box(
            Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(8.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant),
        ) {
            if (item.image != null) {
                AsyncImage(item.image, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Text(item.name, Modifier.align(Alignment.Center).padding(8.dp), style = MaterialTheme.typography.labelMedium)
            }
            item.rating?.takeIf { it > 0 }?.let {
                Text(
                    "★ %.1f".format(it),
                    Modifier.align(Alignment.TopEnd).padding(4.dp).clip(RoundedCornerShape(4.dp))
                        .background(Color(0xCC000000)).padding(horizontal = 4.dp, vertical = 1.dp),
                    style = MaterialTheme.typography.labelSmall, color = ZappColors.Butter,
                )
            }
            if (newCount > 0) NewEpisodesBadge(newCount, Modifier.align(Alignment.TopStart).padding(4.dp))
            if (item.versions > 1) {
                Text(
                    "${item.versions} versions",
                    Modifier.align(Alignment.BottomStart).padding(4.dp).clip(RoundedCornerShape(4.dp))
                        .background(Color(0xCC000000)).padding(horizontal = 4.dp, vertical = 1.dp),
                    style = MaterialTheme.typography.labelSmall, color = Color.White,
                )
            }
        }
        // Every card has the same height (title on 2 lines, year line even when empty): with a
        // long title on some cards only, the rows had different heights and the TV scrolling
        // jumped when the focus moved onto such a card.
        Text(item.name, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(top = 4.dp))
        Text(item.year?.toString() ?: "", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
