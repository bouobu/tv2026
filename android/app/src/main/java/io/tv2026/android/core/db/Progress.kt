package io.tv2026.android.core.db

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

enum class MediaKind { MOVIE, EPISODE }

/** Resume point of a movie or episode (port of the desktop progressRepo). */
@Entity(tableName = "progress", primaryKeys = ["kind", "media_id"])
data class ProgressEntity(
    val kind: MediaKind,
    @ColumnInfo(name = "media_id") val mediaId: Long,
    @ColumnInfo(name = "position_ms") val positionMs: Long,
    @ColumnInfo(name = "duration_ms") val durationMs: Long,
    val title: String,
    @ColumnInfo(name = "updated_at") val updatedAt: Long,
    /** Container extension, to replay from "Continuer à regarder" ('' in rows saved before v5). */
    @ColumnInfo(defaultValue = "") val ext: String = "",
    /** Episode line, e.g. "S1 É3 · Titre". */
    val subtitle: String? = null,
    /** Series id of an episode. */
    @ColumnInfo(name = "parent_id") val parentId: Long? = null,
    val image: String? = null,
    /**
     * Watched to the end: kept so the card stays in "en cours" until removed by hand.
     * Never a resume point (playing it again starts from the beginning).
     */
    @ColumnInfo(defaultValue = "0") val finished: Boolean = false,
) {
    /** Actually started and not finished: has a position to resume from. */
    val resumable: Boolean get() = !finished && positionMs > 0
}

/** A film or episode watched to the end (≥ 95 %, or "next episode" near the end). */
@Entity(tableName = "watched", primaryKeys = ["kind", "media_id"], indices = [androidx.room.Index("parent_id")])
data class WatchedEntity(
    val kind: MediaKind,
    @ColumnInfo(name = "media_id") val mediaId: Long,
    /** Series id of an episode. */
    @ColumnInfo(name = "parent_id") val parentId: Long?,
    @ColumnInfo(name = "watched_at") val watchedAt: Long,
)

@Dao
abstract class ProgressDao {
    @Query("SELECT * FROM progress WHERE kind = :kind AND media_id = :id")
    abstract suspend fun get(kind: MediaKind, id: Long): ProgressEntity?

    @Query("SELECT * FROM progress WHERE kind = :kind AND media_id = :id")
    abstract fun observe(kind: MediaKind, id: Long): Flow<ProgressEntity?>

    @Query("SELECT * FROM progress WHERE kind = :kind")
    abstract fun observeAll(kind: MediaKind): Flow<List<ProgressEntity>>

    @Query("SELECT * FROM progress ORDER BY updated_at DESC LIMIT :limit")
    abstract fun observeRecent(limit: Int): Flow<List<ProgressEntity>>

    @Upsert
    abstract suspend fun upsert(row: ProgressEntity)

    @Query("DELETE FROM progress WHERE kind = :kind AND media_id = :id")
    abstract suspend fun delete(kind: MediaKind, id: Long)

    @Upsert
    abstract suspend fun upsertWatched(row: WatchedEntity)

    /** Watched episodes of a series, most recent first. */
    @Query("SELECT * FROM watched WHERE kind = 'EPISODE' AND parent_id = :seriesId ORDER BY watched_at DESC")
    abstract fun observeWatchedEpisodes(seriesId: Long): Flow<List<WatchedEntity>>

    /** "Retirer" on a series in "en cours": every started episode of it, not just the latest. */
    @Query("DELETE FROM progress WHERE kind = 'EPISODE' AND parent_id = :seriesId")
    abstract suspend fun deleteSeriesEpisodes(seriesId: Long)

    /** After an episode is finished: the older episodes of that series are done too. */
    @Query("DELETE FROM progress WHERE kind = 'EPISODE' AND parent_id = :seriesId AND updated_at <= :before")
    abstract suspend fun deleteOlderEpisodes(seriesId: Long, before: Long)
}
