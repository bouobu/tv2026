package io.tv2026.android.ui.catalog

import io.tv2026.android.ui.common.tvAboveChips
import io.tv2026.android.ui.common.tvSelectedChip
import io.tv2026.android.ui.common.tvChipRow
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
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
import io.tv2026.android.core.db.SortOrder
import io.tv2026.android.ui.common.CenteredMessage
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.factory
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn

/** What a poster grid shows — common to movies and series. */
data class PosterItem(
    val id: Long, val name: String, val image: String?, val rating: Double?, val year: Int?,
    /** Copies of this title in the catalogue (languages, qualities). */
    val versions: Int = 1,
)

private data class Filter(val categoryId: String?, val search: String, val sort: SortOrder)

@OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
class CatalogViewModel(private val repo: CatalogRepository, val kind: CatalogKind) : ViewModel() {
    val category = MutableStateFlow<String?>(null)
    val search = MutableStateFlow("")
    val sort = MutableStateFlow(SortOrder.RECENT)

    val categories = repo.categories(kind).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    val count: Flow<Int> = if (kind == CatalogKind.VOD) repo.vodCount() else repo.seriesCount()

    val items: Flow<PagingData<PosterItem>> =
        combine(category, search.debounce(250), sort) { c, s, o -> Filter(c, s, o) }
            .flatMapLatest { f ->
                if (kind == CatalogKind.VOD) {
                    repo.vodPager(f.categoryId, f.search, f.sort).map { pd ->
                        pd.map { PosterItem(it.streamId, it.displayName.ifEmpty { it.name }, it.streamIcon, it.rating, it.year, it.versionCount) }
                    }
                } else {
                    repo.seriesPager(f.categoryId, f.search, f.sort).map { pd ->
                        pd.map { PosterItem(it.seriesId, it.displayName.ifEmpty { it.name }, it.cover, it.rating, it.year, it.versionCount) }
                    }
                }
            }
            .cachedIn(viewModelScope)
}

@Composable
fun CatalogScreen(kind: CatalogKind, onOpen: (Long) -> Unit) {
    val container = appContainer()
    val vm: CatalogViewModel = viewModel(key = kind.name, factory = factory { CatalogViewModel(container.catalog, kind) })
    val categories by vm.categories.collectAsStateWithLifecycle()
    val selected by vm.category.collectAsStateWithLifecycle()
    val search by vm.search.collectAsStateWithLifecycle()
    val sort by vm.sort.collectAsStateWithLifecycle()
    val total by vm.count.collectAsStateWithLifecycle(-1)
    val items = vm.items.collectAsLazyPagingItems()

    val gridState = androidx.compose.foundation.lazy.grid.rememberLazyGridState()
    val gridFocus = rememberTvGridFocus()
    // TV, back from a detail page: the grid came back one row off (its own saved position),
    // then jumped. Its exact position when the poster was opened is restored before the
    // first frame; tvReturnFocus then puts the focus back on that poster.
    var reopen by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(intArrayOf()) }
    val tvMode = LocalTvMode.current
    val searchFocus = remember { FocusRequester() }
    val chips = io.tv2026.android.ui.common.rememberTvChipRow()
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            val searchField = rememberTvField()
            val tv = LocalTvMode.current
            val searchActions: @Composable () -> Unit = {
                if (search.isNotEmpty()) IconButton(onClick = { vm.search.value = "" }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) { Icon(Icons.Default.Clear, "Effacer") }
                VoiceSearchButton(if (kind == CatalogKind.VOD) "Quel film ?" else "Quelle série ?") { vm.search.value = it }
            }
            OutlinedTextField(
                value = search,
                onValueChange = { vm.search.value = it },
                modifier = Modifier.weight(1f).focusRequester(searchFocus).tvAboveChips(chips).tvTextField(searchField), readOnly = searchField.readOnly,
                singleLine = true, keyboardOptions = tvKeyboard(),
                placeholder = { Text(if (kind == CatalogKind.VOD) "Rechercher un film" else "Rechercher une série") },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                // On TV the buttons sit next to the field, where the remote can reach them.
                trailingIcon = if (tv) null else ({ Row { searchActions() } }),
            )
            if (tv) searchActions()
            SortMenu(sort) { vm.sort.value = it }
        }
        LazyRow(
            Modifier.tvChipRow(chips),
            // TV: room above/below for the focus outline (the row clips its content).
            contentPadding = if (io.tv2026.android.ui.common.LocalTvMode.current) PaddingValues(horizontal = 12.dp, vertical = 10.dp) else PaddingValues(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item { FilterChip(selected == null, { vm.category.value = null }, { Text("Tout") }, modifier = Modifier.tvSelectedChip(chips, selected == null).tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(8.dp), 1.05f)) }
            items(categories, key = { it.categoryId }) { c ->
                FilterChip(selected == c.categoryId, { vm.category.value = c.categoryId }, { Text(c.categoryName) }, modifier = Modifier.tvSelectedChip(chips, selected == c.categoryId).tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(8.dp), 1.05f))
            }
        }
        when {
            total == 0 -> CenteredMessage("Catalogue vide. Configurez le fournisseur puis « Tout mettre à jour » dans les Réglages.")
            items.itemCount == 0 && search.isNotBlank() -> CenteredMessage("Aucun résultat pour « $search ».")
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
                items(items.itemCount, key = items.itemKey { it.id }) { i ->
                    Box(Modifier.tvGridItem(i, gridState, gridFocus)) {
                        items[i]?.let { PosterCard(it) { reopen = intArrayOf(i, gridState.firstVisibleItemIndex, gridState.firstVisibleItemScrollOffset); onOpen(it.id) } }
                    }
                }
            } }
        }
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

@Composable
fun PosterCard(item: PosterItem, focusKey: Any = item.id, onClick: () -> Unit) {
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
                    style = MaterialTheme.typography.labelSmall, color = Color(0xFFFACC15),
                )
            }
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
