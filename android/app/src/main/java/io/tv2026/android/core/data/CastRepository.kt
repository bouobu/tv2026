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
        private fun media(kind: CatalogKind) = if (kind == CatalogKind.VOD) TmdbClient.Media.MOVIE else TmdbClient.Media.TV

        /** "A, B , C" → actors without TMDB id; at most [TmdbClient] cast size. */
        fun splitCast(text: String?): List<Actor> =
            text.orEmpty().split(',', ';', '/').map { it.trim() }.filter { it.isNotEmpty() }
                .distinct().take(20).map { Actor(null, it, null, null) }
    }
}
