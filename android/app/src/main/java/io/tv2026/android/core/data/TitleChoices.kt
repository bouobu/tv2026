package io.tv2026.android.core.data

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import io.tv2026.android.core.db.CatalogKind
import kotlinx.coroutines.sync.withLock
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.player.Remembered
import io.tv2026.android.core.player.TitleMemory
import io.tv2026.android.core.player.titleCopy

/**
 * What a film or series was last watched with: the copy (its version), the subtitles (a
 * language, [io.tv2026.android.core.player.TrackChoice.OFF], or null: never chosen) and the
 * audio language (null: never picked by hand). One row per copy played. The title's memory: the
 * copy played last, and each language as last chosen ([subtitleAt], [audioAt]), whichever copy
 * or device it was chosen on.
 */
@Entity(tableName = "title_choices", primaryKeys = ["kind", "copy_id"])
data class TitleChoiceEntity(
    val kind: CatalogKind,
    @ColumnInfo(name = "copy_id") val copyId: Long,
    val subtitle: String?,
    val audio: String?,
    @ColumnInfo(name = "updated_at") val updatedAt: Long,
    @ColumnInfo(name = "subtitle_at", defaultValue = "0") val subtitleAt: Long = 0,
    @ColumnInfo(name = "audio_at", defaultValue = "0") val audioAt: Long = 0,
)

interface TitleChoiceStore {
    suspend fun rows(kind: CatalogKind, ids: List<Long>): List<TitleChoiceEntity>
    suspend fun upsert(row: TitleChoiceEntity)
    suspend fun delete(kind: CatalogKind, id: Long)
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
    abstract override suspend fun delete(kind: CatalogKind, id: Long)
}

class TitleChoices(private val store: TitleChoiceStore, private val now: () -> Long = System::currentTimeMillis) {
    /** One change at a time: a pick and the next episode starting must not undo each other. */
    private val lock = kotlinx.coroutines.sync.Mutex()

    /** The title's memory among [copies]: the copy played last, each language as last chosen. */
    suspend fun of(kind: CatalogKind, copies: List<Long>): TitleChoiceEntity? = merged(store.rows(kind, copies.distinct()))

    private fun merged(rows: List<TitleChoiceEntity>): TitleChoiceEntity? {
        val last = rows.maxByOrNull { it.updatedAt } ?: return null
        val sub = rows.filter { it.subtitle != null }.maxByOrNull { it.subtitleAt }
        val audio = rows.filter { it.audio != null }.maxByOrNull { it.audioAt }
        return last.copy(subtitle = sub?.subtitle, subtitleAt = sub?.subtitleAt ?: 0, audio = audio?.audio, audioAt = audio?.audioAt ?: 0)
    }

    /** The version last watched among [copies] (those the catalogue still has). */
    suspend fun latestOf(kind: CatalogKind, copies: List<Long>): Long? = of(kind, copies)?.copyId

    /** [copyId] starts playing: it becomes the title's version. */
    suspend fun played(kind: CatalogKind, copyId: Long, copies: List<Long>) = lock.withLock {
        val rows = store.rows(kind, (copies + copyId).distinct())
        val cur = rows.firstOrNull { it.copyId == copyId } ?: TitleChoiceEntity(kind, copyId, null, null, 0)
        store.upsert(cur.copy(updatedAt = stamp(rows)))
    }

    /** Chosen while watching [copyId], one of the title's [copies]. */
    suspend fun setSubtitle(kind: CatalogKind, copyId: Long, lang: String, copies: List<Long> = emptyList()) =
        update(kind, copyId, copies) { row, t -> row.copy(subtitle = lang, subtitleAt = t) }

    suspend fun setAudio(kind: CatalogKind, copyId: Long, lang: String, copies: List<Long> = emptyList()) =
        update(kind, copyId, copies) { row, t -> row.copy(audio = lang, audioAt = t) }

    private suspend fun update(kind: CatalogKind, copyId: Long, copies: List<Long>, change: (TitleChoiceEntity, Long) -> TitleChoiceEntity) = lock.withLock {
        val rows = store.rows(kind, (copies + copyId).distinct())
        val cur = rows.firstOrNull { it.copyId == copyId } ?: TitleChoiceEntity(kind, copyId, null, null, 0)
        val t = stamp(rows)
        store.upsert(change(cur, t).copy(updatedAt = maxOf(cur.updatedAt, t)))
    }

    /**
     * A copy's record from another device. It waits for a change under way here, and each
     * language goes to the newer of the two: a pick made here a moment ago isn't lost.
     */
    suspend fun synced(remote: TitleChoiceEntity) = lock.withLock {
        val cur = store.rows(remote.kind, listOf(remote.copyId)).firstOrNull()
        store.upsert(
            if (cur == null) remote else remote.copy(
                subtitle = if (cur.subtitleAt > remote.subtitleAt) cur.subtitle else remote.subtitle,
                subtitleAt = maxOf(cur.subtitleAt, remote.subtitleAt),
                audio = if (cur.audioAt > remote.audioAt) cur.audio else remote.audio,
                audioAt = maxOf(cur.audioAt, remote.audioAt),
                updatedAt = maxOf(cur.updatedAt, remote.updatedAt),
            ),
        )
    }

    /** Removed on another device. */
    suspend fun removed(kind: CatalogKind, copyId: Long) = lock.withLock { store.delete(kind, copyId) }

    /**
     * Now, but after anything already held for the title: a choice made here is the newest even
     * when another device's clock runs ahead.
     */
    private fun stamp(rows: List<TitleChoiceEntity>): Long =
        maxOf(now(), (rows.maxOfOrNull { maxOf(it.updatedAt, it.subtitleAt, it.audioAt) } ?: 0) + 1)
}

/** The player's view of [TitleChoices]: a request's title, with all its copies ([copies]). */
fun TitleChoices.memory(copies: suspend (CatalogKind, Long) -> List<Long>): TitleMemory = object : TitleMemory {
    override suspend fun played(req: PlayRequest) {
        val (kind, id) = req.titleCopy() ?: return
        played(kind, id, copies(kind, id))
    }

    override suspend fun choice(req: PlayRequest): Remembered? {
        val (kind, id) = req.titleCopy() ?: return null
        return of(kind, copies(kind, id) + id)?.let { Remembered(it.subtitle, it.audio) }
    }

    override suspend fun chose(req: PlayRequest, subtitle: String?, audio: String?) {
        val (kind, id) = req.titleCopy() ?: return
        val all = copies(kind, id)
        subtitle?.let { setSubtitle(kind, id, it, all) }
        audio?.let { setAudio(kind, id, it, all) }
    }
}
