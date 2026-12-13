package io.tv2026.android.core.data

import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import androidx.paging.Pager
import androidx.paging.PagingConfig
import androidx.paging.PagingData
import io.tv2026.android.core.db.CatalogDao
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.db.CatalogQuery
import io.tv2026.android.core.db.CategoryEntity
import io.tv2026.android.core.db.LiveStreamEntity
import io.tv2026.android.core.db.SeriesEntity
import io.tv2026.android.core.db.SortOrder
import io.tv2026.android.core.db.VodStreamEntity
import io.tv2026.android.core.model.AccountInfo
import io.tv2026.android.core.model.Category
import io.tv2026.android.core.model.CredentialsStatus
import io.tv2026.android.core.model.EpgEntry
import io.tv2026.android.core.model.SeriesInfo
import io.tv2026.android.core.model.VodInfo
import io.tv2026.android.core.model.XtreamCredentials
import io.tv2026.android.core.net.XtreamClient
import io.tv2026.android.core.net.XtreamErrorKind
import io.tv2026.android.core.net.XtreamException
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.security.CredentialStore
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class RefreshResult(val categories: Int, val items: Int)

/**
 * Single entry point for provider metadata and the local cache — the Android
 * counterpart of the desktop catalog/series/live services + repos.
 * Refreshes fetch from the provider then atomically replace the cached rows;
 * the UI only ever reads from Room (paged), never the raw 26k-item lists.
 */
class CatalogRepository(
    private val dao: CatalogDao,
    private val credentialStore: CredentialStore,
    private val clientFactory: (XtreamCredentials) -> XtreamClient = { XtreamClient(it) },
) {
    private val _credentials = MutableStateFlow(credentialStore.status())
    val credentials: StateFlow<CredentialsStatus> = _credentials.asStateFlow()

    private fun client(): XtreamClient {
        val creds = credentialStore.get()
            ?: throw XtreamException(XtreamErrorKind.NO_CREDENTIALS, "No provider configured. Open Settings.")
        return clientFactory(creds)
    }

    /** Validates the credentials against the provider before storing them. */
    suspend fun saveCredentials(creds: XtreamCredentials): AccountInfo {
        val info = clientFactory(creds).getAccountInfo()
        credentialStore.set(creds)
        _credentials.value = credentialStore.status()
        return info
    }

    fun clearCredentials() {
        credentialStore.clear()
        _credentials.value = credentialStore.status()
    }

    suspend fun testConnection(): AccountInfo = client().getAccountInfo()

    // ------------------------------------------------------------ refresh

    // CPU-heavy (200k rows: parsing, grouping, normalising): never on the caller's thread —
    // on a TV box this froze the UI long enough for an ANR.
    suspend fun refreshVod(): RefreshResult = withContext(Dispatchers.Default) { coroutineScope {
        val c = client()
        val t = RefreshTimer("vod")
        val cats = async { c.getVodCategories() }
        val streams = async { c.getVodStreams() }
        val catRows = cats.await().toEntities(CatalogKind.VOD)
        val list = streams.await()
        t.lap("download+parse", list.size)
        val v = catRows.associate { it.categoryId to it.categoryName }.let { names ->
            Versions.group(list.map { Versions.Input(it.streamId, it.name, it.year, names[it.categoryId], it.tmdbId) })
        }
        val rows = parallelRows(list.size) { i ->
            val it = list[i]
            val o = v[i]
            VodStreamEntity(
                streamId = it.streamId, name = it.name, searchName = SearchText.normalize(it.name),
                streamIcon = it.streamIcon, rating = it.rating, containerExtension = it.containerExtension,
                categoryId = it.categoryId, year = it.year, addedAt = it.addedAt, tmdbId = it.tmdbId,
                groupKey = o.groupKey, displayName = o.displayName, versionLabel = o.label, versionRank = o.rank, versionCount = o.count,
                isPrimary = o.primary,
            )
        }
        t.lap("group+map", rows.size)
        dao.replaceVod(catRows, rows)
        t.lap("db", rows.size)
        RefreshResult(catRows.size, rows.size)
    } }

    suspend fun refreshSeries(): RefreshResult = withContext(Dispatchers.Default) { coroutineScope {
        val c = client()
        val t = RefreshTimer("series")
        val cats = async { c.getSeriesCategories() }
        val list = async { c.getSeries() }
        val catRows = cats.await().toEntities(CatalogKind.SERIES)
        val items = list.await()
        t.lap("download+parse", items.size)
        val v = catRows.associate { it.categoryId to it.categoryName }.let { names ->
            Versions.group(items.map { Versions.Input(it.seriesId, it.name, it.year, names[it.categoryId], it.tmdbId) })
        }
        val rows = parallelRows(items.size) { i ->
            val it = items[i]
            val o = v[i]
            SeriesEntity(
                seriesId = it.seriesId, name = it.name, searchName = SearchText.normalize(it.name),
                cover = it.cover, rating = it.rating, categoryId = it.categoryId, year = it.year,
                lastModified = it.lastModified, plot = it.plot, genre = it.genre, tmdbId = it.tmdbId,
                groupKey = o.groupKey, displayName = o.displayName, versionLabel = o.label, versionRank = o.rank, versionCount = o.count,
                isPrimary = o.primary,
            )
        }
        t.lap("group+map", rows.size)
        dao.replaceSeries(catRows, rows)
        t.lap("db", rows.size)
        RefreshResult(catRows.size, rows.size)
    } }

    // ------------------------------------------------------------ versions

    /**
     * After an app update that added grouping: group the cached catalogue without a network
     * refresh. Reads only the five columns grouping needs and writes back only the version
     * columns — loading 200k full rows at once runs a phone out of memory.
     */
    suspend fun regroupIfNeeded(): Unit = withContext(Dispatchers.Default) {
        if (dao.vodNeedsGrouping()) {
            val cats = dao.categoryList(CatalogKind.VOD).associate { it.categoryId to it.categoryName }
            val out = Versions.group(dao.vodGroupingRows().map { Versions.Input(it.id, it.name, it.year, cats[it.categoryId], it.tmdbId) })
            out.chunked(UPDATE_CHUNK).forEach { dao.setVodVersions(it) }
        }
        if (dao.seriesNeedsGrouping()) {
            val cats = dao.categoryList(CatalogKind.SERIES).associate { it.categoryId to it.categoryName }
            val out = Versions.group(dao.seriesGroupingRows().map { Versions.Input(it.id, it.name, it.year, cats[it.categoryId], it.tmdbId) })
            out.chunked(UPDATE_CHUNK).forEach { dao.setSeriesVersions(it) }
        }
    }

    /** All copies of a film, preferred first (a single-element list when it has none). */
    fun vodVersions(id: Long): Flow<List<VodStreamEntity>> = dao.vodVersions(id)
    fun seriesVersions(id: Long): Flow<List<SeriesEntity>> = dao.seriesVersions(id)

    suspend fun refreshLive(): RefreshResult = withContext(Dispatchers.Default) { coroutineScope {
        val c = client()
        val t = RefreshTimer("live")
        val cats = async { c.getLiveCategories() }
        val list = async { c.getLiveStreams() }
        val catRows = cats.await().toEntities(CatalogKind.LIVE)
        val raw = list.await()
        t.lap("download+parse", raw.size)
        val rows = parallelRows(raw.size) { i ->
            val it = raw[i]
            LiveStreamEntity(
                streamId = it.streamId, name = it.name, searchName = SearchText.normalize(it.name),
                icon = it.icon, number = it.number, epgChannelId = it.epgChannelId,
                categoryId = it.categoryId, hasArchive = it.hasArchive, position = i,
            )
        }
        t.lap("map", rows.size)
        dao.replaceLive(catRows, rows)
        t.lap("db", rows.size)
        RefreshResult(catRows.size, rows.size)
    } }

    // ------------------------------------------------------------ reads

    fun categories(kind: CatalogKind): Flow<List<CategoryEntity>> = dao.categories(kind)

    fun vodCount(): Flow<Int> = dao.vodCount()
    fun seriesCount(): Flow<Int> = dao.seriesCount()
    fun liveCount(): Flow<Int> = dao.liveCount()

    fun vodPager(categoryId: String?, search: String, sort: SortOrder, genreId: Int? = null): Flow<PagingData<VodStreamEntity>> =
        Pager(PAGING) {
            dao.vodPaging(CatalogQuery.build("vod_streams", categoryId, search, sort, "added_at", groupIdColumn = "stream_id",
                genre = genreId?.let { CatalogKind.VOD to it }))
        }.flow

    fun seriesPager(categoryId: String?, search: String, sort: SortOrder, genreId: Int? = null): Flow<PagingData<SeriesEntity>> =
        Pager(PAGING) {
            dao.seriesPaging(CatalogQuery.build("series", categoryId, search, sort, "last_modified", groupIdColumn = "series_id",
                genre = genreId?.let { CatalogKind.SERIES to it }))
        }.flow

    fun livePager(categoryId: String?, search: String): Flow<PagingData<LiveStreamEntity>> =
        Pager(PAGING) {
            dao.livePaging(CatalogQuery.build("live_streams", categoryId, search, SortOrder.PROVIDER, "position"))
        }.flow

    suspend fun vod(id: Long): VodStreamEntity? = dao.vod(id)
    suspend fun vodInfo(id: Long): VodInfo = client().getVodInfo(id)
    suspend fun seriesInfo(id: Long): SeriesInfo = client().getSeriesInfo(id).also { lastSeries = it }

    /** Last series opened: the player and "en cours" ask for it again right after the page. */
    @Volatile private var lastSeries: SeriesInfo? = null

    /** [seriesInfo], reusing the last one fetched when it is the same series. */
    suspend fun seriesInfoCached(id: Long): SeriesInfo = lastSeries?.takeIf { it.seriesId == id } ?: seriesInfo(id)
    suspend fun shortEpg(streamId: Long): List<EpgEntry> = client().getShortEpg(streamId, 2)

    /**
     * Stable (unsigned) provider URL for [req]. It embeds the credentials: hand
     * it straight to the player, never log, display or persist it.
     */
    fun mediaUrl(req: PlayRequest): String {
        val c = client()
        return when (req.kind) {
            PlayKind.MOVIE -> c.buildMovieUrl(req.id, req.ext)
            PlayKind.EPISODE -> c.buildEpisodeUrl(req.id, req.ext)
            PlayKind.LIVE -> c.buildLiveUrl(req.id, req.ext.ifBlank { "ts" })
        }
    }

    /** Provider URL of a download (credentials read now, never stored with the item). */
    fun downloadUrl(item: io.tv2026.android.core.download.DownloadEntity): String {
        val c = client()
        return when (item.kind) {
            io.tv2026.android.core.download.DownloadKind.MOVIE -> c.buildMovieUrl(item.streamId, item.containerExtension)
            io.tv2026.android.core.download.DownloadKind.EPISODE -> c.buildEpisodeUrl(item.streamId, item.containerExtension)
        }
    }

    private companion object {
        val PAGING = PagingConfig(pageSize = 60, prefetchDistance = 30, enablePlaceholders = false)
        /** Rows per write transaction, so the grid stays readable while regrouping. */
        const val UPDATE_CHUNK = 5_000
    }
}

private fun List<Category>.toEntities(kind: CatalogKind) =
    mapIndexed { i, c -> CategoryEntity(kind, c.categoryId, c.categoryName, c.parentId, i) }

/** Per-stage refresh timings in logcat (tag TV2026Refresh): counts and milliseconds only. */
private class RefreshTimer(private val what: String) {
    private var last = android.os.SystemClock.elapsedRealtime()
    fun lap(stage: String, count: Int) {
        val now = android.os.SystemClock.elapsedRealtime()
        android.util.Log.i("TV2026Refresh", "$what $stage: ${now - last} ms ($count)")
        last = now
    }
}

/** `List(n) { f(it) }` spread over all cores, in order: f must not share mutable state. */
private fun <T> parallelRows(n: Int, f: (Int) -> T): List<T> {
    val out = arrayOfNulls<Any?>(n)
    java.util.stream.IntStream.range(0, n).parallel().forEach { out[it] = f(it) }
    @Suppress("UNCHECKED_CAST")
    return out.asList() as List<T>
}
