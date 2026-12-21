package io.tv2026.android.core.db

import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.tv2026.android.core.data.LiveChannels
import io.tv2026.android.core.data.LiveList
import io.tv2026.android.core.data.LiveSpecial
import io.tv2026.android.core.data.ProviderIds
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** The Direct lists' SQL (LiveQuery) on a real database: joins, order, provider range. */
@RunWith(AndroidJUnit4::class)
class LiveListDbTest {
    private val db = Room.inMemoryDatabaseBuilder(InstrumentationRegistry.getInstrumentation().targetContext, AppDatabase::class.java).build()
    private var clock = 1L
    private val live = LiveChannels(db.liveDao(), now = { clock++ })

    private fun ch(provider: Int, id: Long, position: Int, cat: String = "1") =
        LiveStreamEntity(ProviderIds.global(provider, id), "Chaîne $id", "chaine $id", null, null, null, cat, false, position)

    private fun ids(list: LiveList) = runBlocking { db.catalogDao().liveIds(LiveQuery.build(list, idsOnly = true)) }

    @After fun close() = db.close()

    @Test fun lists_inTheirOrder() = runBlocking {
        db.catalogDao().replaceLive(0, emptyList(), listOf(ch(0, 1, 2), ch(0, 2, 1), ch(0, 3, 3, cat = "2")))
        db.catalogDao().replaceLive(1, emptyList(), listOf(ch(1, 1, 1)))
        val p0 = ProviderIds.global(0, 0)
        assertEquals(listOf(2L, 1L, 3L).map { p0 + it }, ids(LiveList(provider = 0)))
        assertEquals(listOf(p0 + 3), ids(LiveList(provider = 0, category = "2")))

        live.toggleFavorite(p0 + 3); live.toggleFavorite(p0 + 1); live.toggleFavorite(ProviderIds.global(1, 1))
        assertEquals(listOf(p0 + 3, p0 + 1), ids(LiveList(provider = 0, special = LiveSpecial.FAVORITES)))
        live.moveFavorite(p0 + 1, -1)
        assertEquals(listOf(p0 + 1, p0 + 3), ids(LiveList(provider = 0, special = LiveSpecial.FAVORITES)))

        live.recordWatched(p0 + 2); live.recordWatched(p0 + 1)
        assertEquals(listOf(p0 + 1, p0 + 2), ids(LiveList(provider = 0, special = LiveSpecial.RECENTS)))

        // A provider removed: its favourites and recents go with it.
        db.catalogDao().deleteProvider(0)
        assertEquals(listOf(ProviderIds.global(1, 1)), db.liveDao().favorites().map { it.streamId })
        assertEquals(emptyList<Long>(), db.liveDao().recents().map { it.streamId })
    }
}
