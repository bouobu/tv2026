package io.tv2026.android.ui.live

import androidx.compose.foundation.layout.widthIn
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
import kotlinx.coroutines.flow.first
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.Check
import io.tv2026.android.ui.common.tvInitialFocus
import androidx.compose.foundation.layout.width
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
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.automirrored.filled.List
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
import androidx.compose.ui.text.withStyle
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
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.flow.stateIn
import java.text.DateFormat
import java.util.Date

@OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
class LiveViewModel(
    private val repo: CatalogRepository,
    private val live: io.tv2026.android.core.data.LiveChannels,
    val reader: io.tv2026.android.core.epg.GuideReader,
) : ViewModel() {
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
    /** The list whole, for the guide grid (collected only while it shows). */
    val rows: StateFlow<List<LiveStreamEntity>?> = list.flatMapLatest { repo.liveRows(it) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
    /** Search: the guide's programmes matching it too ("Dans les programmes"). */
    val programmes: StateFlow<List<Pair<LiveStreamEntity, io.tv2026.android.core.epg.EpgProgrammeEntity>>> =
        combine(search.debounce(300), provider) { s, p -> s to p }
            .mapLatest { (s, p) -> if (s.isBlank()) emptyList() else runCatching { reader.search(p, s, System.currentTimeMillis() / 1000) }.getOrDefault(emptyList()) }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    /** Whether the shown provider's guide has been imported. */
    val hasGuide: StateFlow<Boolean?> = provider.flatMapLatest { reader.hasGuide(it) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
    val favoriteIds: StateFlow<Set<Long>> = live.favoriteIds.map { it.toSet() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    fun pickCategory(id: String?) { special.value = null; category.value = id }
    fun pickSpecial(s: LiveSpecial) { category.value = null; special.value = s }

    init {
        // Opens on "Favoris" when there are some (unless something was picked meanwhile).
        viewModelScope.launch {
            val list = repo.providers.first { it.isNotEmpty() }
            val p = list.firstOrNull { it.main }?.id ?: list.first().id
            val start = LiveList.startOn(live.favoriteIds.first(), p)
            if (start != null && special.value == null && category.value == null && picked.value == null) special.value = start
        }
    }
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
    val vm: LiveViewModel = viewModel(factory = factory { LiveViewModel(container.catalog, container.liveChannels, container.guideReader) })
    // Epoch seconds, ticking each minute: what is on now, progress bars, the guide's now line.
    val now by androidx.compose.runtime.produceState(System.currentTimeMillis() / 1000) {
        while (true) {
            kotlinx.coroutines.delay(60_000 - System.currentTimeMillis() % 60_000)
            value = System.currentTimeMillis() / 1000
        }
    }
    var grid by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<Pair<LiveStreamEntity, io.tv2026.android.core.epg.GuideLayout.Slot>?>(null) }
    var dayList by remember { mutableStateOf<LiveStreamEntity?>(null) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val special by vm.special.collectAsStateWithLifecycle()
    val favorites by vm.favoriteIds.collectAsStateWithLifecycle()
    val categories by vm.categories.collectAsStateWithLifecycle()
    val selected by vm.category.collectAsStateWithLifecycle()
    val search by vm.search.collectAsStateWithLifecycle()
    val total by vm.count.collectAsStateWithLifecycle(-1)
    val channels = vm.channels.collectAsLazyPagingItems()
    val found by vm.programmes.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf<LiveStreamEntity?>(null) }
    val context = LocalContext.current
    val tvMode = io.tv2026.android.ui.common.LocalTvMode.current
    val reminded = rememberReminderKeys()
    val remind = rememberReminderToggle()
    var reminders by remember { mutableStateOf(false) }
    val replay = { ch: LiveStreamEntity, p: io.tv2026.android.core.epg.EpgProgrammeEntity ->
        scope.launch {
            runCatching { container.catalog.replayRequest(ch, p) }
                .onSuccess { PlayerActivity.start(context, it) }
                .onFailure { android.widget.Toast.makeText(context, "Replay non disponible pour ce programme.", android.widget.Toast.LENGTH_LONG).show() }
        }
        Unit
    }
    // Info: the local guide when there is one (TV: the programme on now; phone: the day
    // list), else the provider's short EPG as before.
    val info = { ch: LiveStreamEntity ->
        scope.launch {
            val t = System.currentTimeMillis() / 1000
            val cur = vm.reader.now(ch, t)
            when {
                tvMode && cur != null -> sheet = ch to io.tv2026.android.core.epg.GuideLayout.Slot(cur.start, cur.stop, cur)
                vm.reader.row(ch, t - 6 * 3600, t + 24 * 3600).isNotEmpty() -> dayList = ch
                else -> open = ch
            }
        }
        Unit
    }
    val watch = { ch: LiveStreamEntity ->
        PlayerActivity.start(context, livePlayRequest(ch), vm.list.value)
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
        // The guide grid in place of the list (same filters): an icon, as "Trier" in Films and Séries.
        val viewButton: @androidx.compose.runtime.Composable () -> Unit = {
            androidx.compose.material3.IconButton(
                onClick = { grid = !grid }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f),
            ) {
                Icon(if (grid) Icons.AutoMirrored.Filled.List else Icons.Default.DateRange, if (grid) "Liste" else "Guide")
            }
        }
        val searchActions: @androidx.compose.runtime.Composable () -> Unit = {
            if (search.isNotEmpty()) androidx.compose.material3.IconButton(onClick = {
                // The button goes away: the focus to the field rather than the side menu.
                runCatching { searchFocus.requestFocus() }; vm.search.value = ""
            }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
                Icon(Icons.Default.Clear, "Effacer")
            }
            VoiceSearchButton("Quelle chaîne ?") { vm.search.value = it }
            // The provider's categories, as in Films and Séries (a list with its own search).
            LiveFilterButton(categories, selected.takeIf { special == null }, all = special == null && selected == null) { vm.pickCategory(it) }
            // "Mes rappels" (always there: a button vanishing with the last reminder dropped the
            // remote's focus on the side menu).
            androidx.compose.material3.IconButton(
                onClick = { reminders = true }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f),
            ) {
                androidx.compose.material3.BadgedBox(badge = { if (reminded.isNotEmpty()) androidx.compose.material3.Badge { Text("${reminded.size}") } }) {
                    Icon(Icons.Default.Notifications, "Mes rappels")
                }
            }
            if (tv) viewButton()
        }
        val compact = !tv && io.tv2026.android.ui.common.compactHeight()
        // Favoris, Récentes, Tout: under the field, or beside it on a phone in landscape.
        val chipRow: @androidx.compose.runtime.Composable (Modifier) -> Unit = { modifier ->
            LazyRow(modifier.tvChipRow(chips), contentPadding = if (io.tv2026.android.ui.common.LocalTvMode.current) PaddingValues(horizontal = 12.dp, vertical = 10.dp) else PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
            }
        }
        androidx.compose.foundation.layout.Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                search, { vm.search.value = it },
                Modifier.weight(1f).focusRequester(searchFocus).tvAboveChips(if (several) providerChips else chips).tvTextField(searchField), readOnly = searchField.readOnly,
                singleLine = true, keyboardOptions = tvKeyboard(), placeholder = { Text(if (tv) "Rechercher une chaîne" else "Rechercher", maxLines = 1) },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                // On TV the buttons sit next to the field, where the remote can reach them.
                trailingIcon = if (tv) null else ({ androidx.compose.foundation.layout.Row { searchActions() } }),
            )
            if (tv) searchActions()
            // Phone: outside the field, already full of buttons.
            else viewButton()
            if (compact) chipRow(Modifier.widthIn(max = 360.dp))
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
        if (!compact) chipRow(Modifier)
        if (special == null) categories.firstOrNull { it.categoryId == selected }?.let { c ->
            Text(
                "Filtre : ${c.categoryName}", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary,
                maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 24.dp, end = 24.dp, bottom = 4.dp),
            )
        }
        val emptyList = channels.itemCount == 0 && channels.loadState.refresh is androidx.paging.LoadState.NotLoading && found.isEmpty()
        if (total == 0) {
            CenteredMessage("Aucune chaîne. Lancez « Tout mettre à jour » dans les Réglages.")
        } else if (grid) {
            GuidePane(vm, now, reminded, onOpen = { ch, slot -> sheet = ch to slot })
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
                        val onNow by androidx.compose.runtime.produceState<io.tv2026.android.core.epg.EpgProgrammeEntity?>(null, ch.streamId, now) {
                            value = vm.reader.now(ch, now)
                        }
                        ChannelRow(
                            ch, onNow, now, favorite = ch.streamId in favorites, onWatch = { watch(ch) }, onInfo = { info(ch) }, onReplay = { dayList = ch },
                            onFavorite = { vm.toggleFavorite(ch.streamId) },
                            // Favoris: the user's order, changed here.
                            onMove = if (special == LiveSpecial.FAVORITES && search.isBlank()) ({ d -> vm.moveFavorite(ch.streamId, d) }) else null,
                        )
                        HorizontalDivider()
                    }
                }
                if (search.isNotBlank() && found.isNotEmpty()) {
                    item(key = "programmes") {
                        Text(
                            "Dans les programmes", Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp),
                            style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                        )
                    }
                    items(found, key = { (ch, p) -> "p:${ch.streamId}:${p.start}" }) { (ch, p) ->
                        ProgrammeRow(ch, p, now, reminded = io.tv2026.android.core.reminder.Reminders.key(ch.streamId, p.start) in reminded) {
                            sheet = ch to io.tv2026.android.core.epg.GuideLayout.Slot(p.start, p.stop, p)
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
    open?.let { ch -> EpgDialog(ch, vm, onWatch = { open = null; watch(ch) }, onDismiss = { open = null }) }
    sheet?.let { (ch, slot) ->
        ProgrammeSheet(
            ch, slot, now, onWatch = { sheet = null; watch(ch) }, onDismiss = { sheet = null },
            onDayList = { sheet = null; dayList = ch },
            onReplay = { p -> sheet = null; replay(ch, p) },
            reminded = slot.programme?.let { io.tv2026.android.core.reminder.Reminders.key(ch.streamId, it.start) in reminded } == true,
            onRemind = { p -> sheet = null; remind(ch, p) },
        )
    }
    dayList?.let { ch ->
        ChannelDayList(ch, vm.reader, now, onWatch = { dayList = null; watch(ch) }, onDismiss = { dayList = null }, onReplay = { p -> replay(ch, p) },
            reminded = reminded, onRemind = { p -> remind(ch, p) })
    }
    if (reminders) RemindersDialog(onDismiss = { reminders = false })
}

/** The grid, or why it is empty (guide not imported yet: offer to load it). */
@Composable
private fun GuidePane(vm: LiveViewModel, now: Long, reminded: Set<String>, onOpen: (LiveStreamEntity, io.tv2026.android.core.epg.GuideLayout.Slot) -> Unit) {
    val container = appContainer()
    val rows by vm.rows.collectAsStateWithLifecycle()
    val hasGuide by vm.hasGuide.collectAsStateWithLifecycle()
    val running by container.guide.running.collectAsStateWithLifecycle()
    val list = rows
    when {
        list == null || hasGuide == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        hasGuide == false -> Column(
            Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        ) {
            Text(
                if (running) "Chargement du guide des programmes…" else "Le guide des programmes n'est pas encore chargé.",
                style = MaterialTheme.typography.bodyLarge,
            )
            if (running) CircularProgressIndicator()
            else androidx.compose.material3.Button(
                onClick = { container.appScope.launch { runCatching { container.guide.refresh(force = true, requested = true) } } },
                modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f),
            ) { Text("Charger le guide") }
        }
        list.isEmpty() -> CenteredMessage("Aucune chaîne dans cette liste.")
        else -> GuideGrid(list, vm.reader, now, onOpen, Modifier.fillMaxSize(), reminded)
    }
}

@Composable
private fun ChannelRow(
    ch: LiveStreamEntity,
    onNow: io.tv2026.android.core.epg.EpgProgrammeEntity?,
    now: Long,
    favorite: Boolean,
    onWatch: () -> Unit,
    onInfo: () -> Unit,
    onFavorite: () -> Unit,
    onMove: ((Int) -> Unit)?,
    /** TV, channel with replay: its programmes, the ended ones to watch again. */
    onReplay: () -> Unit = {},
) {
    val round = androidx.compose.foundation.shape.RoundedCornerShape(50)
    // The buttons sit inside the (focusable) row, so no direction reaches them on their own:
    // right from the channel goes to the first one, left from it comes back.
    val rowFocus = remember { FocusRequester() }
    val firstButton = remember { FocusRequester() }
    val first = Modifier.focusRequester(firstButton).focusProperties { left = rowFocus }
    // Phone: the name and the programme need the width; buttons are smaller and closer.
    val tv = io.tv2026.android.ui.common.LocalTvMode.current
    val button = if (tv) Modifier else Modifier.size(40.dp)
    Row(
        Modifier.fillMaxWidth().focusRequester(rowFocus).focusProperties { right = firstButton }
            .tvFocus(zoom = 1f, selfOnly = true).clickable(onClick = onWatch)
            .padding(horizontal = if (tv) 12.dp else 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (tv) 12.dp else 4.dp),
    ) {
        Box(Modifier.size(if (tv) 48.dp else 40.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
            if (ch.icon != null) AsyncImage(ch.icon, null, Modifier.fillMaxSize().padding(4.dp), contentScale = ContentScale.Fit)
        }
        Column(Modifier.weight(1f).padding(start = if (tv) 0.dp else 6.dp)) {
            Text(ch.name, style = MaterialTheme.typography.bodyLarge, maxLines = if (tv) Int.MAX_VALUE else 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            val sub = listOfNotNull(ch.number?.let { "Chaîne $it" }, if (ch.hasArchive && !tv) "Replay" else null)
            if (sub.isNotEmpty()) Text(
                androidx.compose.ui.text.buildAnnotatedString {
                    sub.forEachIndexed { i, t ->
                        if (i > 0) append(" · ")
                        if (t == "Replay") withStyle(androidx.compose.ui.text.SpanStyle(color = MaterialTheme.colorScheme.primary)) { append(t) } else append(t)
                    }
                },
                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
            )
            // From the local guide: no network call per row.
            if (onNow != null) {
                Text(
                    onNow.title, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                )
                androidx.compose.material3.LinearProgressIndicator(
                    progress = { io.tv2026.android.core.epg.GuideCursor.progress(onNow, now) },
                    modifier = Modifier.fillMaxWidth(if (tv) 0.6f else 0.9f).padding(top = 3.dp),
                )
            }
        }
        val replayButton = ch.hasArchive && tv
        // A button on TV (the remote reaches it): first right of the channel.
        if (replayButton) TextButton(onClick = onReplay, modifier = first.tvFocus(round, 1.05f)) {
            Text("Replay", style = MaterialTheme.typography.labelLarge)
        }
        if (onMove != null) {
            if (tv) {
                IconButton(onClick = { onMove(-1) }, modifier = (if (replayButton) Modifier else first).tvFocus(round, 1.1f)) { Icon(Icons.Default.KeyboardArrowUp, "Monter") }
                IconButton(onClick = { onMove(+1) }, modifier = Modifier.tvFocus(round, 1.1f)) { Icon(Icons.Default.KeyboardArrowDown, "Descendre") }
            } else Column {
                // Stacked, one above the other: up moves up.
                IconButton(onClick = { onMove(-1) }, modifier = first.size(width = 36.dp, height = 28.dp)) { Icon(Icons.Default.KeyboardArrowUp, "Monter") }
                IconButton(onClick = { onMove(+1) }, modifier = Modifier.size(width = 36.dp, height = 28.dp)) { Icon(Icons.Default.KeyboardArrowDown, "Descendre") }
            }
        }
        IconButton(onClick = onFavorite, modifier = (if (onMove == null && !replayButton) first else Modifier).then(button).tvFocus(round, 1.1f)) {
            Icon(
                if (favorite) Icons.Default.Star else Icons.Default.StarBorder,
                if (favorite) "Retirer des favoris" else "Ajouter aux favoris",
                tint = if (favorite) Color(0xFFFBBF24) else LocalContentColor.current,
            )
        }
        IconButton(onClick = onInfo, modifier = button.tvFocus(round, 1.1f)) { Icon(Icons.Default.Info, "Programme") }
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

/** Filter icon (as in Films and Séries): the provider's categories, with a search box. */
@Composable
private fun LiveFilterButton(
    categories: List<io.tv2026.android.core.db.CategoryEntity>,
    current: String?,
    /** "Toutes les chaînes" is the list shown (not Favoris or Récentes). */
    all: Boolean,
    onSelect: (String?) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val pill = RoundedCornerShape(50)
    IconButton(onClick = { open = true }, modifier = Modifier.tvFocus(pill, 1.1f)) {
        androidx.compose.material3.BadgedBox(badge = { if (current != null) androidx.compose.material3.Badge() }) {
            Icon(
                Icons.Default.FilterList, "Filtrer",
                tint = if (current != null) MaterialTheme.colorScheme.primary else androidx.compose.material3.LocalContentColor.current,
            )
        }
    }
    if (!open) return
    var query by remember { mutableStateOf("") }
    val shown = categories.filter { io.tv2026.android.core.data.SearchText.matches(it.categoryName, query) }
    AlertDialog(
        onDismissRequest = { open = false },
        confirmButton = { TextButton(onClick = { open = false }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Fermer") } },
        title = { Text("Filtrer") },
        text = {
            Column {
                io.tv2026.android.ui.common.FilterSearchField(query, { query = it })
                var arriving by remember { mutableStateOf(true) }
                val start = if (current == null) 0 else shown.indexOfFirst { it.categoryId == current } + 2
                androidx.compose.foundation.lazy.LazyColumn(state = androidx.compose.foundation.lazy.rememberLazyListState(start.coerceAtLeast(0))) {
                    if (query.isBlank()) item { FilterChoice("Toutes les chaînes", all, arriving, { arriving = false }) { open = false; onSelect(null) } }
                    item {
                        Text(
                            if (shown.isEmpty()) "Aucune catégorie trouvée." else "Catégories du fournisseur",
                            style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(top = 16.dp, bottom = 4.dp),
                        )
                    }
                    items(shown, key = { it.categoryId }) { c ->
                        FilterChoice(c.categoryName, c.categoryId == current, arriving, { arriving = false }) { open = false; onSelect(c.categoryId) }
                    }
                }
            }
        },
    )
}

@Composable
private fun FilterChoice(name: String, isCurrent: Boolean, arriving: Boolean, arrived: () -> Unit, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().tvInitialFocus(isCurrent && arriving, arrived).tvFocus(zoom = 1f).clickable(onClick = onClick).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.width(24.dp)) { if (isCurrent) Icon(Icons.Default.Check, "Choix actuel", tint = MaterialTheme.colorScheme.primary) }
        Text(
            name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge,
            color = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
}
