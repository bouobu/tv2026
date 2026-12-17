package io.tv2026.android.core.db

import androidx.room.Dao
import androidx.room.Query

/** Catalogue side of the actor pages: TMDB ids → the provider's titles. No table of its own. */
@Dao
abstract class CastDao {
    /** TMDB id found for a title group by the genre lookup, if any. */
    @Query("SELECT tmdb_id FROM genre_lookups WHERE kind = :kind AND group_key = :groupKey")
    abstract suspend fun lookedUpTmdb(kind: CatalogKind, groupKey: String): Long?

    /**
     * Films with one of these TMDB ids (the provider's, or the one the genre lookup found),
     * as the preferred copy of each title. At most [MAX_IDS] ids per call.
     */
    @Query(
        """SELECT * FROM vod_streams WHERE is_primary = 1 AND (tmdb_id IN (:ids) OR (group_key != '' AND group_key IN (
             SELECT group_key FROM vod_streams WHERE tmdb_id IN (:ids)
             UNION SELECT group_key FROM genre_lookups WHERE kind = 'VOD' AND tmdb_id IN (:ids))))""",
    )
    abstract suspend fun vodWith(ids: List<Long>): List<VodStreamEntity>

    @Query(
        """SELECT * FROM series WHERE is_primary = 1 AND (tmdb_id IN (:ids) OR (group_key != '' AND group_key IN (
             SELECT group_key FROM series WHERE tmdb_id IN (:ids)
             UNION SELECT group_key FROM genre_lookups WHERE kind = 'SERIES' AND tmdb_id IN (:ids))))""",
    )
    abstract suspend fun seriesWith(ids: List<Long>): List<SeriesEntity>

    /** Without TMDB: the best rated titles of the same provider category, other titles only. */
    @Query("SELECT * FROM vod_streams WHERE is_primary = 1 AND category_id = :category AND group_key != :exclude ORDER BY rating DESC LIMIT :limit")
    abstract suspend fun vodInCategory(category: String, exclude: String, limit: Int): List<VodStreamEntity>

    @Query("SELECT * FROM series WHERE is_primary = 1 AND category_id = :category AND group_key != :exclude ORDER BY rating DESC LIMIT :limit")
    abstract suspend fun seriesInCategory(category: String, exclude: String, limit: Int): List<SeriesEntity>

    companion object {
        /** Each id list is bound 3 times: stays under SQLite's 999 variables. */
        const val MAX_IDS = 300
    }
}
