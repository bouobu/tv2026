package io.tv2026.android.ui.live

import androidx.compose.ui.focus.focusProperties
import io.tv2026.android.core.data.LiveList
import io.tv2026.android.core.data.LiveSpecial
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarBorder
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.graphics.Color
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import io.tv2026.android.ui.common.tvAboveChips
import io.tv2026.android.ui.common.tvSelectedChip
import io.tv2026.android.ui.common.tvChipRow
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import io.tv2026.android.ui.common.tvBackToTop
import io.tv2026.android.ui.common.rememberTvField
import io.tv2026.android.ui.common.tvTextField
import io.tv2026.android.ui.common.tvKeyboard
import io.tv2026.android.ui.common.tvFocus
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import io.tv2026.android.ui.common.VoiceSearchButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.paging.PagingData
import androidx.paging.cachedIn
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemKey
import coil.compose.AsyncImage
import io.tv2026.android.core.data.CatalogRepository
import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.db.LiveStreamEntity
import io.tv2026.android.core.model.EpgEntry
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.ui.player.PlayerActivity
import io.tv2026.android.ui.common.CenteredMessage
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.factory
import io.tv2026.android.ui.common.userMessage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import java.text.DateFormat
import java.util.Date

@OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
class LiveViewModel(private val repo: CatalogRepository, private val live: io.tv2026.android.core.data.LiveChannels) : ViewModel() {
    val category = MutableStateFlow<String?>(null)
    /** "Favoris" / "Récentes" in place of a category. */
    val special = MutableStateFlow<LiveSpecial?>(null)
    val search = MutableStateFlow("")
    /** Provider picked by the user (null: the main one). */
    private val picked = MutableStateFlow<Int?>(null)
    val providers = repo.providers
    /** Provider whose channels are shown: each lists its own (no merging of channels). */
    val provider: StateFlow<Int> = combine(picked, repo.providers) { p, list ->
        p?.takeIf { id -> list.any { it.id == id } } ?: list.firstOrNull { it.main }?.id ?: list.firstOrNull()?.id ?: 0
    }.stateIn(viewModelScope, SharingStarted.Eagerly, 0)
    val categories = combine(repo.categories(CatalogKind.LIVE), provider) { cats, p ->
        cats.filter { ProviderIds.categoryProvider(it.categoryId) == p }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    val count = repo.liveCount()
    /** The list shown (and the one the player zaps through). */
    val list: StateFlow<LiveList> = combine(category, special, search.debounce(250), provider) { c, sp, s, p ->
        LiveList(provider = p, category = c, special = sp, search = s)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, LiveList())
    val channels: Flow<PagingData<LiveStreamEntity>> =
        list.flatMapLatest { repo.livePager(it) }.cachedIn(viewModelScope)
    val favoriteIds: StateFlow<Set<Long>> = live.favoriteIds.map { it.toSet() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    fun pickCategory(id: String?) { special.value = null; category.value = id }
    fun pickSpecial(s: LiveSpecial) { category.value = null; special.value = s }
    fun toggleFavorite(id: Long) { viewModelScope.launch { live.toggleFavorite(id) } }
    fun moveFavorite(id: Long, delta: Int) { viewModelScope.launch { live.moveFavorite(id, delta) } }

    fun pickProvider(id: Int) {
        if (id == provider.value) return
        category.value = null // its categories are not the other's
        picked.value = id
    }

    suspend fun epg(streamId: Long): List<EpgEntry> = repo.shortEpg(streamId)
}

@Composable
fun LiveScreen() {
    val container = appContainer()
    val vm: LiveViewModel = viewModel(factory = factory { LiveViewModel(container.catalog, container.liveChannels) })
    val special by vm.special.collectAsStateWithLifecycle()
    val favorites by vm.favoriteIds.collectAsStateWithLifecycle()
    val categories by vm.categories.collectAsStateWithLifecycle()
    val selected by vm.category.collectAsStateWithLifecycle()
    val search by vm.search.collectAsStateWithLifecycle()
    val total by vm.count.collectAsStateWithLifecycle(-1)
    val channels = vm.channels.collectAsLazyPagingItems()
    var open by remember { mutableStateOf<LiveStreamEntity?>(null) }
    val context = LocalContext.current
    val watch = { ch: LiveStreamEntity ->
        PlayerActivity.start(context, PlayRequest(PlayKind.LIVE, ch.streamId, "ts", ch.name, ch.number?.let { "Chaîne $it" }, image = ch.icon), vm.list.value)
    }

    Column(Modifier.fillMaxSize()) {
        val searchField = rememberTvField()
        val listState = androidx.compose.foundation.lazy.rememberLazyListState()
        val searchFocus = remember { FocusRequester() }
        val chips = io.tv2026.android.ui.common.rememberTvChipRow()
        val providerChips = io.tv2026.android.ui.common.rememberTvChipRow()
        val providers by vm.providers.collectAsStateWithLifecycle()
        val provider by vm.provider.collectAsStateWithLifecycle()
        val several = providers.size > 1
        val tv = io.tv2026.android.ui.common.LocalTvMode.current
        val searchActions: @androidx.compose.runtime.Composable () -> Unit = {
            if (search.isNotEmpty()) androidx.compose.material3.IconButton(onClick = { vm.search.value = "" }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
                Icon(Icons.Default.Clear, "Effacer")
            }
            VoiceSearchButton("Quelle chaîne ?") { vm.search.value = it }
        }
        androidx.compose.foundation.layout.Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                search, { vm.search.value = it },
                Modifier.weight(1f).focusRequester(searchFocus).tvAboveChips(if (several) providerChips else chips).tvTextField(searchField), readOnly = searchField.readOnly,
                singleLine = true, keyboardOptions = tvKeyboard(), placeholder = { Text("Rechercher une chaîne") },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                // On TV the buttons sit next to the field, where the remote can reach them.
                trailingIcon = if (tv) null else ({ androidx.compose.foundation.layout.Row { searchActions() } }),
            )
            if (tv) searchActions()
        }
        if (several) {
            // Several providers: Direct shows one at a time (channels are not merged).
            LazyRow(Modifier.tvChipRow(providerChips), contentPadding = if (tv) PaddingValues(horizontal = 12.dp, vertical = 10.dp) else PaddingValues(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                item { Text("Fournisseur :", style = MaterialTheme.typography.bodyMedium) }
                items(providers, key = { it.id }) { p ->
                    val on = p.id == provider
                    FilterChip(on, { vm.pickProvider(p.id) }, { Text(p.name) },
                        modifier = Modifier.tvSelectedChip(providerChips, on).tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(8.dp), 1.05f))
                }
            }
        }
        LazyRow(Modifier.tvChipRow(chips), contentPadding = if (io.tv2026.android.ui.common.LocalTvMode.current) PaddingValues(horizontal = 12.dp, vertical = 10.dp) else PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val chipShape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp)
            item {
                val on = special == LiveSpecial.FAVORITES
                FilterChip(on, { vm.pickSpecial(LiveSpecial.FAVORITES) }, { Text("Favoris") },
                    leadingIcon = { Icon(Icons.Default.Star, null, Modifier.size(18.dp)) },
                    modifier = Modifier.tvSelectedChip(chips, on).tvFocus(chipShape, 1.05f))
            }
            item {
                val on = special == LiveSpecial.RECENTS
                FilterChip(on, { vm.pickSpecial(LiveSpecial.RECENTS) }, { Text("Récentes") }, modifier = Modifier.tvSelectedChip(chips, on).tvFocus(chipShape, 1.05f))
            }
            item {
                val on = special == null && selected == null
                FilterChip(on, { vm.pickCategory(null) }, { Text("Tout") }, modifier = Modifier.tvSelectedChip(chips, on).tvFocus(chipShape, 1.05f))
            }
            items(categories, key = { it.categoryId }) { c ->
                val on = special == null && selected == c.categoryId
                FilterChip(on, { vm.pickCategory(c.categoryId) }, { Text(c.categoryName) }, modifier = Modifier.tvSelectedChip(chips, on).tvFocus(chipShape, 1.05f))
            }
        }
        val emptyList = channels.itemCount == 0 && channels.loadState.refresh is androidx.paging.LoadState.NotLoading
        if (total == 0) {
            CenteredMessage("Aucune chaîne. Lancez « Tout mettre à jour » dans les Réglages.")
        } else if (emptyList && special == LiveSpecial.FAVORITES && search.isBlank()) {
            CenteredMessage("Pas encore de favoris : appuyez sur l'étoile d'une chaîne pour l'ajouter ici.")
        } else if (emptyList && special == LiveSpecial.RECENTS && search.isBlank()) {
            CenteredMessage("Les chaînes que vous regardez apparaîtront ici.")
        } else {
            LazyColumn(
                // TV: Back deep in the list → back to the top, on the search field.
                Modifier.fillMaxSize().tvBackToTop { listState.scrollToItem(0); searchFocus.requestFocus() },
                state = listState, contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(channels.itemCount, key = channels.itemKey { it.streamId }) { i ->
                    channels[i]?.let { ch ->
                        ChannelRow(
                            ch, favorite = ch.streamId in favorites, onWatch = { watch(ch) }, onInfo = { open = ch },
                            onFavorite = { vm.toggleFavorite(ch.streamId) },
                            // Favoris: the user's order, changed here.
                            onMove = if (special == LiveSpecial.FAVORITES && search.isBlank()) ({ d -> vm.moveFavorite(ch.streamId, d) }) else null,
                        )
                        HorizontalDivider()
                    }
                }
            }
        }
    }
    open?.let { ch -> EpgDialog(ch, vm, onWatch = { open = null; watch(ch) }, onDismiss = { open = null }) }
}

@Composable
private fun ChannelRow(
    ch: LiveStreamEntity,
    favorite: Boolean,
    onWatch: () -> Unit,
    onInfo: () -> Unit,
    onFavorite: () -> Unit,
    onMove: ((Int) -> Unit)?,
) {
    val round = androidx.compose.foundation.shape.RoundedCornerShape(50)
    // The buttons sit inside the (focusable) row, so no direction reaches them on their own:
    // right from the channel goes to the first one, left from it comes back.
    val rowFocus = remember { FocusRequester() }
    val firstButton = remember { FocusRequester() }
    val first = Modifier.focusRequester(firstButton).focusProperties { left = rowFocus }
    Row(
        Modifier.fillMaxWidth().focusRequester(rowFocus).focusProperties { right = firstButton }
            .tvFocus(zoom = 1f, selfOnly = true).clickable(onClick = onWatch).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(48.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
            if (ch.icon != null) AsyncImage(ch.icon, null, Modifier.fillMaxSize().padding(4.dp), contentScale = ContentScale.Fit)
        }
        Column(Modifier.weight(1f)) {
            Text(ch.name, style = MaterialTheme.typography.bodyLarge)
            ch.number?.let { Text("Chaîne $it", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        if (ch.hasArchive) Text("Replay", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
        if (onMove != null) {
            IconButton(onClick = { onMove(-1) }, modifier = first.tvFocus(round, 1.1f)) { Icon(Icons.Default.KeyboardArrowUp, "Monter") }
            IconButton(onClick = { onMove(+1) }, modifier = Modifier.tvFocus(round, 1.1f)) { Icon(Icons.Default.KeyboardArrowDown, "Descendre") }
        }
        IconButton(onClick = onFavorite, modifier = (if (onMove == null) first else Modifier).tvFocus(round, 1.1f)) {
            Icon(
                if (favorite) Icons.Default.Star else Icons.Default.StarBorder,
                if (favorite) "Retirer des favoris" else "Ajouter aux favoris",
                tint = if (favorite) Color(0xFFFBBF24) else LocalContentColor.current,
            )
        }
        IconButton(onClick = onInfo, modifier = Modifier.tvFocus(round, 1.1f)) { Icon(Icons.Default.Info, "Programme") }
    }
}

@Composable
private fun EpgDialog(ch: LiveStreamEntity, vm: LiveViewModel, onWatch: () -> Unit, onDismiss: () -> Unit) {
    var entries by remember(ch.streamId) { mutableStateOf<List<EpgEntry>?>(null) }
    var error by remember(ch.streamId) { mutableStateOf<String?>(null) }
    LaunchedEffect(ch.streamId) {
        try { entries = vm.epg(ch.streamId) } catch (e: Exception) { error = e.userMessage() }
    }
    val time = remember { DateFormat.getTimeInstance(DateFormat.SHORT) }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onWatch, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Regarder") } },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Fermer") } },
        title = { Text(ch.name) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when {
                    error != null -> Text(error!!, color = MaterialTheme.colorScheme.error)
                    entries == null -> CircularProgressIndicator()
                    entries!!.isEmpty() -> Text("Pas de programme disponible.")
                    else -> entries!!.forEachIndexed { i, e ->
                        val start = e.startSecs?.let { time.format(Date(it * 1000)) } ?: ""
                        val end = e.endSecs?.let { time.format(Date(it * 1000)) } ?: ""
                        Text(if (i == 0) "Maintenant" else "Ensuite", style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary)
                        Text("$start – $end  ${e.title}", style = MaterialTheme.typography.bodyMedium)
                        e.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 4) }
                    }
                }
            }
        },
    )
}
