package io.tv2026.android.core.data

import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.db.GenreDao
import io.tv2026.android.core.db.GenreLookupEntity
import io.tv2026.android.core.db.GenreTodo
import io.tv2026.android.core.db.TitleGenreEntity
import io.tv2026.android.core.net.TmdbClient
import io.tv2026.android.core.net.TmdbException
import io.tv2026.android.core.security.TmdbKeyStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Fills in the TMDB genres of the catalogue's titles, in the background (see core/db/Genres.kt).
 *
 * Each title group is looked up once: by the TMDB id the provider gave, else by a title
 * search accepted only when the title matches. Series and films alternate, newest first, so
 * what the user is likely to browse is ready early. Paced below TMDB's rate limit.
 * Stops on a refused key or when TMDB stays unreachable; the next [start] resumes
 * (app start, back on screen, after a catalogue update).
 */
class GenreIndexer(
    private val dao: GenreDao,
    private val keyStore: TmdbKeyStore,
    private val scope: CoroutineScope,
    private val clientFactory: (String) -> TmdbClient = { TmdbClient(it) },
    private val now: () -> Long = System::currentTimeMillis,
    /** Minimum time between two TMDB requests, all workers together. */
    private val spacingMs: Long = 30,
) {
    /** Titles of one kind already looked up (this pass and earlier ones), out of all of them. */
    data class Progress(val done: Int, val total: Int)

    private val _progress = MutableStateFlow<Map<CatalogKind, Progress>>(emptyMap())
    /** Per kind, while a pass runs; empty when idle. */
    val progress: StateFlow<Map<CatalogKind, Progress>> = _progress.asStateFlow()

    private val _active = MutableStateFlow(false)
    /** A pass is running (the app keeps a foreground service up meanwhile). */
    val active: StateFlow<Boolean> = _active.asStateFlow()

    private val running = AtomicBoolean(false)
    private val again = AtomicBoolean(false)

    /** Starts a pass if none is running; one running picks up new titles with a second pass. */
    fun start() {
        again.set(true)
        if (!running.compareAndSet(false, true)) return
        _active.value = true
        scope.launch {
            try {
                while (again.getAndSet(false)) {
                    runCatching { pass() }.onFailure {
                        android.util.Log.w("TV2026Genres", "Genre lookup stopped: ${it::class.simpleName}")
                        again.set(false)
                    }
                }
            } finally {
                _progress.value = emptyMap()
                running.set(false)
                _active.value = false
            }
        }
    }

    /** Runs one pass to the end (tests; [start] in the app). */
    suspend fun pass() {
        val key = keyStore.get() ?: return
        val client = clientFactory(key)
        pace(); dao.replaceNames(CatalogKind.SERIES, client.genreNames(TmdbClient.Media.TV))
        pace(); dao.replaceNames(CatalogKind.VOD, client.genreNames(TmdbClient.Media.MOVIE))
        dao.forgetNotFound(now() - RETRY_NOT_FOUND_MS)
        dao.prune()
        val series = dao.seriesTodo()
        val films = dao.vodTodo()
        // One series, one film, and so on: both lists get genres from the start (series first
        // made films wait for the whole series catalogue). Newest first within each.
        val todo = ArrayList<Pair<CatalogKind, GenreTodo>>(series.size + films.size)
        for (i in 0 until maxOf(series.size, films.size)) {
            series.getOrNull(i)?.let { todo += CatalogKind.SERIES to it }
            films.getOrNull(i)?.let { todo += CatalogKind.VOD to it }
        }
        if (todo.isEmpty()) return
        val t0 = now()
        // Counted from what earlier passes already found: a pass picks up where the last one stopped.
        val done = mapOf(
            CatalogKind.SERIES to AtomicInteger(dao.lookedUp(CatalogKind.SERIES)),
            CatalogKind.VOD to AtomicInteger(dao.lookedUp(CatalogKind.VOD)),
        )
        val total = mapOf(
            CatalogKind.SERIES to done.getValue(CatalogKind.SERIES).get() + series.size,
            CatalogKind.VOD to done.getValue(CatalogKind.VOD).get() + films.size,
        )
        fun publish() { _progress.value = total.mapValues { (k, t) -> Progress(done.getValue(k).get(), t) } }
        publish()
        val failures = AtomicInteger()
        val buffer = ArrayList<Pair<CatalogKind, Found>>()
        val bufferLock = Mutex()
        suspend fun flush() = bufferLock.withLock {
            buffer.groupBy({ it.first }, { it.second }).forEach { (kind, rows) ->
                dao.save(
                    kind,
                    rows.map { GenreLookupEntity(kind, it.groupKey, it.tmdbId, now()) },
                    rows.flatMap { r -> r.genres.distinct().map { TitleGenreEntity(kind, r.groupKey, it) } },
                )
            }
            buffer.clear()
        }
        try { coroutineScope {
            val queue = Channel<Pair<CatalogKind, GenreTodo>>(Channel.UNLIMITED)
            todo.forEach { queue.trySend(it) }
            queue.close()
            repeat(WORKERS) {
                launch {
                    for ((kind, t) in queue) {
                        if (!keyStore.hasKey.value) break // key removed in Réglages
                        val found = try {
                            lookup(client, kind, t).also { failures.set(0) }
                        } catch (e: TmdbException) {
                            // Refused key: stop now. Unreachable: give up after a run of failures, a
                            // pause apart — back from a freeze, every request in flight fails at once.
                            if (e.authFailed || failures.incrementAndGet() >= MAX_FAILURES) throw e
                            delay(FAILURE_PAUSE_MS)
                            null
                        }
                        if (found != null) {
                            val full = bufferLock.withLock { buffer += kind to found; buffer.size >= BATCH }
                            if (full) flush()
                        }
                        done.getValue(kind).incrementAndGet()
                        publish()
                    }
                }
            }
        } } finally {
            // What was found before a stop is kept.
            kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { flush() }
        }
        android.util.Log.i("TV2026Genres", "Genres: ${todo.size} titles in ${(now() - t0) / 1000} s")
    }

    private data class Found(val groupKey: String, val tmdbId: Long?, val genres: List<Int>)

    private suspend fun lookup(client: TmdbClient, kind: CatalogKind, t: GenreTodo): Found {
        val media = if (kind == CatalogKind.VOD) TmdbClient.Media.MOVIE else TmdbClient.Media.TV
        t.groupKey.removePrefix("tmdb:").takeIf { it != t.groupKey }?.toLongOrNull()?.let { id ->
            pace()
            client.genresOf(media, id)?.let { return Found(t.groupKey, id, it) }
        }
        val title = t.title.trim()
        if (title.isEmpty()) return Found(t.groupKey, null, emptyList())
        pace()
        var hit = pickHit(title, t.year, client.search(media, title, t.year))
        // The provider's year is sometimes off by one (release vs. festival year): once more without it.
        if (hit == null && t.year != null) {
            pace()
            hit = pickHit(title, t.year, client.search(media, title, null))
        }
        return Found(t.groupKey, hit?.id, hit?.genreIds.orEmpty())
    }

    private val paceLock = Mutex()
    private var nextAt = 0L

    private suspend fun pace() {
        val wait = paceLock.withLock {
            val t = System.nanoTime() / 1_000_000
            val at = maxOf(t, nextAt)
            nextAt = at + spacingMs
            at - t
        }
        if (wait > 0) delay(wait)
    }

    companion object {
        private const val WORKERS = 6
        private const val BATCH = 50
        private const val MAX_FAILURES = 10
        private const val FAILURE_PAUSE_MS = 3_000L
        private const val RETRY_NOT_FOUND_MS = 30L * 24 * 60 * 60 * 1000

        /**
         * The search result that is this title: same title (accents, case and punctuation
         * ignored), in TMDB's French title or the original one, and, when the year is known,
         * released within a year of it. Null rather than a guess.
         */
        fun pickHit(title: String, year: Int?, hits: List<TmdbClient.Hit>): TmdbClient.Hit? {
            val want = SearchText.normalize(title)
            if (want.isEmpty()) return null
            return hits.firstOrNull { h ->
                (SearchText.normalize(h.title) == want || SearchText.normalize(h.originalTitle) == want) &&
                    (year == null || h.year == null || kotlin.math.abs(h.year - year) <= 1)
            }
        }
    }
}
