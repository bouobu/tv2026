package io.tv2026.android.core.data

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import io.tv2026.android.core.db.CatalogKind

/**
 * What a film or series was last watched with: the copy (its version), the subtitles (a
 * language, [io.tv2026.android.core.player.TrackChoice.OFF], or null: never chosen) and the
 * audio language (null: never picked by hand). One row per copy played; the title's memory is
 * the latest row among its copies.
 */
@Entity(tableName = "title_choices", primaryKeys = ["kind", "copy_id"])
data class TitleChoiceEntity(
    val kind: CatalogKind,
    @ColumnInfo(name = "copy_id") val copyId: Long,
    val subtitle: String?,
    val audio: String?,
    @ColumnInfo(name = "updated_at") val updatedAt: Long,
)

interface TitleChoiceStore {
    suspend fun rows(kind: CatalogKind, ids: List<Long>): List<TitleChoiceEntity>
    suspend fun upsert(row: TitleChoiceEntity)
}

@Dao
abstract class TitleChoiceDao : TitleChoiceStore {
    @Query("SELECT * FROM title_choices WHERE kind = :kind AND copy_id IN (:ids)")
    abstract override suspend fun rows(kind: CatalogKind, ids: List<Long>): List<TitleChoiceEntity>

    @Upsert
    abstract override suspend fun upsert(row: TitleChoiceEntity)

    @Query("SELECT * FROM title_choices")
    abstract suspend fun all(): List<TitleChoiceEntity>

    @Query("DELETE FROM title_choices WHERE kind = :kind AND copy_id = :id")
    abstract suspend fun delete(kind: CatalogKind, id: Long)
}

class TitleChoices(private val store: TitleChoiceStore, private val now: () -> Long = System::currentTimeMillis) {
    /** The title's memory: the latest row among [copies]. */
    suspend fun of(kind: CatalogKind, copies: List<Long>): TitleChoiceEntity? =
        store.rows(kind, copies.distinct()).maxByOrNull { it.updatedAt }

    /** The version last watched among [copies] (those the catalogue still has). */
    suspend fun latestOf(kind: CatalogKind, copies: List<Long>): Long? = of(kind, copies)?.copyId

    /** [copyId] starts playing: it becomes the title's version, with the title's languages. */
    suspend fun played(kind: CatalogKind, copyId: Long, copies: List<Long>) {
        val prev = of(kind, copies + copyId)
        store.upsert(TitleChoiceEntity(kind, copyId, prev?.subtitle, prev?.audio, now()))
    }

    suspend fun setSubtitle(kind: CatalogKind, copyId: Long, lang: String) = update(kind, copyId) { it.copy(subtitle = lang) }

    suspend fun setAudio(kind: CatalogKind, copyId: Long, lang: String) = update(kind, copyId) { it.copy(audio = lang) }

    private suspend fun update(kind: CatalogKind, copyId: Long, change: (TitleChoiceEntity) -> TitleChoiceEntity) {
        val cur = store.rows(kind, listOf(copyId)).firstOrNull() ?: TitleChoiceEntity(kind, copyId, null, null, 0)
        store.upsert(change(cur).copy(updatedAt = now()))
    }
}
