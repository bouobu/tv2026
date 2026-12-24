package io.tv2026.android.core.data

import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class FakeLiveDao : LiveDao {
    val favs = MutableStateFlow<Map<Long, LiveFavoriteEntity>>(emptyMap())
    val recent = mutableMapOf<Long, LiveRecentEntity>()
    override fun favoriteIds(): Flow<List<Long>> = favs.map { m -> m.values.sortedWith(compareBy({ it.position }, { it.addedAt })).map { it.streamId } }
    override suspend fun favorites() = favs.value.values.sortedWith(compareBy({ it.position }, { it.addedAt }))
    override suspend fun upsertFavorites(rows: List<LiveFavoriteEntity>) { favs.value = favs.value + rows.associateBy { it.streamId } }
    override suspend fun deleteFavorite(id: Long) { favs.value = favs.value - id }
    override suspend fun recents() = recent.values.sortedByDescending { it.watchedAt }
    override suspend fun upsertRecent(row: LiveRecentEntity) { recent[row.streamId] = row }
    override suspend fun deleteRecents(ids: List<Long>) { ids.forEach { recent.remove(it) } }
}

class LiveChannelsTest {
    private val dao = FakeLiveDao()
    private var clock = 100L
    private val live = LiveChannels(dao, now = { clock++ })
    private fun p0(id: Long) = ProviderIds.global(0, id)
    private fun p1(id: Long) = ProviderIds.global(1, id)

    @Test fun toggle_addsAtTheEnd_thenRemoves() = runBlocking {
        live.toggleFavorite(p0(1)); live.toggleFavorite(p0(2))
        assertEquals(listOf(p0(1), p0(2)), dao.favoriteIds().first())
        live.toggleFavorite(p0(1))
        assertEquals(listOf(p0(2)), dao.favoriteIds().first())
    }

    @Test fun move_swapsWithItsNeighbour_inTheSameProviderOnly() = runBlocking {
        live.toggleFavorite(p0(1)); live.toggleFavorite(p1(5)); live.toggleFavorite(p0(2)); live.toggleFavorite(p0(3))
        live.moveFavorite(p0(3), -1)
        assertEquals(listOf(p0(1), p0(3), p0(2)), dao.favoriteIds().first().filter { ProviderIds.provider(it) == 0 })
        live.moveFavorite(p0(1), -1) // already first: nothing
        live.moveFavorite(p0(2), +1) // already last: nothing
        assertEquals(listOf(p0(1), p0(3), p0(2)), dao.favoriteIds().first().filter { ProviderIds.provider(it) == 0 })
        assertEquals(listOf(p1(5)), dao.favoriteIds().first().filter { ProviderIds.provider(it) == 1 })
    }

    @Test fun recents_keepTheLastTenPerProvider() = runBlocking {
        for (i in 1L..12L) live.recordWatched(p0(i))
        live.recordWatched(p1(1))
        live.recordWatched(p0(5)) // watched again: moves first, nothing more dropped
        val ids = dao.recents().map { it.streamId }
        assertEquals(p0(5), ids.first())
        assertEquals(10, ids.count { ProviderIds.provider(it) == 0 })
        assertEquals(setOf(p0(1), p0(2)), (1L..12L).map(::p0).toSet() - ids.toSet())
        assertEquals(1, ids.count { ProviderIds.provider(it) == 1 })
    }

    @Test fun opened_withoutAList_zapsThroughFavouritesOrTheWholeProvider() {
        val id = ProviderIds.global(2, 77)
        assertEquals(LiveList(provider = 2, special = LiveSpecial.FAVORITES), LiveList.around(id, favorite = true))
        assertEquals(LiveList(provider = 2), LiveList.around(id, favorite = false))
    }

    @Test fun direct_opensOnFavourites_whenTheProviderShownHasSome() {
        assertEquals(LiveSpecial.FAVORITES, LiveList.startOn(listOf(ProviderIds.global(1, 5)), provider = 1))
        assertEquals("none for this provider: Tout", null, LiveList.startOn(listOf(ProviderIds.global(2, 5)), provider = 1))
        assertEquals(null, LiveList.startOn(emptyList(), provider = 0))
    }

    @Test fun twoAddedAtOnce_eachItsOwnPlace() = runBlocking {
        // A slow database: both used to read "nothing yet" and take place 0.
        val slow = object : LiveDao by dao { override suspend fun favorites() = dao.favorites().also { kotlinx.coroutines.yield() } }
        val l = LiveChannels(slow, now = { clock++ })
        listOf(async { l.toggleFavorite(p0(1)) }, async { l.toggleFavorite(p0(2)) }).forEach { it.await() }
        assertEquals(listOf(0, 1), dao.favorites().map { it.position })
    }
}
