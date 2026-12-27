package io.tv2026.android.core.data

import io.tv2026.android.core.db.CastDao
import io.tv2026.android.core.db.CatalogDao
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.db.SeriesEntity
import io.tv2026.android.core.db.VodStreamEntity
import io.tv2026.android.core.net.TmdbClient
import io.tv2026.android.core.net.TmdbException
import io.tv2026.android.core.security.TmdbKeyStore

/**
 * Actors of a title (with their photos, from TMDB), the catalogue's titles an actor
 * played in, and episode summaries the provider leaves out. Without a TMDB key, or when TMDB doesn't know the title, the provider's cast
 * names are shown instead (no photo).
 */
class CastRepository(
    private val dao: CastDao,
    private val catalogDao: CatalogDao,
    private val keyStore: TmdbKeyStore,
    private val clientFactory: (String) -> TmdbClient,
) {
    /** An actor card. [id] is TMDB's, or null for a name from the provider only. */
    data class Actor(val id: Long?, val name: String, val role: String?, val photo: String?)

    /** Films and series of the catalogue an actor played in, most recent first. */
    data class Titles(val movies: List<VodStreamEntity>, val shows: List<SeriesEntity>)

    // Coming back from an actor page re-reads the title's cast: kept for the last few titles.
    private val castCache = object : LinkedHashMap<String, List<Actor>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<Actor>>) = size > 20
    }

    /**
     * Cast of a film ([CatalogKind.VOD]) or series. [providerTmdb]: the TMDB id the provider
     * gave on the detail page, if any; [providerCast]: its cast text ("A, B, C").
     */
    /** [cast] if already fetched (memory only): the row is drawn on the page's first frame. */
    /**
     * Forgets what was kept in memory: after a catalogue update, a provider removed or a TMDB
     * key set, the titles matched (actor pages, related rows) may differ.
     */
    fun clearCaches() {
        synchronized(castCache) { castCache.clear() }
        synchronized(plotsCache) { plotsCache.clear() }
        synchronized(titlesCache) { titlesCache.clear() }
        synchronized(relatedCache) { relatedCache.clear() }
    }

    fun castCached(kind: CatalogKind, id: Long): List<Actor>? = synchronized(castCache) { castCache["$kind:$id"] }

    suspend fun cast(kind: CatalogKind, id: Long, providerTmdb: Long?, providerCast: String?): List<Actor> {
        val cacheKey = "$kind:$id"
        synchronized(castCache) { castCache[cacheKey] }?.let { return it }
        val fromProvider = splitCast(providerCast)
        val client = client() ?: return fromProvider
        val fromTmdb = try {
            val media = media(kind)
            tmdbIdOf(client, kind, id, providerTmdb)?.let { client.cast(media, it) }
                ?.map { Actor(it.id, it.name, it.character, it.photo) }
        } catch (e: TmdbException) {
            return fromProvider // network / key problem: not cached, next time may work
        }
        val result = fromTmdb?.takeIf { it.isNotEmpty() } ?: fromProvider
        synchronized(castCache) { castCache[cacheKey] = result }
        return result
    }

    /**
     * Summaries TMDB has for a season's episodes (episode number → text), for the episodes
     * the provider sends without one. Empty without a key, or when TMDB doesn't know the series.
     */
    suspend fun episodePlots(seriesId: Long, season: Int): Map<Int, String> {
        val cacheKey = "$seriesId:$season"
        synchronized(plotsCache) { plotsCache[cacheKey] }?.let { return it }
        val client = client() ?: return emptyMap()
        val plots = try {
            tmdbIdOf(client, CatalogKind.SERIES, seriesId, null)?.let { client.seasonOverviews(it, season) } ?: emptyMap()
        } catch (e: TmdbException) {
            return emptyMap() // not cached: next time may work
        }
        synchronized(plotsCache) { plotsCache[cacheKey] = plots }
        return plots
    }

    private val plotsCache = object : LinkedHashMap<String, Map<Int, String>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Map<Int, String>>) = size > 20
    }

    /** [searchActors] with the text it answers: until it is the one shown, more may come. */
    data class Found(val query: String, val actors: List<Actor>)

    suspend fun findActors(query: String) = Found(query, searchActors(query))

    /** Actors whose name matches a search (at least 3 letters); empty without a key or on error. */
    suspend fun searchActors(query: String): List<Actor> {
        val q = query.trim()
        if (q.length < 3) return emptyList()
        val client = client() ?: return emptyList()
        return try {
            client.searchPeople(q).map { Actor(it.id, it.name, null, it.photo) }
        } catch (e: TmdbException) {
            emptyList()
        }
    }

    /** TMDB's entry for an actor known by name only (from the provider's list); null if none. */
    suspend fun findActor(name: String): Actor? =
        client()?.findPerson(name)?.let { Actor(it.id, it.name, null, it.photo) }

    /** The catalogue's titles with this actor; null when TMDB doesn't know them. */
    suspend fun titlesWith(personId: Long): Titles? {
        synchronized(titlesCache) { titlesCache[personId] }?.let { return it }
        val client = client() ?: return null
        val credits = client.filmography(personId) ?: return null
        val movies = credits.movies.chunked(CastDao.MAX_IDS).flatMap { dao.vodWith(it) }
            .distinctBy { it.streamId }
            .sortedWith(compareByDescending<VodStreamEntity> { it.year ?: 0 }.thenByDescending { it.addedAt ?: 0 })
        val shows = credits.shows.chunked(CastDao.MAX_IDS).flatMap { dao.seriesWith(it) }
            .distinctBy { it.seriesId }
            .sortedWith(compareByDescending<SeriesEntity> { it.year ?: 0 }.thenByDescending { it.lastModified ?: 0 })
        return Titles(movies, shows).also { synchronized(titlesCache) { titlesCache[personId] = it } }
    }

    // Coming back from a title's page re-reads the actor's titles.
    private val titlesCache = object : LinkedHashMap<Long, Titles>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, Titles>) = size > 10
    }

    /**
     * Titles of the catalogue "in the same spirit" as [id] (same kind), best match first:
     * TMDB's recommendations, then similar titles when few of them are here; without TMDB
     * (no key, unknown title), the best rated of its provider category.
     */
    suspend fun related(kind: CatalogKind, id: Long, providerTmdb: Long?): Titles {
        val cacheKey = "$kind:$id"
        synchronized(relatedCache) { relatedCache[cacheKey] }?.let { return it }
        val self = when (kind) {
            CatalogKind.VOD -> catalogDao.vod(id)?.let { it.groupKey to it.categoryId }
            else -> catalogDao.series(id)?.let { it.groupKey to it.categoryId }
        }
        val exclude = self?.first?.ifEmpty { null } ?: "id:$id"
        val client = client()
        val fromTmdb = try {
            client?.let { c -> tmdbIdOf(c, kind, id, providerTmdb)?.let { relatedFromTmdb(c, kind, it, exclude) } }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // TMDB slow, refusing or unreachable: the catalogue's own, not cached (TMDB may answer next time).
            android.util.Log.i("tv2026.related", "TMDB failed: ${e::class.simpleName}")
            return localRelated(kind, self?.second, exclude)
        }
        val result = fromTmdb?.takeIf { it.movies.isNotEmpty() || it.shows.isNotEmpty() } ?: localRelated(kind, self?.second, exclude)
        synchronized(relatedCache) { relatedCache[cacheKey] = result }
        return result
    }

    /** [related] if already fetched (memory only): the row is drawn on the page's first frame. */
    fun relatedCached(kind: CatalogKind, id: Long): Titles? = synchronized(relatedCache) { relatedCache["$kind:$id"] }

    private suspend fun relatedFromTmdb(c: TmdbClient, kind: CatalogKind, tmdb: Long, exclude: String): Titles {
        val media = media(kind)
        val ids = LinkedHashSet<Long>()
        var found = Titles(emptyList(), emptyList())
        // Recommendations (2 pages), then similar titles while fewer than MIN_RELATED are here.
        var lastSize = 0
        for ((similar, page) in listOf(false to 1, false to 2, true to 1)) {
            if (ids.isNotEmpty() && count(found) >= MIN_RELATED) break
            if (page == 2 && lastSize < TMDB_PAGE) continue // page 1 wasn't full: there is no page 2
            val got = c.related(media, tmdb, similar, page)
            lastSize = got.size
            if (got.isEmpty()) continue
            ids += got
            found = match(kind, ids.toList(), exclude)
        }
        return found
    }

    private fun count(t: Titles) = t.movies.size + t.shows.size

    /** The catalogue's titles among [ids] (TMDB ids), in that order, at most [MAX_RELATED]. */
    private suspend fun match(kind: CatalogKind, ids: List<Long>, exclude: String): Titles {
        val order = ids.withIndex().associate { (i, v) -> v to i }
        fun rank(tmdb: Long?, group: String) = (tmdb ?: group.removePrefix("tmdb:").toLongOrNull())?.let { order[it] } ?: Int.MAX_VALUE
        return if (kind == CatalogKind.VOD) {
            Titles(ids.chunked(CastDao.MAX_IDS).flatMap { dao.vodWith(it) }.distinctBy { it.groupKey.ifEmpty { "id:${it.streamId}" } }
                .filter { it.groupKey != exclude }.sortedBy { rank(it.tmdbId, it.groupKey) }.take(MAX_RELATED), emptyList())
        } else {
            Titles(emptyList(), ids.chunked(CastDao.MAX_IDS).flatMap { dao.seriesWith(it) }.distinctBy { it.groupKey.ifEmpty { "id:${it.seriesId}" } }
                .filter { it.groupKey != exclude }.sortedBy { rank(it.tmdbId, it.groupKey) }.take(MAX_RELATED))
        }
    }

    private suspend fun localRelated(kind: CatalogKind, category: String?, exclude: String): Titles {
        category ?: return Titles(emptyList(), emptyList())
        return if (kind == CatalogKind.VOD) Titles(dao.vodInCategory(category, exclude, MAX_RELATED), emptyList())
        else Titles(emptyList(), dao.seriesInCategory(category, exclude, MAX_RELATED))
    }

    private val relatedCache = object : LinkedHashMap<String, Titles>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Titles>) = size > 20
    }

    private fun client(): TmdbClient? = keyStore.get()?.let(clientFactory)

    /**
     * The title's TMDB id: the provider's, then the group's ("tmdb:N"), then the one the genre
     * lookup found, else a search by title and year.
     */
    private suspend fun tmdbIdOf(client: TmdbClient, kind: CatalogKind, id: Long, providerTmdb: Long?): Long? {
        providerTmdb?.takeIf { it > 0 }?.let { return it }
        val (tmdb, groupKey, title, year) = when (kind) {
            CatalogKind.VOD -> catalogDao.vod(id)?.let { Row(it.tmdbId, it.groupKey, it.displayName.ifEmpty { it.name }, it.year) }
            else -> catalogDao.series(id)?.let { Row(it.tmdbId, it.groupKey, it.displayName.ifEmpty { it.name }, it.year) }
        } ?: return null
        tmdb?.takeIf { it > 0 }?.let { return it }
        groupKey.removePrefix("tmdb:").takeIf { it != groupKey }?.toLongOrNull()?.let { return it }
        if (groupKey.isNotEmpty()) dao.lookedUpTmdb(kind, groupKey)?.let { return it }
        val media = media(kind)
        val clean = title.trim().ifEmpty { return null }
        return (GenreIndexer.pickHit(clean, year, client.search(media, clean, year))
            ?: year?.let { GenreIndexer.pickHit(clean, it, client.search(media, clean, null)) })?.id
    }

    private data class Row(val tmdb: Long?, val groupKey: String, val title: String, val year: Int?)

    companion object {
        /** Fewer of TMDB's recommendations in the catalogue: similar titles are added. */
        const val MIN_RELATED = 4
        const val MAX_RELATED = 20
        private const val TMDB_PAGE = 20
        private fun media(kind: CatalogKind) = if (kind == CatalogKind.VOD) TmdbClient.Media.MOVIE else TmdbClient.Media.TV

        /** "A, B , C" → actors without TMDB id; at most [TmdbClient] cast size. */
        fun splitCast(text: String?): List<Actor> =
            text.orEmpty().split(',', ';', '/').map { it.trim() }.filter { it.isNotEmpty() }
                .distinct().take(20).map { Actor(null, it, null, null) }
    }
}
