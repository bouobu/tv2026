package io.tv2026.android.core.data

import android.content.SharedPreferences
import io.tv2026.android.core.db.CatalogDao
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressDao
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.SeriesEntity
import io.tv2026.android.core.db.TrendingDao
import io.tv2026.android.core.db.VodStreamEntity
import io.tv2026.android.core.net.TmdbClient
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.security.TmdbKeyStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** A film or episode started and not finished, for "Continuer à regarder". */
data class ContinueItem(
    val kind: MediaKind,
    val id: Long,
    /** Clean title of the film or series. */
    val title: String,
    /** Episode line for series. */
    val subtitle: String?,
    val image: String?,
    val positionMs: Long,
    val durationMs: Long,
    private val ext: String,
    private val playTitle: String,
    /** Series of an episode: "en cours" opens its page. */
    val parentId: Long?,
    /** Watched to the end (stays until removed by hand). */
    val finished: Boolean = false,
    /** Series: its title group (all copies), for its new episodes. */
    val groupKey: String? = null,
    /** Series: new episodes not watched yet. */
    val newEpisodes: Int = 0,
) {
    /** Next episode of the series, not started yet. */
    val upNext: Boolean get() = !finished && positionMs == 0L

    val progress: Float get() = when {
        finished -> 1f
        durationMs > 0 -> (positionMs.toFloat() / durationMs).coerceIn(0f, 1f)
        else -> 0f
    }

    /** Playing it resumes at the saved position (the player reads it). */
    fun request() = PlayRequest(
        if (kind == MediaKind.MOVIE) PlayKind.MOVIE else PlayKind.EPISODE,
        id, ext, playTitle, subtitle, parentId = parentId, image = image,
    )
}

/** At most [max] films and [max] series, the most recent first whatever their kind. */
internal fun List<ContinueItem>.capPerKind(max: Int): List<ContinueItem> {
    val kept = HashMap<MediaKind, Int>()
    return filter { kept.merge(it.kind, 1, Int::plus)!! <= max }
}

/**
 * The Accueil screen: what the user is watching, and (with a TMDB key) the
 * week's trending titles that the provider has.
 */
class HomeRepository(
    private val progressDao: ProgressDao,
    private val catalogDao: CatalogDao,
    private val trendingDao: TrendingDao,
    private val keyStore: TmdbKeyStore,
    private val cache: SharedPreferences,
    private val clientFactory: (String) -> TmdbClient = { TmdbClient(it) },
    /** Providers set up: cards of a removed one are not shown (they could not play). */
    private val providers: Flow<Set<Int>> = kotlinx.coroutines.flow.flowOf(setOf(0)),
    private val now: () -> Long = System::currentTimeMillis,
) {
    val continueWatching: Flow<List<ContinueItem>> =
        kotlinx.coroutines.flow.combine(progressDao.observeRecent(RECENT_SCAN), providers) { all, known ->
            all.filter { ProviderIds.provider(it.mediaId) in known }
        }.map { rows ->
            val seenSeries = HashSet<String>()
            rows.mapNotNull { r ->
                when (r.kind) {
                    MediaKind.MOVIE -> movieItem(r, catalogDao.vod(r.mediaId))
                    // One entry per series (all its copies: several providers): its most recent
                    // episode. Rows saved before v5 lack the series id / extension and cannot be
                    // replayed from here.
                    MediaKind.EPISODE -> r.parentId?.takeIf { r.ext.isNotEmpty() }?.let { id ->
                        val s = catalogDao.series(id)
                        if (seenSeries.add(s?.groupKey?.takeIf { it.isNotEmpty() } ?: "id:$id")) episodeItem(r, s) else null
                    }
                }
            }.capPerKind(MAX_CONTINUE)
        }

    private fun movieItem(r: ProgressEntity, v: VodStreamEntity?): ContinueItem? {
        val ext = r.ext.ifEmpty { v?.containerExtension.orEmpty() }
        if (ext.isEmpty()) return null
        return ContinueItem(
            MediaKind.MOVIE, r.mediaId, v?.displayName?.ifEmpty { null } ?: v?.name ?: r.title, null,
            r.image ?: v?.streamIcon, r.positionMs, r.durationMs, ext, r.title, null, r.finished,
        )
    }

    private fun episodeItem(r: ProgressEntity, s: SeriesEntity?) = ContinueItem(
        MediaKind.EPISODE, r.mediaId, s?.displayName?.ifEmpty { null } ?: s?.name ?: r.title, r.subtitle,
        r.image ?: s?.cover, r.positionMs, r.durationMs, r.ext, r.title, r.parentId, r.finished,
        groupKey = s?.groupKey?.takeIf { it.isNotEmpty() },
    )

    /**
     * Series: one card stands for the whole series, so every episode position goes — removing
     * only the latest one would let an older episode take its place on the next refresh.
     */
    suspend fun removeContinue(item: ContinueItem) {
        val series = item.parentId
        // All copies: the card stands for the title, whichever provider's copy was watched.
        if (item.kind == MediaKind.EPISODE && series != null) {
            (catalogDao.seriesCopyIds(series) + series).distinct().forEach { progressDao.deleteSeriesEpisodes(it) }
        }
        else progressDao.delete(item.kind, item.id)
    }

    // ------------------------------------------------------------ trending

    val hasTmdbKey: StateFlow<Boolean> = keyStore.hasKey
    val trendingMovies: Flow<List<VodStreamEntity>> = trendingDao.movies(MAX_TRENDING)
    val trendingSeries: Flow<List<SeriesEntity>> = trendingDao.series(MAX_TRENDING)

    private val refreshLock = Mutex()

    /** Fetches the trending lists at most every [STALE_MS] unless [force]. Errors are returned, not thrown. */
    suspend fun refreshTrending(force: Boolean = false): Result<Unit> = refreshLock.withLock {
        val key = keyStore.get() ?: return Result.success(Unit)
        if (!force && now() - cache.getLong(K_FETCHED, 0) < STALE_MS) return Result.success(Unit)
        runCatching {
            val c = clientFactory(key)
            val movies = c.trending(TmdbClient.Media.MOVIE, PAGES)
            val shows = c.trending(TmdbClient.Media.TV, PAGES)
            trendingDao.replace(CatalogKind.VOD, movies)
            trendingDao.replace(CatalogKind.SERIES, shows)
            cache.edit().putLong(K_FETCHED, now()).apply()
        }
    }

    /** Checks the key against TMDB, then stores it and fetches the lists. */
    suspend fun saveTmdbKey(key: String): Result<Unit> = runCatching {
        clientFactory(key.trim()).trending(TmdbClient.Media.MOVIE, 1)
        keyStore.set(key)
        refreshTrending(force = true).getOrThrow()
    }

    /** The error is returned, not thrown: the storage may refuse the write. */
    suspend fun clearTmdbKey(): Result<Unit> = runCatching {
        keyStore.clear()
        trendingDao.clear()
        cache.edit().remove(K_FETCHED).apply()
    }

    private companion object {
        const val RECENT_SCAN = 200
        const val MAX_CONTINUE = 20
        const val MAX_TRENDING = 30
        /** 5 pages × 20 = the top 100 of the week; usually 30+ are in a big catalogue. */
        const val PAGES = 5
        const val STALE_MS = 12 * 60 * 60 * 1000L
        const val K_FETCHED = "trending.fetchedAt"
    }
}
