package io.tv2026.android.core.data

import kotlinx.coroutines.sync.withLock
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

/** Which channels Direct lists (and the player zaps through). */
enum class LiveSpecial { FAVORITES, RECENTS }

data class LiveList(
    val provider: Int? = null,
    val category: String? = null,
    val special: LiveSpecial? = null,
    val search: String = "",
) {
    companion object {
        /** Direct opens on "Favoris" when the provider shown has some, else on "Tout". */
        fun startOn(favorites: List<Long>, provider: Int): LiveSpecial? =
            LiveSpecial.FAVORITES.takeIf { favorites.any { ProviderIds.provider(it) == provider } }

        /**
         * The list to zap through when a channel was opened from elsewhere (a reminder, "Ce
         * soir"): its provider's favourites if it is one, else all of that provider's channels.
         */
        fun around(channel: Long, favorite: Boolean): LiveList =
            LiveList(provider = ProviderIds.provider(channel), special = if (favorite) LiveSpecial.FAVORITES else null)
    }
}

/** A favourite channel; [position] orders them (per provider, as Direct shows one at a time). */
@Entity(tableName = "live_favorites", primaryKeys = ["stream_id"])
data class LiveFavoriteEntity(
    @ColumnInfo(name = "stream_id") val streamId: Long,
    val position: Int,
    @ColumnInfo(name = "added_at") val addedAt: Long,
)

/** A channel watched lately (the last [LiveChannels.RECENTS] per provider). */
@Entity(tableName = "live_recent", primaryKeys = ["stream_id"])
data class LiveRecentEntity(
    @ColumnInfo(name = "stream_id") val streamId: Long,
    @ColumnInfo(name = "watched_at") val watchedAt: Long,
)

@Dao
interface LiveDao {
    @Query("SELECT stream_id FROM live_favorites ORDER BY position, added_at")
    fun favoriteIds(): Flow<List<Long>>

    @Query("SELECT * FROM live_favorites ORDER BY position, added_at")
    suspend fun favorites(): List<LiveFavoriteEntity>

    @Upsert
    suspend fun upsertFavorites(rows: List<LiveFavoriteEntity>)

    @Query("DELETE FROM live_favorites WHERE stream_id = :id")
    suspend fun deleteFavorite(id: Long)

    @Query("SELECT * FROM live_recent ORDER BY watched_at DESC")
    suspend fun recents(): List<LiveRecentEntity>

    @Upsert
    suspend fun upsertRecent(row: LiveRecentEntity)

    @Query("DELETE FROM live_recent WHERE stream_id IN (:ids)")
    suspend fun deleteRecents(ids: List<Long>)
}

/** Favourite channels (synced, see LiveFavSource) and channels watched lately (this device's). */
class LiveChannels(private val dao: LiveDao, private val now: () -> Long = System::currentTimeMillis) {
    val favoriteIds: Flow<List<Long>> = dao.favoriteIds()

    /** One change of the favourites at a time: each reads the list, then writes places in it. */
    private val favLock = kotlinx.coroutines.sync.Mutex()

    /** Added at the end of its provider's favourites, or removed. */
    suspend fun toggleFavorite(id: Long): Unit = favLock.withLock {
        val all = dao.favorites()
        if (all.any { it.streamId == id }) { dao.deleteFavorite(id); return@withLock }
        val last = all.filter { ProviderIds.provider(it.streamId) == ProviderIds.provider(id) }.maxOfOrNull { it.position } ?: -1
        dao.upsertFavorites(listOf(LiveFavoriteEntity(id, last + 1, now())))
    }

    /** One place up ([delta] < 0) or down among its provider's favourites. */
    suspend fun moveFavorite(id: Long, delta: Int): Unit = favLock.withLock {
        val mine = dao.favorites().filter { ProviderIds.provider(it.streamId) == ProviderIds.provider(id) }
        val i = mine.indexOfFirst { it.streamId == id }
        val j = i + delta.coerceIn(-1, 1)
        if (i < 0 || j !in mine.indices || j == i) return@withLock
        // Positions renumbered in the list's order, then the two swapped: ties (two devices
        // adding at once) can't block a move.
        val order = mine.toMutableList().apply { add(j, removeAt(i)) }
        dao.upsertFavorites(order.mapIndexedNotNull { n, f -> if (f.position == n) null else f.copy(position = n) })
    }

    /** Puts the channel first in "Récentes"; the oldest beyond [RECENTS] (per provider) go. */
    suspend fun recordWatched(id: Long) {
        dao.upsertRecent(LiveRecentEntity(id, now()))
        val old = dao.recents().filter { ProviderIds.provider(it.streamId) == ProviderIds.provider(id) }.drop(RECENTS)
        if (old.isNotEmpty()) dao.deleteRecents(old.map { it.streamId })
    }

    companion object { const val RECENTS = 10 }
}
