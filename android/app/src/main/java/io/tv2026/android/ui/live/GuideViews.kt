package io.tv2026.android.ui.live

import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import io.tv2026.android.core.db.LiveStreamEntity
import io.tv2026.android.core.epg.EpgProgrammeEntity
import io.tv2026.android.core.epg.GuideCursor
import io.tv2026.android.core.epg.GuideLayout
import io.tv2026.android.core.epg.GuideReader
import io.tv2026.android.ui.common.tvFocus
import java.text.DateFormat
import java.util.Date
import kotlin.math.roundToInt

private const val HOUR = 3_600L
private const val SPAN = 2 * HOUR
private const val RANGE = 6 * HOUR

/**
 * The time format, kept between calls (building one per programme cell showed while
 * scrolling) but not for long: the language, time zone or 12/24 h setting may change.
 * Used from the UI thread only.
 */
private var clockFormat: DateFormat? = null
private var clockBuilt = 0L
private val clock: DateFormat
    get() {
        val t = android.os.SystemClock.elapsedRealtime()
        clockFormat?.takeIf { t - clockBuilt < 30_000 }?.let { return it }
        return DateFormat.getTimeInstance(DateFormat.SHORT).also { clockFormat = it; clockBuilt = t }
    }
/** A channel played live (here, or on the TV with "Sur la TV"). */
internal fun livePlayRequest(ch: LiveStreamEntity) = io.tv2026.android.core.player.PlayRequest(
    io.tv2026.android.core.player.PlayKind.LIVE, ch.streamId, "ts", ch.name, ch.number?.let { "Chaîne $it" }, image = ch.icon,
)

internal fun hhmm(t: Long): String = clock.format(Date(t * 1000))

/**
 * TV guide: channels down, time across. One focus target for the whole grid, which draws its
 * own cursor: only the visible channels are composed, and of them only the programmes in the
 * window. Left/right move by programme, up/down by channel at the same time; OK opens the
 * programme; Back returns to the first channel and the current time. Up from the first
 * channel and left from the earliest programme let the focus leave the grid.
 */
@Composable
fun GuideGrid(
    channels: List<LiveStreamEntity>,
    reader: GuideReader,
    now: Long,
    onOpen: (LiveStreamEntity, GuideLayout.Slot) -> Unit,
    modifier: Modifier = Modifier,
    reminded: Set<String> = emptySet(),
) {
    val home = GuideCursor.Pos(now, GuideLayout.floorHalfHour(now))
    var pos by remember { mutableStateOf(home) }
    var row by remember(channels) { mutableIntStateOf(0) }
    var focused by remember { mutableStateOf(false) }
    val limitFrom = remember(channels) {
        GuideLayout.floorHalfHour(now) - if (channels.any { it.hasArchive }) 7 * 24 * HOUR else 2 * HOUR
    }
    val limitTo = remember(channels) { now + 3 * 24 * HOUR }
    // Each composed row loads RANGE either side of the window; moving the window reloads.
    val rangeFrom = maxOf(Math.floorDiv(pos.origin, RANGE) * RANGE - RANGE, limitFrom)
    val rangeTo = minOf(Math.floorDiv(pos.origin, RANGE) * RANGE + 3 * RANGE, limitTo)
    // One state per row, in a plain map: a row that finishes loading redraws itself only (an
    // observable map shared by the rows redrew them all, and the whole grid on TV).
    val loaded = remember { HashMap<Long, androidx.compose.runtime.MutableState<List<GuideLayout.Slot>?>>() }
    fun rowState(id: Long) = loaded.getOrPut(id) { mutableStateOf(null) }
    val list = rememberLazyListState()
    val tv = io.tv2026.android.ui.common.LocalTvMode.current
    val channelWidth = if (tv) 200.dp else 120.dp
    // Phone: taller rows, the titles get more lines (no detail strip there).
    val rowHeight = when { tv -> 64.dp; io.tv2026.android.ui.common.compactHeight() -> 60.dp; else -> 76.dp }

    LaunchedEffect(row, channels) {
        val info = list.layoutInfo
        val visible = info.visibleItemsInfo
        if (visible.isEmpty()) return@LaunchedEffect
        val first = visible.first().index
        val fullyLast = visible.lastOrNull { it.offset + it.size <= info.viewportEndOffset }?.index ?: first
        if (row < first) list.scrollToItem(row)
        else if (row > fullyLast) list.scrollToItem((row - (fullyLast - first)).coerceAtLeast(0))
    }

    fun slots() = channels.getOrNull(row)?.let { rowState(it.streamId).value }
    // Phone: a swipe sideways moves the hours (the remote does it on TV).
    var gridWidth by remember { mutableIntStateOf(0) }
    val swipe = if (tv) Modifier else Modifier.pointerInput(channels) {
        var dragged = 0f
        detectHorizontalDragGestures(onDragStart = { dragged = 0f }) { change, dx ->
            change.consume()
            dragged += dx
            val step = (gridWidth - channelWidth.toPx()) * 1_800f / SPAN
            if (step <= 0f) return@detectHorizontalDragGestures
            val n = (-dragged / step).toInt()
            if (n != 0) { dragged += n * step; pos = GuideCursor.swipe(pos, n, SPAN, limitFrom, limitTo) }
        }
    }
    val atHome = row == 0 && pos.origin == home.origin && pos.time in home.origin until home.origin + SPAN

    Column(
        modifier
            .onFocusChanged { focused = it.isFocused }
            .onPreviewKeyEvent { e ->
                if (e.key == Key.Back) {
                    if (atHome) return@onPreviewKeyEvent false
                    if (e.type == KeyEventType.KeyUp) { row = 0; pos = home }
                    return@onPreviewKeyEvent true
                }
                if (e.type != KeyEventType.KeyDown) {
                    return@onPreviewKeyEvent e.key in setOf(Key.DirectionCenter, Key.Enter, Key.NumPadEnter)
                }
                when (e.key) {
                    Key.DirectionUp -> if (row == 0) false else { row--; true }
                    Key.DirectionDown -> { if (row < channels.lastIndex) row++; true }
                    Key.DirectionRight -> {
                        slots()?.let { s -> GuideCursor.right(s, pos, SPAN, limitTo)?.let { pos = it } }
                        true
                    }
                    Key.DirectionLeft -> {
                        val s = slots() ?: return@onPreviewKeyEvent true
                        val next = GuideCursor.left(s, pos, SPAN, limitFrom) ?: return@onPreviewKeyEvent false
                        pos = next
                        true
                    }
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                        val ch = channels.getOrNull(row)
                        val slot = slots()?.let { GuideCursor.slotAt(it, pos.time) }
                        if (ch != null && slot != null) onOpen(ch, slot)
                        true
                    }
                    else -> false
                }
            }
            .focusable(),
    ) {
        // Day and time ruler.
        Row(Modifier.fillMaxWidth().height(32.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                // The day of the programme under the cursor (the window may straddle midnight).
                GuideLayout.dayLabel(maxOf(pos.time, pos.origin), now), Modifier.width(channelWidth).padding(start = 12.dp),
                style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, maxLines = 1,
            )
            TimeRuler(pos.origin, Modifier.weight(1f).fillMaxHeight())
        }
        HorizontalDivider()
        // TV: the programme under the cursor in full (a short one's cell can't hold its title).
        if (tv) {
            val ch = channels.getOrNull(row)
            val slot = slots()?.let { GuideCursor.slotAt(it, pos.time) }
            GuideDetail(ch, slot, Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 12.dp, vertical = 6.dp))
            HorizontalDivider()
        }
        Box(Modifier.weight(1f).fillMaxWidth().onSizeChanged { gridWidth = it.width }.then(swipe)) {
            LazyColumn(Modifier.fillMaxSize(), state = list, userScrollEnabled = !tv) {
                itemsIndexed(channels, key = { _, ch -> ch.streamId }) { i, ch ->
                    val slots = remember(ch.streamId) { rowState(ch.streamId) }
                    LaunchedEffect(ch.streamId, rangeFrom, rangeTo) {
                        slots.value = GuideLayout.fillGaps(reader.row(ch, rangeFrom, rangeTo), rangeFrom, rangeTo)
                    }
                    // Scrolled away: its programmes are let go (the small holder stays).
                    androidx.compose.runtime.DisposableEffect(ch.streamId) { onDispose { slots.value = null } }
                    GuideRow(
                        ch, slots.value, pos, now, cursor = focused && i == row, reminded = reminded,
                        channelWidth = channelWidth, height = rowHeight,
                        onTap = if (tv) null else ({ slot -> row = i; pos = pos.copy(time = slot.start.coerceAtLeast(pos.origin)); onOpen(ch, slot) }),
                    )
                }
            }
            NowLine(pos.origin, now, channelWidth)
        }
    }
}

@Composable
private fun TimeRuler(origin: Long, modifier: Modifier) {
    var width by remember { mutableIntStateOf(0) }
    Box(modifier.onSizeChanged { width = it.width }) {
        if (width == 0) return@Box
        val w = GuideLayout.Window(origin, SPAN, width.toFloat())
        var t = origin
        while (t < origin + SPAN) {
            val x = w.cell(t, t + 1)!!.x
            Text(
                hhmm(t), Modifier.offset { IntOffset(x.roundToInt(), 0) }.padding(start = 6.dp).align(Alignment.CenterStart),
                style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            t += HOUR / 2
        }
    }
}

@Composable
private fun NowLine(origin: Long, now: Long, channelWidth: androidx.compose.ui.unit.Dp) {
    var width by remember { mutableIntStateOf(0) }
    Row(Modifier.fillMaxSize()) {
        Box(Modifier.width(channelWidth))
        Box(Modifier.weight(1f).fillMaxHeight().onSizeChanged { width = it.width }) {
            val cell = if (width > 0) GuideLayout.Window(origin, SPAN, width.toFloat()).cell(now, now + 1) else null
            if (cell != null) {
                Box(
                    Modifier.offset { IntOffset(cell.x.roundToInt(), 0) }.width(2.dp).fillMaxHeight()
                        .background(MaterialTheme.colorScheme.error),
                )
            }
        }
    }
}

@Composable
private fun GuideRow(
    ch: LiveStreamEntity,
    slots: List<GuideLayout.Slot>?,
    pos: GuideCursor.Pos,
    now: Long,
    cursor: Boolean,
    reminded: Set<String>,
    channelWidth: androidx.compose.ui.unit.Dp,
    height: androidx.compose.ui.unit.Dp,
    onTap: ((GuideLayout.Slot) -> Unit)?,
) {
    val density = LocalDensity.current
    var width by remember { mutableIntStateOf(0) }
    Row(Modifier.fillMaxWidth().height(height)) {
        // Channel, fixed on the left.
        Row(
            Modifier.width(channelWidth).fillMaxHeight()
                .background(if (cursor) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.size(36.dp).clip(RoundedCornerShape(4.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
                if (ch.icon != null) AsyncImage(ch.icon, null, Modifier.fillMaxSize().padding(2.dp), contentScale = ContentScale.Fit)
            }
            Column(Modifier.weight(1f)) {
                ch.number?.let { Text("$it", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                Text(ch.name, style = MaterialTheme.typography.bodySmall, maxLines = if (io.tv2026.android.ui.common.LocalTvMode.current) 1 else 2, overflow = TextOverflow.Ellipsis)
            }
        }
        Box(Modifier.weight(1f).fillMaxHeight().onSizeChanged { width = it.width }) {
            if (width == 0 || slots == null) return@Box
            val window = GuideLayout.Window(pos.origin, SPAN, width.toFloat())
            val at = GuideCursor.slotAt(slots, pos.time)
            for (slot in slots) {
                val cell = window.cell(slot.start, slot.stop) ?: continue
                val p = slot.programme
                val on = cursor && slot == at
                val airing = slot.start <= now && now < slot.stop
                val shape = RoundedCornerShape(4.dp)
                val text = GuideLayout.cellText(with(density) { cell.width.toDp() }.value, tall = !io.tv2026.android.ui.common.LocalTvMode.current)
                Box(
                    Modifier.offset { IntOffset(cell.x.roundToInt(), 0) }
                        .width(with(density) { cell.width.toDp() }).fillMaxHeight().padding(1.dp).clip(shape)
                        .background(
                            when {
                                on -> MaterialTheme.colorScheme.primary
                                airing -> MaterialTheme.colorScheme.surfaceVariant
                                else -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
                            },
                        )
                        .then(if (on) Modifier.border(2.dp, MaterialTheme.colorScheme.onPrimary, shape) else Modifier)
                        .then(if (onTap != null) Modifier.clickable { onTap(slot) } else Modifier)
                        .padding(horizontal = if (text.times) 6.dp else 3.dp, vertical = 4.dp),
                ) {
                    val color = if (on) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (p != null && io.tv2026.android.core.reminder.Reminders.key(ch.streamId, p.start) in reminded) {
                                Icon(Icons.Default.Notifications, "Rappel prévu", Modifier.size(14.dp).padding(end = 2.dp), tint = color)
                            }
                            Text(p?.title ?: "Pas d'information", style = MaterialTheme.typography.bodySmall, color = color, maxLines = text.titleLines, overflow = TextOverflow.Ellipsis)
                        }
                        if (p != null && text.times) Text(
                            "${hhmm(p.start)} – ${hhmm(p.stop)}", style = MaterialTheme.typography.labelSmall,
                            color = color.copy(alpha = 0.75f), maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

/** The selected programme of the grid: title, channel, times, the start of its description. */
@Composable
private fun GuideDetail(ch: LiveStreamEntity?, slot: GuideLayout.Slot?, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.Center) {
        if (ch == null || slot == null) return@Column
        val p = slot.programme
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                p?.title ?: "Pas d'information", Modifier.weight(1f, fill = false),
                style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Text(
                "  ${ch.name} · ${hhmm(slot.start)} – ${hhmm(slot.stop)}",
                style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, maxLines = 1, softWrap = false,
            )
        }
        p?.description?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** One programme: title, time, description and what can be done with it. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun ProgrammeSheet(
    ch: LiveStreamEntity,
    slot: GuideLayout.Slot,
    now: Long,
    onWatch: () -> Unit,
    onDismiss: () -> Unit,
    onDayList: (() -> Unit)? = null,
    /** Catch-up of this programme (from its start), when the channel offers it. */
    onReplay: ((EpgProgrammeEntity) -> Unit)? = null,
    /** Upcoming programme: set / remove its reminder ([reminded]: set now). */
    reminded: Boolean = false,
    onRemind: ((EpgProgrammeEntity) -> Unit)? = null,
) {
    val p = slot.programme
    val offer = if (p != null && onReplay != null) io.tv2026.android.core.epg.Replay.offer(ch.hasArchive, p.start, p.stop, now)
    else io.tv2026.android.core.epg.Replay.Offer.NONE
    val time = GuideLayout.phase(slot.start, slot.stop, now)
    val round = RoundedCornerShape(50)
    // TV: the remote starts on the main action, not on "Fermer".
    val primary = remember { FocusRequester() }
    LaunchedEffect(Unit) { kotlinx.coroutines.delay(100); runCatching { primary.requestFocus() } }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            // "Fermer" and up to three actions, in one row that wraps on a narrow phone instead of
            // running off the dialog (the dialog's own two slots overlap when one of them wraps).
            androidx.compose.foundation.layout.FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                TextButton(onClick = onDismiss, modifier = Modifier.tvFocus(round, 1.05f)) { Text("Fermer") }
                val watch = time == GuideLayout.Phase.NOW
                val again = offer == io.tv2026.android.core.epg.Replay.Offer.REPLAY
                val remind = time == GuideLayout.Phase.FUTURE && p != null && onRemind != null
                if (onDayList != null) TextButton(
                    onClick = onDayList, modifier = (if (watch || again || remind) Modifier else Modifier.focusRequester(primary)).tvFocus(round, 1.05f),
                ) { Text("Toute la journée") }
                if (remind) {
                    Button(onClick = { onRemind?.invoke(p!!) }, modifier = Modifier.focusRequester(primary).tvFocus(round, 1.05f)) {
                        Icon(Icons.Default.Notifications, null, Modifier.size(18.dp)); Text(if (reminded) " Annuler le rappel" else " Me rappeler")
                    }
                }
                if (offer == io.tv2026.android.core.epg.Replay.Offer.RESTART) {
                    TextButton(onClick = { onReplay?.invoke(p!!) }, modifier = Modifier.tvFocus(round, 1.05f)) { Text("Depuis le début") }
                }
                if (again) {
                    Button(onClick = { onReplay?.invoke(p!!) }, modifier = Modifier.focusRequester(primary).tvFocus(round, 1.05f)) {
                        Icon(Icons.Default.PlayArrow, null, Modifier.size(18.dp)); Text(" Revoir")
                    }
                }
                if (watch) {
                    Button(onClick = onWatch, modifier = Modifier.focusRequester(primary).tvFocus(round, 1.05f)) {
                        Icon(Icons.Default.PlayArrow, null, Modifier.size(18.dp)); Text(" Regarder")
                    }
                }
            }
        },
        title = { Text(p?.title ?: ch.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    listOfNotNull(ch.name, GuideLayout.dayLabel(slot.start, now), "${hhmm(slot.start)} – ${hhmm(slot.stop)}").joinToString(" · "),
                    style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary,
                )
                if (p != null && time == GuideLayout.Phase.NOW) {
                    LinearProgressIndicator(progress = { GuideCursor.progress(p, now) }, modifier = Modifier.fillMaxWidth())
                }
                if (time == GuideLayout.Phase.NOW) io.tv2026.android.ui.common.OnTvButton { livePlayRequest(ch) }
                // An ended programme the channel keeps: its replay on the TV.
                if (p != null && offer == io.tv2026.android.core.epg.Replay.Offer.REPLAY) {
                    val catalog = io.tv2026.android.ui.common.appContainer().catalog
                    io.tv2026.android.ui.common.OnTvButton { catalog.replayRequest(ch, p) }
                }
                when {
                    p == null -> Text("Pas d'information pour ce créneau.", style = MaterialTheme.typography.bodyMedium)
                    p.description != null -> Text(
                        p.description, style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.verticalScroll(rememberScrollState()),
                    )
                }
            }
        },
    )
}

/**
 * One channel's guide, full screen, grouped by day and opened on what is on now (as the
 * desktop's ChannelGuide). Choosing a programme opens its sheet.
 */
@Composable
fun ChannelDayList(
    ch: LiveStreamEntity,
    reader: GuideReader,
    now: Long,
    onWatch: () -> Unit,
    onDismiss: () -> Unit,
    onReplay: ((EpgProgrammeEntity) -> Unit)? = null,
    reminded: Set<String> = emptySet(),
    onRemind: ((EpgProgrammeEntity) -> Unit)? = null,
) {
    val programmes by produceState<List<EpgProgrammeEntity>?>(null, ch.streamId) { value = reader.day(ch) }
    var sheet by remember { mutableStateOf<GuideLayout.Slot?>(null) }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize()) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    IconButton(onClick = onDismiss, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.1f)) { Icon(Icons.Default.Close, "Fermer") }
                    Box(Modifier.size(40.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
                        if (ch.icon != null) AsyncImage(ch.icon, null, Modifier.fillMaxSize().padding(3.dp), contentScale = ContentScale.Fit)
                    }
                    Text(ch.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    // Phone, a TV in the household: the channel played there (as in Films and Séries).
                    io.tv2026.android.ui.common.OnTvButton { livePlayRequest(ch) }
                    Button(onClick = onWatch, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.05f)) {
                        Icon(Icons.Default.PlayArrow, null, Modifier.size(18.dp)); Text(" Regarder")
                    }
                }
                HorizontalDivider()
                val list = programmes
                when {
                    list == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    list.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("Pas de programme pour cette chaîne.") }
                    else -> DayListContent(list, now, reminded = { io.tv2026.android.core.reminder.Reminders.key(ch.streamId, it.start) in reminded }) {
                        sheet = GuideLayout.Slot(it.start, it.stop, it)
                    }
                }
            }
        }
    }
    sheet?.let { s ->
        ProgrammeSheet(
            ch, s, now, onWatch = { sheet = null; onWatch() }, onDismiss = { sheet = null },
            onReplay = onReplay?.let { r -> { p: EpgProgrammeEntity -> sheet = null; r(p) } },
            reminded = s.programme?.let { io.tv2026.android.core.reminder.Reminders.key(ch.streamId, it.start) in reminded } == true,
            onRemind = onRemind?.let { r -> { p: EpgProgrammeEntity -> sheet = null; r(p) } },
        )
    }
}

/** Rows of the day list: a heading per day, then its programmes. */
private sealed interface DayRow {
    data class Heading(val label: String) : DayRow
    data class Item(val p: EpgProgrammeEntity) : DayRow
}

@Composable
private fun DayListContent(programmes: List<EpgProgrammeEntity>, now: Long, reminded: (EpgProgrammeEntity) -> Boolean, onPick: (EpgProgrammeEntity) -> Unit) {
    val rows = remember(programmes) {
        buildList<DayRow> {
            var day: java.time.LocalDate? = null
            for (p in programmes) {
                val d = GuideLayout.day(p.start)
                if (d != day) { add(DayRow.Heading(GuideLayout.dayLabel(p.start, now))); day = d }
                add(DayRow.Item(p))
            }
        }
    }
    val current = remember(rows) {
        rows.indexOfFirst { it is DayRow.Item && it.p.stop > now }.coerceAtLeast(0)
    }
    val state = rememberLazyListState(initialFirstVisibleItemIndex = (current - 1).coerceAtLeast(0))
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    LazyColumn(Modifier.fillMaxSize(), state = state, contentPadding = PaddingValues(vertical = 8.dp)) {
        itemsIndexed(rows) { i, r ->
            when (r) {
                is DayRow.Heading -> Text(
                    r.label.replaceFirstChar { it.uppercase() }, Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp),
                    style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                )
                is DayRow.Item -> {
                    val p = r.p
                    val time = GuideLayout.phase(p.start, p.stop, now)
                    Row(
                        Modifier.fillMaxWidth().then(if (i == current) Modifier.focusRequester(focus) else Modifier)
                            .tvFocus(zoom = 1f).clickable { onPick(p) }.padding(horizontal = 16.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Text(
                            hhmm(p.start), Modifier.width(88.dp), style = MaterialTheme.typography.bodyMedium, maxLines = 1, softWrap = false,
                            color = if (time == GuideLayout.Phase.NOW) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (reminded(p)) Icon(Icons.Default.Notifications, "Rappel prévu", Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                        Column(Modifier.weight(1f)) {
                            Text(
                                p.title, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                color = if (time == GuideLayout.Phase.PAST) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                            )
                            if (time == GuideLayout.Phase.NOW) {
                                LinearProgressIndicator(progress = { GuideCursor.progress(p, now) }, modifier = Modifier.fillMaxWidth().padding(top = 4.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * A programme found by search (or "Ce soir"): when, where, what, and what can be done —
 * choosing it opens its sheet with those actions.
 */
@Composable
fun ProgrammeRow(ch: LiveStreamEntity, p: EpgProgrammeEntity, now: Long, reminded: Boolean, onOpen: () -> Unit) {
    val phase = GuideLayout.phase(p.start, p.stop, now)
    val action = when {
        phase == GuideLayout.Phase.NOW -> "En cours · Regarder"
        phase == GuideLayout.Phase.FUTURE -> if (reminded) "Rappel prévu" else "À venir"
        else -> "Revoir"
    }
    Row(
        Modifier.fillMaxWidth().tvFocus(zoom = 1f).clickable(onClick = onOpen).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(48.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
            if (ch.icon != null) AsyncImage(ch.icon, null, Modifier.fillMaxSize().padding(4.dp), contentScale = ContentScale.Fit)
        }
        Column(Modifier.weight(1f)) {
            Text(p.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                "${GuideLayout.dayLabel(p.start, now)} ${hhmm(p.start)} – ${hhmm(p.stop)} · ${ch.name}",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
            )
            if (phase == GuideLayout.Phase.NOW) {
                LinearProgressIndicator(progress = { GuideCursor.progress(p, now) }, modifier = Modifier.fillMaxWidth(0.6f).padding(top = 3.dp))
            }
        }
        if (reminded) Icon(Icons.Default.Notifications, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
        Text(action, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
    }
}
