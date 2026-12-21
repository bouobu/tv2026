package io.tv2026.android.ui.common

import androidx.compose.foundation.focusGroup
import androidx.compose.ui.focus.focusProperties
import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.dp
import io.tv2026.android.core.settings.UiMode

/** True when the TV layout is in use (side menu, bigger posters, overscan margins). */
val LocalTvMode = compositionLocalOf { false }

/** Android TV / Google TV boxes (Homatics…): leanback feature or TV UI mode. */
fun isTvDevice(context: Context): Boolean {
    val ui = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    return ui?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
}

fun useTvLayout(mode: UiMode, context: Context): Boolean = when (mode) {
    UiMode.AUTO -> isTvDevice(context)
    UiMode.PHONE -> false
    UiMode.TV -> true
}

/**
 * Makes the remote-control focus obvious: a primary-colour outline and a slight
 * zoom on the focused element. Put it BEFORE clickable/selectable in the chain
 * (it watches the focus of what follows). Invisible on touch screens, where
 * nothing is focused.
 */
/**
 * TV: where the focus goes when a page is entered from the side menu. Every [tvFocus] /
 * [tvTextField] element of a tab's page registers here, in composition order, and leaves when
 * it is disposed. [target]: the element focused last in this page if it is still there (back
 * to where you were), else the first one (the top: search field, first field, first card).
 */
class PageFocus {
    private val elements = ArrayList<androidx.compose.ui.focus.FocusRequester>()
    private var last: androidx.compose.ui.focus.FocusRequester? = null

    internal fun add(r: androidx.compose.ui.focus.FocusRequester) { elements += r }
    internal fun remove(r: androidx.compose.ui.focus.FocusRequester) { elements -= r; if (last === r) last = null }
    internal fun focused(r: androidx.compose.ui.focus.FocusRequester) { last = r }

    /** null when the page has nothing to focus. */
    fun target(): androidx.compose.ui.focus.FocusRequester? = last ?: elements.firstOrNull()

    // Back from a detail page: the page is composed anew, the focus must go back to the
    // card that was opened ([tvReturnFocus]), not to the side menu.
    internal var lastKey: String? = null
    internal var returnKey by mutableStateOf<String?>(null)
    /** Bumped by [arm]: only cards composed after it (the page coming back) take the focus. */
    internal var armCount = 0

    /** Before opening a detail page from this page. */
    fun arm() { returnKey = lastKey; armCount++ }

    /** Entering the page from the menu: its own rule applies (where the focus was, or the top). */
    fun disarm() { returnKey = null }
}

/**
 * TV, on a card that opens a detail page: coming back from that page puts the focus back on
 * it. [key]: unique within the page.
 */
fun Modifier.tvReturnFocus(key: Any): Modifier = composed {
    val page = LocalPageFocus.current
    if (!LocalTvMode.current || page == null) return@composed this
    val k = key.toString()
    val me = remember { androidx.compose.ui.focus.FocusRequester() }
    val born = remember { page.armCount }
    var focused by remember { mutableStateOf(false) }
    val mine = page.returnKey == k && born == page.armCount
    LaunchedEffect(mine) {
        if (!mine) return@LaunchedEffect
        // The card may not be placed yet (list restoring its position): retry for 2 s.
        val deadline = System.nanoTime() + 2_000_000_000L
        while (!focused && page.returnKey == k && System.nanoTime() < deadline) {
            runCatching { me.requestFocus() }
            androidx.compose.runtime.withFrameNanos { }
        }
        if (page.returnKey == k) page.returnKey = null
    }
    this.focusRequester(me).onFocusChanged {
        focused = it.hasFocus
        if (it.hasFocus) {
            page.lastKey = k
            if (page.returnKey == k && born == page.armCount) page.returnKey = null
        }
    }
}

/**
 * Focuses this element once when it appears, if [enabled] (TV only): a choice list opens
 * on the current choice. Retries for 1 s because a dialog's window and a lazy list's items
 * may not be ready on the first frame.
 *
 * In a lazy list, an item scrolled away and back is composed anew and would take the focus
 * again (going up a grid jumped to its first poster): [onDone] is called once it has the
 * focus, for the caller to turn [enabled] off. The modifier keeps the same shape either way,
 * so turning it off doesn't disturb the focus.
 */
fun Modifier.tvInitialFocus(enabled: Boolean, onDone: (() -> Unit)? = null): Modifier = composed {
    if (!LocalTvMode.current) return@composed this
    val me = remember { androidx.compose.ui.focus.FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    /** A key pressed here: the user has taken over, the focus is never pulled back. */
    var acted by remember { mutableStateOf(false) }
    LaunchedEffect(enabled) {
        // Already focused when turned on (the card just clicked): nothing to do, and [onDone]
        // must not undo what the caller just set (where to come back to).
        if (!enabled || focused) return@LaunchedEffect
        acted = false
        // For the whole second, not just until the first success: the element that opened this
        // one may vanish meanwhile (a button replaced by a form) and the focus fall elsewhere.
        val deadline = System.nanoTime() + 1_000_000_000L
        var got = false
        while (!acted && System.nanoTime() < deadline) {
            if (!focused) runCatching { me.requestFocus() } else got = true
            androidx.compose.runtime.withFrameNanos { }
        }
        if (got || focused) onDone?.invoke()
    }
    this.focusRequester(me)
        .onFocusChanged { focused = it.hasFocus }
        .onPreviewKeyEvent { if (it.type == KeyEventType.KeyDown) acted = true; false }
}

/** Provided around the pages of the tabs (not the side menu, not detail pages). */
val LocalPageFocus = androidx.compose.runtime.staticCompositionLocalOf<PageFocus?> { null }

@Composable
private fun Modifier.pageFocusElement(): Modifier {
    val page = LocalPageFocus.current ?: return this
    val me = remember { androidx.compose.ui.focus.FocusRequester() }
    androidx.compose.runtime.DisposableEffect(page) { page.add(me); onDispose { page.remove(me) } }
    return this.focusRequester(me).onFocusChanged { if (it.isFocused || it.hasFocus) page.focused(me) }
}

fun Modifier.tvFocus(
    shape: Shape = RoundedCornerShape(8.dp),
    zoom: Float = 1.05f,
    /** Draw the outline inside the bounds, for elements whose parent clips (side menu). */
    inside: Boolean = false,
    /** Outline only when this element itself is focused, not a button inside it. */
    selfOnly: Boolean = false,
): Modifier = composed {
    var focused by remember { mutableStateOf(false) }
    val color = MaterialTheme.colorScheme.primary
    this
        .pageFocusElement()
        .onFocusChanged { focused = if (selfOnly) it.isFocused else it.hasFocus }
        .then(
            if (!focused) Modifier
            else Modifier.scale(zoom).drawWithContent {
                drawContent()
                // Drawn just outside the element so it never hides its edges (text…).
                val stroke = 3.dp.toPx()
                val grow = if (inside) -stroke / 2 else 3.dp.toPx() + stroke / 2
                val outline = shape.createOutline(
                    Size(size.width + 2 * grow, size.height + 2 * grow), layoutDirection, this,
                )
                translate(-grow, -grow) { drawOutline(outline, color, style = Stroke(stroke)) }
            },
        )
}

/** On TV the keyboard must not pop up just because the focus passes over a field. */
@Composable
fun tvKeyboard(base: KeyboardOptions = KeyboardOptions.Default): KeyboardOptions =
    if (LocalTvMode.current) base.copy(showKeyboardOnFocus = false) else base

/** Edit state of a text field on TV: read-only (no keyboard) until OK is pressed. */
@Stable
class TvField internal constructor(private val tv: Boolean) {
    internal var editing by mutableStateOf(false)
    /** Pass to the field's `readOnly`: no input session, hence no keyboard, while browsing. */
    val readOnly: Boolean get() = tv && !editing
}

@Composable
fun rememberTvField(): TvField {
    val tv = LocalTvMode.current
    return remember(tv) { TvField(tv) }
}

/**
 * Remote-friendly text field: the arrows leave the field instead of moving the
 * cursor; OK switches it to editing and opens the keyboard; leaving it ends the
 * editing. Use with `readOnly = field.readOnly` and [tvKeyboard].
 */
fun Modifier.tvTextField(field: TvField): Modifier = composed {
    if (!LocalTvMode.current) return@composed this
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(field.editing) {
        if (field.editing) { delay(80); keyboard?.show() }
    }
    this.pageFocusElement()
        .onFocusChanged { if (!it.isFocused) field.editing = false }
        .onPreviewKeyEvent { e ->
            val handled = e.key in TV_FIELD_KEYS
            if (!handled) return@onPreviewKeyEvent false
            val arrow = e.key in TV_ARROWS
            // Arrows handed over by the open keyboard (Gboard after its microphone): they belong
            // to the text, left/right move the cursor to correct it. Never leave the field (nor
            // close the keyboard) on them: Gboard, losing its window in the middle of a press,
            // never sees the release and repeats the arrow forever. Back closes the keyboard,
            // then the arrows leave the field as usual.
            if (arrow && field.editing && e.fromSoftKeyboard) return@onPreviewKeyEvent false
            // While typing, the keyboard (Gboard) hands the arrows over to the app (after its
            // microphone, notably), repeating them itself while the key is held. Leaving the
            // field on the press closed the keyboard before the release: Gboard never saw it and
            // kept sending "left" 20 times a second, to the whole box. So while typing, the
            // field is left on the release, once the keyboard has seen the whole press; its own
            // repeats are ignored.
            val onRelease = arrow && field.editing
            val act = if (onRelease) e.type == KeyEventType.KeyUp else e.type == KeyEventType.KeyDown
            // The other half of the press is swallowed, so the field never reacts to half a press.
            if (!act || (onRelease && e.nativeKeyEvent.repeatCount > 0)) return@onPreviewKeyEvent true
            if (onRelease) {
                keyboard?.hide()
                field.editing = false
            }
            when (e.key) {
                Key.DirectionDown -> focus.moveFocus(FocusDirection.Down)
                Key.DirectionUp -> focus.moveFocus(FocusDirection.Up)
                // Left/right reach the side menu and the field's ✕ / micro buttons.
                Key.DirectionLeft -> focus.moveFocus(FocusDirection.Left)
                Key.DirectionRight -> focus.moveFocus(FocusDirection.Right)
                else -> {
                    if (field.editing) keyboard?.show() else field.editing = true
                }
            }
            true
        }
        // What the text did not use (up/down, left at the start…) must not move the focus either.
        .onKeyEvent { e -> e.key in TV_ARROWS && field.editing && e.fromSoftKeyboard }
}

private val androidx.compose.ui.input.key.KeyEvent.fromSoftKeyboard: Boolean
    get() = nativeKeyEvent.flags and android.view.KeyEvent.FLAG_SOFT_KEYBOARD != 0

private val TV_ARROWS = setOf(Key.DirectionDown, Key.DirectionUp, Key.DirectionLeft, Key.DirectionRight)

private val TV_FIELD_KEYS = setOf(
    Key.DirectionDown, Key.DirectionUp, Key.DirectionLeft, Key.DirectionRight,
    Key.DirectionCenter, Key.Enter, Key.NumPadEnter,
)

/**
 * TV: Back pressed inside a long list runs [onBack] — scroll to the top and focus the
 * search field — instead of leaving the page. Only while the focus is in this list,
 * so Back on the search field still goes to the side menu.
 */
fun Modifier.tvBackToTop(onBack: suspend () -> Unit): Modifier = composed {
    if (!LocalTvMode.current) return@composed this
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    onPreviewKeyEvent { e ->
        if (e.key != Key.Back) return@onPreviewKeyEvent false
        // The activity acts on the release; swallow both halves of the press.
        if (e.type == KeyEventType.KeyUp) scope.launch { runCatching { onBack() } }
        true
    }
}

/** Focus requesters of a lazy grid's composed items, by index (see [tvGridItem]). */
class TvGridFocus internal constructor(
    /** Outlives the items: the one a move starts from may scroll away and be disposed mid-move. */
    internal val scope: kotlinx.coroutines.CoroutineScope,
) {
    internal val items = HashMap<Int, androidx.compose.ui.focus.FocusRequester>()
}

@Composable
fun rememberTvGridFocus(): TvGridFocus {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    return remember(scope) { TvGridFocus(scope) }
}

/**
 * TV, on the wrapper of a lazy grid item: up/down go exactly one row, same column. Compose's
 * own search picks the first card of the next row when that row is not composed yet (tall
 * posters: the next row is entirely below the screen). Not-yet-composed target: scroll one row,
 * then focus it. From the first row, "up" keeps the default (chips, search field, a header).
 * [first]: grid index of item 0, when full-width headers come before the items.
 */
fun Modifier.tvGridItem(
    index: Int,
    state: androidx.compose.foundation.lazy.grid.LazyGridState,
    grid: TvGridFocus,
    first: Int = 0,
): Modifier = composed {
    if (!LocalTvMode.current) return@composed this
    val me = remember { androidx.compose.ui.focus.FocusRequester() }
    androidx.compose.runtime.DisposableEffect(index) {
        grid.items[index] = me
        onDispose { if (grid.items[index] === me) grid.items.remove(index) }
    }
    this.focusRequester(me).onPreviewKeyEvent { e ->
        val dir = when (e.key) { Key.DirectionDown -> 1; Key.DirectionUp -> -1; else -> 0 }
        if (dir == 0 || e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
        val info = state.layoutInfo
        // Grid items only (not the headers), by their index among the items.
        val visible = info.visibleItemsInfo.filter { it.index >= first }
        val cols = (visible.maxOfOrNull { it.column } ?: return@onPreviewKeyEvent false) + 1
        val total = info.totalItemsCount - first
        var target = index + dir * cols
        if (target < 0) return@onPreviewKeyEvent false
        if (target >= total) {
            target = total - 1
            if (target / cols == index / cols) return@onPreviewKeyEvent true // already on the last row
        }
        grid.scope.launch {
            if (grid.items[target] == null) {
                // One row further: an item's height plus the gap between rows.
                val a = visible.firstOrNull { it.index == index + first }
                val b = visible.firstOrNull { it.row == (a?.row ?: 0) + 1 } ?: visible.firstOrNull { it.row == (a?.row ?: 0) - 1 }
                val stride = if (a != null && b != null) kotlin.math.abs(b.offset.y - a.offset.y) else (a?.size?.height ?: 0)
                state.scrollBy((dir * stride).toFloat())
                repeat(4) { if (grid.items[target] == null) androidx.compose.runtime.withFrameNanos { } }
            }
            grid.items[target]?.let { runCatching { it.requestFocus() } }
        }
        true
    }
}

/**
 * TV: a row of category chips entered from above (search) or below (grid) lands on the
 * selected chip — not on whichever chip happens to be geometrically nearest (or, from the
 * wide search field, straight on the grid below).
 */
class TvChipRow {
    internal val selected = androidx.compose.ui.focus.FocusRequester()
    /**
     * Selected chips on screen. A count, not a flag: when the selection moves, the new chip
     * arrives before the old one leaves, and a flag cleared by the old one hid the new one.
     */
    private var shown = 0
    internal val selectedShown get() = shown > 0
    internal fun selectedEntered() { shown++ }
    internal fun selectedLeft() { shown = (shown - 1).coerceAtLeast(0) }
}

@Composable
fun rememberTvChipRow() = remember { TvChipRow() }

@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
fun Modifier.tvChipRow(row: TvChipRow): Modifier =
    this.focusProperties { enter = { if (row.selectedShown) row.selected else androidx.compose.ui.focus.FocusRequester.Default } }
        .focusGroup()

/** On the search field above a [tvChipRow]: "down" goes to the selected chip. */
fun Modifier.tvAboveChips(row: TvChipRow): Modifier =
    this.focusProperties { down = if (row.selectedShown) row.selected else androidx.compose.ui.focus.FocusRequester.Default }

/** On the selected chip of a [tvChipRow]. */
@Composable
fun Modifier.tvSelectedChip(row: TvChipRow, selected: Boolean): Modifier {
    if (!selected) return this
    androidx.compose.runtime.DisposableEffect(row) { row.selectedEntered(); onDispose { row.selectedLeft() } }
    return this.focusRequester(row.selected)
}

/**
 * TV: scrolling inside [content] only brings the focused element fully into view, with a
 * margin for its zoom and outline, and no further. Compose's TV default puts every focused
 * element at 30 % of the height: tall posters then hung below the screen edge (title cut
 * off), and the list jumped on each move.
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun TvKeepFocusedVisible(content: @Composable () -> Unit) {
    if (!LocalTvMode.current) return content()
    val margin = with(androidx.compose.ui.platform.LocalDensity.current) { 12.dp.toPx() }
    val spec = remember(margin) {
        object : androidx.compose.foundation.gestures.BringIntoViewSpec {
            override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
                // The focused element is drawn 5 % larger (tvFocus zoom, from its centre) than
                // the size given here.
                val grow = size * 0.05f
                val start = offset - margin - grow / 2
                val end = offset + size + grow / 2 + margin - containerSize
                return when {
                    // Can't fit (poster about as tall as the screen): always keep its bottom (the
                    // title) on screen. Not "whichever edge is out": once the bottom was aligned
                    // the top was out, the next move aligned the top, and so on — a jump each move.
                    end - start > containerSize -> end
                    start < 0 -> start
                    end > 0 -> end
                    else -> 0f
                }
            }
        }
    }
    androidx.compose.runtime.CompositionLocalProvider(
        androidx.compose.foundation.gestures.LocalBringIntoViewSpec provides spec,
        content = content,
    )
}
