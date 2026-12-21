package io.tv2026.android.core.data

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import io.tv2026.android.core.db.CatalogDao
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.map

/**
 * A film or series put aside to watch later ("Ma liste"). [groupKey]: its copies (versions)
 * count as the same title; '' when it has none.
 */
@Entity(tableName = "my_list", primaryKeys = ["kind", "id"])
data class MyListEntity(
    val kind: CatalogKind,
    val id: Long,
    val title: String,
    val image: String?,
    @ColumnInfo(name = "group_key") val groupKey: String,
    @ColumnInfo(name = "added_at") val addedAt: Long,
)

@Dao
abstract class MyListDao {
    @Query("SELECT * FROM my_list ORDER BY added_at DESC")
    abstract fun observe(): Flow<List<MyListEntity>>

    @Query("SELECT * FROM my_list")
    abstract suspend fun all(): List<MyListEntity>

    @Query("SELECT EXISTS(SELECT 1 FROM my_list WHERE kind = :kind AND (id = :id OR (:group != '' AND group_key = :group)))")
    abstract fun contains(kind: CatalogKind, id: Long, group: String): Flow<Boolean>

    @Upsert
    abstract suspend fun upsert(row: MyListEntity)

    /** The title and its other copies. */
    @Query("DELETE FROM my_list WHERE kind = :kind AND (id = :id OR (:group != '' AND group_key = :group))")
    abstract suspend fun remove(kind: CatalogKind, id: Long, group: String): Int

    @Query("DELETE FROM my_list WHERE kind = :kind AND id = :id")
    abstract suspend fun delete(kind: CatalogKind, id: Long)

    /**
     * Group keys taken again from the catalogue: an entry synced before its title was loaded
     * here has none, and an update may regroup titles.
     */
    @Query(
        """UPDATE my_list SET group_key = COALESCE(CASE kind
             WHEN 'VOD' THEN (SELECT group_key FROM vod_streams WHERE stream_id = my_list.id)
             ELSE (SELECT group_key FROM series WHERE series_id = my_list.id) END, group_key)""",
    )
    abstract suspend fun refreshGroups()
}

data class MyListItem(val entry: MyListEntity, val versions: Int)

/**
 * "Ma liste": added from a title's page, shown first in Accueil, left when the title is
 * started (it then shows in "en cours").
 */
class MyList(private val dao: MyListDao, private val catalog: CatalogDao, private val now: () -> Long = System::currentTimeMillis) {
    /** With how many versions each has in the catalogue (shown under it, as in the grids). */
    val items: Flow<List<MyListItem>> = dao.observe().map { list ->
        list.map { e ->
            val versions = when (e.kind) {
                CatalogKind.VOD -> catalog.vod(e.id)?.versionCount
                CatalogKind.SERIES -> catalog.series(e.id)?.versionCount
                CatalogKind.LIVE -> null
            } ?: 1
            MyListItem(e, versions)
        }
    }

    private suspend fun group(kind: CatalogKind, id: Long): String = when (kind) {
        CatalogKind.VOD -> catalog.vod(id)?.groupKey
        CatalogKind.SERIES -> catalog.series(id)?.groupKey
        CatalogKind.LIVE -> null
    }.orEmpty()

    /** The title (or one of its copies) is in the list. */
    fun contains(kind: CatalogKind, id: Long): Flow<Boolean> = kotlinx.coroutines.flow.flow { emitAll(dao.contains(kind, id, group(kind, id))) }

    /** Shown under the cleaned-up name of the catalogue ("Big Buck Bunny", not "FR - Big Buck Bunny (2008)"). */
    suspend fun add(kind: CatalogKind, id: Long, title: String, image: String?) {
        val name = when (kind) {
            CatalogKind.VOD -> catalog.vod(id)?.displayName
            CatalogKind.SERIES -> catalog.series(id)?.displayName
            CatalogKind.LIVE -> null
        }?.takeIf { it.isNotBlank() } ?: title
        dao.upsert(MyListEntity(kind, id, name, image, group(kind, id), now()))
    }

    suspend fun remove(kind: CatalogKind, id: Long) {
        dao.remove(kind, id, group(kind, id))
    }

    /** Playback started: a film, or the series of an episode, leaves the list. */
    suspend fun started(req: PlayRequest) {
        when (req.kind) {
            PlayKind.MOVIE -> remove(CatalogKind.VOD, req.id)
            PlayKind.EPISODE -> req.parentId?.let { remove(CatalogKind.SERIES, it) }
            PlayKind.LIVE, PlayKind.REPLAY -> Unit
        }
    }

    /** After a catalogue update: see [MyListDao.refreshGroups]. */
    suspend fun refreshGroups() = dao.refreshGroups()

    /** From another device: its group key is this device's own (or '' until its title is loaded, see [refreshGroups]). */
    suspend fun put(kind: CatalogKind, id: Long, title: String, image: String?, addedAt: Long) {
        dao.upsert(MyListEntity(kind, id, title, image, group(kind, id), addedAt))
    }
}
