package io.tv2026.android.core.db

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

/** One title of TMDB's weekly trending list ([kind] = VOD or SERIES), rank 0 = most trending. */
@Entity(tableName = "trending", primaryKeys = ["kind", "tmdb_id"])
data class TrendingEntity(
    val kind: CatalogKind,
    @ColumnInfo(name = "tmdb_id") val tmdbId: Long,
    val rank: Int,
)

@Dao
abstract class TrendingDao {
    @Query("DELETE FROM trending WHERE kind = :kind")
    protected abstract suspend fun deleteKind(kind: CatalogKind)

    @Insert
    protected abstract suspend fun insert(rows: List<TrendingEntity>)

    @Transaction
    open suspend fun replace(kind: CatalogKind, tmdbIds: List<Long>) {
        deleteKind(kind)
        insert(tmdbIds.mapIndexed { i, id -> TrendingEntity(kind, id, i) })
    }

    @Query("DELETE FROM trending")
    abstract suspend fun clear()

    /**
     * Trending films the catalogue has: the preferred copy of each title (the one the grids
     * show: best first, the main provider's on a tie — possibly a copy without the TMDB id),
     * in trending order.
     */
    @Query(
        """SELECT v.* FROM trending t
           JOIN vod_streams v ON v.stream_id =
             (SELECT stream_id FROM vod_streams WHERE group_key =
               (SELECT group_key FROM vod_streams WHERE tmdb_id = t.tmdb_id AND group_key != '' LIMIT 1)
             ORDER BY is_primary DESC, version_rank DESC, stream_id LIMIT 1)
           WHERE t.kind = 'VOD' ORDER BY t.rank LIMIT :limit""",
    )
    abstract fun movies(limit: Int): Flow<List<VodStreamEntity>>

    @Query(
        """SELECT s.* FROM trending t
           JOIN series s ON s.series_id =
             (SELECT series_id FROM series WHERE group_key =
               (SELECT group_key FROM series WHERE tmdb_id = t.tmdb_id AND group_key != '' LIMIT 1)
             ORDER BY is_primary DESC, version_rank DESC, series_id LIMIT 1)
           WHERE t.kind = 'SERIES' ORDER BY t.rank LIMIT :limit""",
    )
    abstract fun series(limit: Int): Flow<List<SeriesEntity>>
}
