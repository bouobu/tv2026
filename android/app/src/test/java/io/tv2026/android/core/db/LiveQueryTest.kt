package io.tv2026.android.core.db

import io.tv2026.android.core.data.LiveList
import io.tv2026.android.core.data.LiveSpecial
import io.tv2026.android.core.data.ProviderIds
import org.junit.Assert.assertEquals
import org.junit.Test

class LiveQueryTest {
    @Test fun categoryAndSearch_inTheProvidersOrder() {
        val q = LiveQuery.build(LiveList(provider = 1, category = "7", search = "tf1"))
        assertEquals(
            "SELECT s.* FROM live_streams s WHERE s.stream_id BETWEEN ? AND ? AND s.category_id = ? AND s.search_name LIKE ? ORDER BY s.position",
            q.sql,
        )
        assertEquals(4, q.argCount)
    }

    @Test fun favourites_inTheUsersOrder() {
        val q = LiveQuery.build(LiveList(provider = 0, special = LiveSpecial.FAVORITES))
        assertEquals(
            "SELECT s.* FROM live_streams s JOIN live_favorites f ON f.stream_id = s.stream_id " +
                "WHERE s.stream_id BETWEEN ? AND ? ORDER BY f.position, f.added_at",
            q.sql,
        )
    }

    @Test fun recents_lastWatchedFirst() {
        val q = LiveQuery.build(LiveList(provider = 0, special = LiveSpecial.RECENTS))
        assertEquals(
            "SELECT s.* FROM live_streams s JOIN live_recent r ON r.stream_id = s.stream_id " +
                "WHERE s.stream_id BETWEEN ? AND ? ORDER BY r.watched_at DESC",
            q.sql,
        )
    }

    @Test fun ids_forZapping_sameListSameOrder() {
        val list = LiveList(provider = 2, category = "3")
        assertEquals(
            LiveQuery.build(list).sql.replace("SELECT s.*", "SELECT s.stream_id"),
            LiveQuery.build(list, idsOnly = true).sql,
        )
    }

    @Test fun noProvider_noRange() {
        assertEquals("SELECT s.* FROM live_streams s ORDER BY s.position", LiveQuery.build(LiveList()).sql)
        assertEquals(ProviderIds.first(1), LiveList(provider = 1).let { ProviderIds.first(it.provider!!) })
    }
}
