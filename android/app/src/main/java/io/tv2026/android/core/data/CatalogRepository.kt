package io.tv2026.android.core.data

import kotlinx.coroutines.sync.withLock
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
import io.tv2026.android.core.security.ProviderInfo
import io.tv2026.android.core.security.ProviderStore
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** [failed]: names of the providers that couldn't be reached (their previous rows are kept). */
data class RefreshResult(val categories: Int, val items: Int, val failed: List<String> = emptyList())

/**
 * Single entry point for provider metadata and the local cache — the Android
 * counterpart of the desktop catalog/series/live services + repos.
 * Refreshes fetch from the providers then replace each one's cached rows;
 * the UI only ever reads from Room (paged), never the raw 26k-item lists.
 *
 * Several providers share one catalogue: every id in Room carries its provider (see
 * [ProviderIds]); it is turned back into the provider's own id only to talk to it.
 */
class CatalogRepository(
    private val dao: CatalogDao,
    private val providerStore: ProviderStore,
    private val clientFactory: (XtreamCredentials) -> XtreamClient = { XtreamClient(it) },
) {
    /**
     * Held while a provider's rows are written or removed: an update that fetched a provider's
     * list before it was removed can't write it back afterwards (it checks under this lock).
     */
    private val writes = kotlinx.coroutines.sync.Mutex()

    /** Writes [p]'s rows, unless it was removed meanwhile. */
    private suspend fun writeFor(p: Int, write: suspend () -> Unit) = writes.withLock {
        if (providerStore.credentials(p) != null) write()
    }

    /** The same for a provider's other data (its guide): false when it was removed meanwhile. */
    suspend fun writeIfKept(p: Int, write: suspend () -> Unit): Boolean = writes.withLock {
        (providerStore.credentials(p) != null).also { if (it) write() }
    }

    private val _providers = MutableStateFlow(providerStore.list())
    val providers: StateFlow<List<ProviderInfo>> = _providers.asStateFlow()

    private val _registered = MutableStateFlow(providerStore.registered())
    /** The ids set up here, even when a password can't be opened: one that leaves was removed. */
    val registered: StateFlow<Set<Int>> = _registered.asStateFlow()

    private val _credentials = MutableStateFlow(status())
    /** At least one provider set up (start page, automatic updates). */
    val credentials: StateFlow<CredentialsStatus> = _credentials.asStateFlow()

    private fun status() = providerStore.list().let { CredentialsStatus(it.isNotEmpty(), it.firstOrNull()?.baseUrl, it.firstOrNull()?.username) }

    private fun changed() {
        _providers.value = providerStore.list()
        _registered.value = providerStore.registered()
        _credentials.value = status()
    }

    private fun mainProvider(): Int = _providers.value.firstOrNull { it.main }?.id ?: 0

    private fun client(provider: Int): XtreamClient {
        val creds = providerStore.credentials(provider)
            ?: throw XtreamException(XtreamErrorKind.NO_CREDENTIALS, "Fournisseur introuvable. Ouvrez les Réglages.")
        return clientFactory(creds)
    }

    /** The provider of a title / channel / episode, by its app-wide id. */
    private fun clientFor(id: Long): XtreamClient = client(ProviderIds.provider(id))

    /**
     * Adds ([id] null) or updates a provider, after checking the login with it. [password]
     * empty when updating: the stored one is kept.
     */
    suspend fun saveProvider(id: Int?, name: String, baseUrl: String, username: String, password: String): AccountInfo {
        val pass = password.ifEmpty { id?.let { providerStore.credentials(it)?.password }.orEmpty() }
        val creds = XtreamCredentials(baseUrl, username, pass)
        val info = clientFactory(creds).getAccountInfo()
        val saved = id ?: providerStore.newId()
        providerStore.save(saved, name, creds)
        providerStore.setExpiry(saved, info.expiresAt)
        changed()
        return info
    }

    /** Forgets a provider and removes its titles and channels from the catalogue. */
    suspend fun removeProvider(id: Int) = removed(providerStore.remove(id))

    private suspend fun removed(ids: List<Int>) {
        if (ids.isEmpty()) return
        changed()
        withContext(Dispatchers.Default) {
            writes.withLock { for (id in ids) dao.deleteProvider(id) }
            regroup(force = true)
        }
        // Again once its rows are gone: what follows the providers reads the catalogue as it is now.
        changed()
    }

    /** Equally good copies of a title: this provider's is preferred. */
    suspend fun setMainProvider(id: Int) {
        providerStore.setMain(id)
        changed()
        if (_providers.value.size > 1) withContext(Dispatchers.Default) { regroup(force = true) }
    }

    // ---- providers received from another device of the household (see core/sync)

    /**
     * Sets up or updates the provider with this [identity] as another device has it (no login
     * check: done there). True when it is new here: its catalogue is to be fetched.
     */
    suspend fun applySyncedProvider(identity: String, name: String, baseUrl: String, username: String, password: String): Boolean {
        val existing = providerStore.idOf(identity)
        val id = existing ?: providerStore.newId()
        providerStore.save(id, name, XtreamCredentials(baseUrl, username, password), identity)
        changed()
        // A new provider has no titles yet: the update that fetches them regroups.
        return existing == null
    }

    suspend fun removeSyncedProvider(identity: String) = removed(providerStore.removeAll(identity))

    /**
     * [identity] null: none chosen. False when that provider isn't set up here. Written even
     * when it is already the one in memory: the disk may have refused it the first time.
     */
    suspend fun applySyncedMain(identity: String?): Boolean {
        if (identity == null) {
            providerStore.clearMain()
            changed()
            return true
        }
        setMainProvider(providerStore.idOf(identity) ?: return false)
        return true
    }

    suspend fun testConnection(provider: Int): AccountInfo =
        client(provider).getAccountInfo().also { providerStore.setExpiry(provider, it.expiresAt); changed() }

    /**
     * Asks each provider for its subscription end, so Réglages always shows it. Quiet: a
     * provider that doesn't answer keeps the date it gave last time.
     */
    suspend fun refreshExpiries() {
        for (p in _providers.value) {
            runCatching { client(p.id).getAccountInfo() }.getOrNull()?.let { providerStore.setExpiry(p.id, it.expiresAt) }
        }
        changed()
    }

    /**
     * Runs [block] for each provider; one that fails keeps its previous rows. Throws only when
     * all fail (the first error).
     */
    private suspend fun eachProvider(block: suspend (Int, XtreamClient) -> RefreshResult): RefreshResult {
        val list = providerStore.list()
        if (list.isEmpty()) throw XtreamException(XtreamErrorKind.NO_CREDENTIALS, "Aucun fournisseur. Ouvrez les Réglages.")
        var categories = 0
        var items = 0
        val failed = ArrayList<String>()
        var firstError: Exception? = null
        for (p in list) {
            try {
                val r = block(p.id, client(p.id))
                categories += r.categories
                items += r.items
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                failed += p.name
                if (firstError == null) firstError = e
            }
        }
        if (failed.size == list.size) throw firstError!!
        return RefreshResult(categories, items, failed)
    }

    // ------------------------------------------------------------ refresh

    // CPU-heavy (200k rows: parsing, grouping, normalising): never on the caller's thread —
    // on a TV box this froze the UI long enough for an ANR.
    suspend fun refreshVod(): RefreshResult = eachProvider { p, c -> refreshVodOf(p, c) }
        .also { if (providerStore.list().size > 1) withContext(Dispatchers.Default) { regroupVod() } }

    private suspend fun refreshVodOf(p: Int, c: XtreamClient): RefreshResult = withContext(Dispatchers.Default) { coroutineScope {
        val t = RefreshTimer("vod")
        val cats = async { c.getVodCategories() }
        val streams = async { c.getVodStreams() }
        val catRows = cats.await().toEntities(CatalogKind.VOD, p)
        val list = streams.await().filter { ProviderIds.fits(it.streamId) }
        t.lap("download+parse", list.size)
        val v = catRows.associate { it.categoryId to it.categoryName }.let { names ->
            Versions.group(list.map { Versions.Input(ProviderIds.global(p, it.streamId), it.name, it.year, names[ProviderIds.category(p, it.categoryId)], it.tmdbId) }, mainProvider())
        }
        val rows = parallelRows(list.size) { i ->
            val it = list[i]
            val o = v[i]
            VodStreamEntity(
                streamId = ProviderIds.global(p, it.streamId), name = it.name, searchName = SearchText.normalize(it.name),
                streamIcon = it.streamIcon, rating = it.rating, containerExtension = it.containerExtension,
                categoryId = ProviderIds.category(p, it.categoryId), year = it.year, addedAt = it.addedAt, tmdbId = it.tmdbId,
                groupKey = o.groupKey, displayName = o.displayName, versionLabel = o.label, versionRank = o.rank, versionCount = o.count,
                isPrimary = o.primary,
            )
        }
        t.lap("group+map", rows.size)
        writeFor(p) { dao.replaceVod(p, catRows, rows) }
        t.lap("db", rows.size)
        RefreshResult(catRows.size, rows.size)
    } }

    suspend fun refreshSeries(): RefreshResult = eachProvider { p, c -> refreshSeriesOf(p, c) }
        .also { if (providerStore.list().size > 1) withContext(Dispatchers.Default) { regroupSeries() } }

    private suspend fun refreshSeriesOf(p: Int, c: XtreamClient): RefreshResult = withContext(Dispatchers.Default) { coroutineScope {
        val t = RefreshTimer("series")
        val cats = async { c.getSeriesCategories() }
        val list = async { c.getSeries() }
        val catRows = cats.await().toEntities(CatalogKind.SERIES, p)
        val items = list.await().filter { ProviderIds.fits(it.seriesId) }
        t.lap("download+parse", items.size)
        val v = catRows.associate { it.categoryId to it.categoryName }.let { names ->
            Versions.group(items.map { Versions.Input(ProviderIds.global(p, it.seriesId), it.name, it.year, names[ProviderIds.category(p, it.categoryId)], it.tmdbId) }, mainProvider())
        }
        val rows = parallelRows(items.size) { i ->
            val it = items[i]
            val o = v[i]
            SeriesEntity(
                seriesId = ProviderIds.global(p, it.seriesId), name = it.name, searchName = SearchText.normalize(it.name),
                cover = it.cover, rating = it.rating, categoryId = ProviderIds.category(p, it.categoryId), year = it.year,
                lastModified = it.lastModified, plot = it.plot, genre = it.genre, tmdbId = it.tmdbId,
                groupKey = o.groupKey, displayName = o.displayName, versionLabel = o.label, versionRank = o.rank, versionCount = o.count,
                isPrimary = o.primary,
            )
        }
        t.lap("group+map", rows.size)
        writeFor(p) { dao.replaceSeries(p, catRows, rows) }
        t.lap("db", rows.size)
        RefreshResult(catRows.size, rows.size)
    } }

    // ------------------------------------------------------------ versions

    /**
     * After an app update that added grouping: group the cached catalogue without a network
     * refresh. Reads only the five columns grouping needs and writes back only the version
     * columns — loading 200k full rows at once runs a phone out of memory.
     */
    suspend fun regroupIfNeeded(): Unit = withContext(Dispatchers.Default) { regroup(force = false) }

    /** [force]: always (providers added, removed or reordered: copies group across them). */
    private suspend fun regroup(force: Boolean) {
        if (force || dao.vodNeedsGrouping()) regroupVod()
        if (force || dao.seriesNeedsGrouping()) regroupSeries()
    }

    private suspend fun regroupVod() {
        val cats = dao.categoryList(CatalogKind.VOD).associate { it.categoryId to it.categoryName }
        val out = Versions.group(dao.vodGroupingRows().map { Versions.Input(it.id, it.name, it.year, cats[it.categoryId], it.tmdbId) }, mainProvider())
        out.chunked(UPDATE_CHUNK).forEach { dao.setVodVersions(it) }
    }

    private suspend fun regroupSeries() {
        val cats = dao.categoryList(CatalogKind.SERIES).associate { it.categoryId to it.categoryName }
        val out = Versions.group(dao.seriesGroupingRows().map { Versions.Input(it.id, it.name, it.year, cats[it.categoryId], it.tmdbId) }, mainProvider())
        out.chunked(UPDATE_CHUNK).forEach { dao.setSeriesVersions(it) }
    }

    /** All copies of a film, preferred first (a single-element list when it has none). */
    fun vodVersions(id: Long): Flow<List<VodStreamEntity>> = dao.vodVersions(id, mainProvider())
    fun seriesVersions(id: Long): Flow<List<SeriesEntity>> = dao.seriesVersions(id, mainProvider())


    suspend fun refreshLive(): RefreshResult = eachProvider { p, c -> refreshLiveOf(p, c) }

    private suspend fun refreshLiveOf(p: Int, c: XtreamClient): RefreshResult = withContext(Dispatchers.Default) { coroutineScope {
        val t = RefreshTimer("live")
        val cats = async { c.getLiveCategories() }
        val list = async { c.getLiveStreams() }
        val catRows = cats.await().toEntities(CatalogKind.LIVE, p)
        val raw = list.await().filter { ProviderIds.fits(it.streamId) }
        t.lap("download+parse", raw.size)
        val rows = parallelRows(raw.size) { i ->
            val it = raw[i]
            LiveStreamEntity(
                streamId = ProviderIds.global(p, it.streamId), name = it.name, searchName = SearchText.normalize(it.name),
                icon = it.icon, number = it.number, epgChannelId = it.epgChannelId,
                categoryId = ProviderIds.category(p, it.categoryId), hasArchive = it.hasArchive,
                // The provider's own order, one provider after the other.
                position = p * LIVE_SLOT + i,
            )
        }
        t.lap("map", rows.size)
        writeFor(p) { dao.replaceLive(p, catRows, rows) }
        t.lap("db", rows.size)
        RefreshResult(catRows.size, rows.size)
    } }

    // ------------------------------------------------------------ reads

    fun categories(kind: CatalogKind): Flow<List<CategoryEntity>> = dao.categories(kind)

    fun vodCount(): Flow<Int> = dao.vodCount()
    fun seriesCount(): Flow<Int> = dao.seriesCount()
    fun liveCount(): Flow<Int> = dao.liveCount()

    fun vodPager(categoryId: String?, search: String, sort: SortOrder, genreId: Int? = null, frenchOnly: Boolean = false): Flow<PagingData<VodStreamEntity>> =
        Pager(PAGING) {
            dao.vodPaging(CatalogQuery.build("vod_streams", categoryId, search, sort, "added_at", groupIdColumn = "stream_id",
                genre = genreId?.let { CatalogKind.VOD to it }, frenchOnly = frenchOnly))
        }.flow

    fun seriesPager(categoryId: String?, search: String, sort: SortOrder, genreId: Int? = null, frenchOnly: Boolean = false): Flow<PagingData<SeriesEntity>> =
        Pager(PAGING) {
            dao.seriesPaging(CatalogQuery.build("series", categoryId, search, sort, "last_modified", groupIdColumn = "series_id",
                genre = genreId?.let { CatalogKind.SERIES to it }, frenchOnly = frenchOnly))
        }.flow

    /** The first [n] films of the whole list, one per title. */
    suspend fun firstFilms(sort: SortOrder, frenchOnly: Boolean, n: Int = 20): List<VodStreamEntity> =
        dao.vodList(first(CatalogQuery.build("vod_streams", null, "", sort, "added_at", groupIdColumn = "stream_id", frenchOnly = frenchOnly), n))

    suspend fun firstSeries(sort: SortOrder, frenchOnly: Boolean, n: Int = 20): List<SeriesEntity> =
        dao.seriesList(first(CatalogQuery.build("series", null, "", sort, "last_modified", groupIdColumn = "series_id", frenchOnly = frenchOnly), n))

    /** Unfiltered lists only: their query has no argument to carry over. */
    private fun first(q: androidx.sqlite.db.SimpleSQLiteQuery, n: Int) = androidx.sqlite.db.SimpleSQLiteQuery("${q.sql} LIMIT $n")

    /** Channels of [provider] (null: all providers). */
    fun livePager(list: LiveList): Flow<PagingData<LiveStreamEntity>> =
        Pager(PAGING) { dao.livePaging(io.tv2026.android.core.db.LiveQuery.build(list)) }.flow

    /** The same list's channel ids, in order (the player zaps through them). */
    private val replay = io.tv2026.android.core.epg.ReplayResolver(
        table = { id -> clientFor(id).getFullEpg(ProviderIds.remote(id)) },
        timezone = { p -> client(p).getAccountInfo().serverTimezone },
    )

    /** The catch-up of a guide programme of [ch], ready for the player. */
    suspend fun replayRequest(ch: LiveStreamEntity, p: io.tv2026.android.core.epg.EpgProgrammeEntity): PlayRequest {
        val text = replay.startText(ch.streamId, ProviderIds.provider(ch.streamId), p.start)
        val minutes = ((p.stop - p.start + 59) / 60).toInt()
        val day = io.tv2026.android.core.epg.GuideLayout.dayLabel(p.start, System.currentTimeMillis() / 1000)
        val time = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(p.start * 1000))
        return PlayRequest(
            PlayKind.REPLAY, ch.streamId, "ts", p.title, "${ch.name} · $day $time", image = ch.icon,
            replayStart = p.start, startText = text, durationMin = minutes,
        )
    }

    /** A provider's channels by guide id (the first in list order when several share one). */
    suspend fun channelsForGuide(provider: Int, ids: List<String>): Map<String, LiveStreamEntity> =
        if (ids.isEmpty()) emptyMap()
        else dao.liveByGuideIds(ProviderIds.first(provider), ProviderIds.last(provider), ids.take(900))
            .groupBy { it.epgChannelId!!.trim() }.mapValues { it.value.first() }

    fun liveRows(list: LiveList): Flow<List<LiveStreamEntity>> = dao.liveRows(io.tv2026.android.core.db.LiveQuery.build(list, idsOnly = false))

    suspend fun liveIds(list: LiveList): List<Long> = dao.liveIds(io.tv2026.android.core.db.LiveQuery.build(list, idsOnly = true))

    suspend fun vod(id: Long): VodStreamEntity? = dao.vod(id)
    suspend fun live(id: Long): LiveStreamEntity? = dao.live(id)

    /** A provider's channels' guide ids, and whether any has replay (see GuideRefresher). */
    suspend fun guideChannels(p: Int): Pair<Set<String>, Boolean> =
        dao.epgChannelIds(ProviderIds.first(p), ProviderIds.last(p)).toSet() to dao.hasReplay(ProviderIds.first(p), ProviderIds.last(p))

    /** The provider's XMLTV guide, streamed (blocking). */
    fun openGuide(p: Int): java.io.InputStream = client(p).openXmltv()
    suspend fun vodInfo(id: Long): VodInfo =
        clientFor(id).getVodInfo(ProviderIds.remote(id)).copy(streamId = id)

    suspend fun seriesInfo(id: Long): SeriesInfo {
        val p = ProviderIds.provider(id)
        val info = client(p).getSeriesInfo(ProviderIds.remote(id))
        return info.copy(
            seriesId = id,
            // An episode id too large for the app-wide id scheme is left out (as titles are).
            seasons = info.seasons.map { s ->
                s.copy(episodes = s.episodes.filter { ProviderIds.fits(it.episodeId) }.map { it.copy(episodeId = ProviderIds.global(p, it.episodeId)) })
            },
        ).also { lastSeries = it }
    }

    /** Last series opened: the player and "en cours" ask for it again right after the page. */
    @Volatile private var lastSeries: SeriesInfo? = null

    /** [seriesInfo], reusing the last one fetched when it is the same series. */
    suspend fun seriesInfoCached(id: Long): SeriesInfo = lastSeries?.takeIf { it.seriesId == id } ?: seriesInfo(id)
    suspend fun shortEpg(streamId: Long): List<EpgEntry> = clientFor(streamId).getShortEpg(ProviderIds.remote(streamId), 2)

    /**
     * Stable (unsigned) provider URL for [req]. It embeds the credentials: hand
     * it straight to the player, never log, display or persist it.
     */
    fun mediaUrl(req: PlayRequest): String {
        val c = clientFor(req.id)
        val id = ProviderIds.remote(req.id)
        return when (req.kind) {
            PlayKind.MOVIE -> c.buildMovieUrl(id, req.ext)
            PlayKind.EPISODE -> c.buildEpisodeUrl(id, req.ext)
            PlayKind.LIVE -> c.buildLiveUrl(id, req.ext.ifBlank { "ts" })
            PlayKind.REPLAY -> c.buildTimeshiftUrl(
                id, req.startText ?: throw IllegalArgumentException("replay without start"), (req.durationMin ?: 60).toDouble(),
            )
        }
    }

    /** Provider URL of a download (credentials read now, never stored with the item). */
    fun downloadUrl(item: io.tv2026.android.core.download.DownloadEntity): String {
        val c = clientFor(item.streamId)
        val id = ProviderIds.remote(item.streamId)
        return when (item.kind) {
            io.tv2026.android.core.download.DownloadKind.MOVIE -> c.buildMovieUrl(id, item.containerExtension)
            io.tv2026.android.core.download.DownloadKind.EPISODE -> c.buildEpisodeUrl(id, item.containerExtension)
        }
    }

    private companion object {
        val PAGING = PagingConfig(pageSize = 60, prefetchDistance = 30, enablePlaceholders = false)
        /** Rows per write transaction, so the grid stays readable while regrouping. */
        const val UPDATE_CHUNK = 5_000
        /** Live positions: each provider's channels in a block of their own. */
        const val LIVE_SLOT = 1_000_000
    }
}

private fun List<Category>.toEntities(kind: CatalogKind, provider: Int) =
    mapIndexed { i, c -> CategoryEntity(kind, ProviderIds.category(provider, c.categoryId), c.categoryName, c.parentId, provider * 100_000 + i) }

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
