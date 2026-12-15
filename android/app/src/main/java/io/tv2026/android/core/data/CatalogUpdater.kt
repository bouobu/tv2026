package io.tv2026.android.core.data

import android.content.SharedPreferences
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** [failed]: providers that couldn't be reached (their previous catalogue is kept). */
data class UpdateSummary(val films: Int, val series: Int, val channels: Int, val failed: List<String> = emptyList())

/**
 * "Tout mettre à jour" (films, séries, chaînes), by hand from Réglages or on its own when the
 * last update is older than the chosen delay. One update at a time.
 */
class CatalogUpdater(
    private val catalog: CatalogRepository,
    private val prefs: SharedPreferences,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    /** Runs after each successful update (the genre lookup of new titles). */
    private val afterUpdate: () -> Unit = {},
) {
    private val mutex = Mutex()
    private val scheduled = java.util.concurrent.atomic.AtomicBoolean(false)

    private val _running = MutableStateFlow(false)
    val running: StateFlow<Boolean> = _running.asStateFlow()

    private val _lastAt = MutableStateFlow(prefs.getLong(K_LAST, 0))
    /** End of the last successful update (0: never). */
    val lastAt: StateFlow<Long> = _lastAt.asStateFlow()

    /** Errors are thrown (Réglages shows them). */
    suspend fun updateAll(): UpdateSummary = mutex.withLock {
        _running.value = true
        try {
            // Films (the big one) alongside séries then Direct: their downloads overlap the film
            // grouping instead of waiting for it. Two lists at most in memory at once.
            val (vod, rest) = coroutineScope {
                val vod = async { catalog.refreshVod() }
                val rest = async { catalog.refreshSeries() to catalog.refreshLive() }
                vod.await() to rest.await()
            }
            val t = now()
            prefs.edit().putLong(K_LAST, t).apply()
            _lastAt.value = t
            afterUpdate()
            UpdateSummary(
                vod.items, rest.first.items, rest.second.items,
                (vod.failed + rest.first.failed + rest.second.failed).distinct(),
            )
        } finally {
            _running.value = false
        }
    }

    /**
     * Starts an update in the background if one is due: provider set, automatic updates on,
     * last one older than [everyHours]. A failure is silent and tried again at the next check.
     */
    fun updateIfDue(everyHours: Int) {
        if (everyHours <= 0 || mutex.isLocked || !catalog.credentials.value.configured) return
        if (now() - _lastAt.value < everyHours * HOUR_MS) return
        if (!scheduled.compareAndSet(false, true)) return
        scope.launch {
            try {
                runCatching { updateAll() }
                    .onFailure { android.util.Log.w("TV2026", "Automatic catalogue update failed: ${it::class.simpleName}") }
            } finally {
                scheduled.set(false)
            }
        }
    }

    private companion object {
        const val K_LAST = "catalog.lastUpdate"
        const val HOUR_MS = 60 * 60 * 1000L
    }
}
