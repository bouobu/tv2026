package io.tv2026.android.core.sync

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Upsert
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.WatchedEntity
import kotlinx.serialization.Serializable

/**
 * One synced fact (a provider, a resume point, a "Vu", a setting), as the household knows it.
 * [value] null: removed. The latest change wins: [updatedAt], then [origin] on a tie.
 */
@Serializable
data class SyncRecord(
    val type: String,
    val key: String,
    val value: String?,
    val updatedAt: Long,
    /** Device the change was made on. */
    val origin: String,
) {
    fun newerThan(o: SyncRecord): Boolean = updatedAt > o.updatedAt || (updatedAt == o.updatedAt && origin > o.origin)
}

/**
 * The records this device holds. [seq]: local order of arrival — a peer asks for what came
 * after the last one it saw, so changes pass along from device to device. [pending]: could
 * not be applied here yet (its provider isn't set up): tried again later, never taken as
 * removed by the next scan.
 */
@Entity(tableName = "sync_records", primaryKeys = ["type", "key"], indices = [Index("seq")])
data class SyncRecordEntity(
    val type: String,
    val key: String,
    val value: String?,
    @ColumnInfo(name = "updated_at") val updatedAt: Long,
    val origin: String,
    val seq: Long,
    @ColumnInfo(defaultValue = "0") val pending: Boolean = false,
) {
    fun record() = SyncRecord(type, key, value, updatedAt, origin)
}

@Dao
abstract class SyncDao {
    @Query("SELECT * FROM sync_records WHERE type = :type")
    abstract suspend fun all(type: String): List<SyncRecordEntity>

    @Query("SELECT * FROM sync_records WHERE type = :type AND `key` = :key")
    abstract suspend fun get(type: String, key: String): SyncRecordEntity?

    @Query("SELECT * FROM sync_records WHERE seq > :since ORDER BY seq LIMIT :limit")
    abstract suspend fun since(since: Long, limit: Int): List<SyncRecordEntity>

    @Query("SELECT * FROM sync_records WHERE pending = 1")
    abstract suspend fun pending(): List<SyncRecordEntity>

    @Query("SELECT COALESCE(MAX(seq), 0) FROM sync_records")
    abstract suspend fun maxSeq(): Long

    @Upsert
    protected abstract suspend fun upsert(row: SyncRecordEntity)

    /** Stores [r] as the latest arrival (next seq). */
    @Transaction
    open suspend fun put(r: SyncRecord, pending: Boolean = false) {
        upsert(SyncRecordEntity(r.type, r.key, r.value, r.updatedAt, r.origin, maxSeq() + 1, pending))
    }

    @Query("UPDATE sync_records SET pending = 0 WHERE type = :type AND `key` = :key")
    abstract suspend fun applied(type: String, key: String)

    @Query("DELETE FROM sync_records")
    abstract suspend fun clear()

    @Query("DELETE FROM sync_records WHERE type IN (:types)")
    abstract suspend fun clearTypes(types: List<String>)

    // ---- the tables synced (read whole: a few hundred rows)

    @Query("SELECT * FROM progress")
    abstract suspend fun allProgress(): List<ProgressEntity>

    @Query("SELECT * FROM watched")
    abstract suspend fun allWatched(): List<WatchedEntity>

    @Query("DELETE FROM watched WHERE kind = :kind AND media_id = :id")
    abstract suspend fun deleteWatched(kind: io.tv2026.android.core.db.MediaKind, id: Long)
}
