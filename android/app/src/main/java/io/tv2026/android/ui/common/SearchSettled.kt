package io.tv2026.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay

/** Typing pause before the catalogue is searched. */
const val SEARCH_DEBOUNCE_MS = 250L
/** Longer than [SEARCH_DEBOUNCE_MS]: by then the lists are loading, or done, for the text shown. */
const val SEARCH_SETTLED_MS = 500L
/** The actors come from the internet: past this, "Aucun résultat" no longer waits for them. */
const val SEARCH_ACTORS_MS = 3_000L

/**
 * Whether an empty list can be trusted for [query]. Until the typing pause is over, the lists
 * are still those of the previous text, "not loading" and maybe empty: "Aucun résultat" showed
 * for a moment before the results.
 */
@Composable
fun rememberSearchSettled(query: String, after: Long = SEARCH_SETTLED_MS): Boolean {
    var settled by remember(query, after) { mutableStateOf(false) }
    LaunchedEffect(query, after) { delay(after); settled = true }
    return settled
}
