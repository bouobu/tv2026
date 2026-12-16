package io.tv2026.android.core.db

import org.junit.Assert.assertEquals
import org.junit.Test

class CatalogQueryTest {
    @Test
    fun buildsFilteredQueryWithBindArgs() {
        val q = CatalogQuery.build("vod_streams", "12", "Élé phant'", SortOrder.RECENT, "added_at")
        assertEquals(
            "SELECT * FROM vod_streams WHERE category_id = ? AND search_name LIKE ? AND search_name LIKE ? " +
                "ORDER BY added_at DESC, name COLLATE NOCASE",
            q.sql,
        )
        assertEquals(3, q.argCount)
    }

    @Test
    fun noFilters() {
        val q = CatalogQuery.build("series", null, "", SortOrder.NAME, "last_modified")
        assertEquals("SELECT * FROM series ORDER BY name COLLATE NOCASE", q.sql)
    }

    @Test
    fun unfilteredGroupedListReadsPrimaryCopiesWithoutGroupBy() {
        val q = CatalogQuery.build("vod_streams", null, " ", SortOrder.RECENT, "added_at", groupIdColumn = "stream_id")
        assertEquals("SELECT * FROM vod_streams WHERE is_primary = 1 ORDER BY added_at DESC, name COLLATE NOCASE", q.sql)
    }

    @Test
    fun filteredGroupedListStillGroups() {
        val q = CatalogQuery.build("vod_streams", "12", "", SortOrder.RECENT, "added_at", groupIdColumn = "stream_id")
        assert(q.sql.contains("GROUP BY")) { q.sql }
    }

    @Test
    fun genreAloneReadsPrimaryCopies() {
        val q = CatalogQuery.build("vod_streams", null, "", SortOrder.RECENT, "added_at", groupIdColumn = "stream_id",
            genre = CatalogKind.VOD to 28)
        assertEquals(
            "SELECT * FROM vod_streams WHERE is_primary = 1 AND group_key IN " +
                "(SELECT group_key FROM title_genres WHERE kind = ? AND genre_id = ?) ORDER BY added_at DESC, name COLLATE NOCASE",
            q.sql,
        )
        assertEquals(2, q.argCount)
    }

    @Test
    fun genreWithSearchGroupsAndBindsInOrder() {
        val q = CatalogQuery.build("series", null, "dune", SortOrder.NAME, "last_modified", groupIdColumn = "series_id",
            genre = CatalogKind.SERIES to 18)
        assert(q.sql.contains("WHERE search_name LIKE ? AND group_key IN (SELECT group_key FROM title_genres WHERE kind = ? AND genre_id = ?)")) { q.sql }
        assert(q.sql.contains("GROUP BY")) { q.sql }
        assertEquals(3, q.argCount)
    }

    @Test
    fun frenchOnly_unfilteredReadsFrenchPrimaries() {
        val q = CatalogQuery.build("vod_streams", null, "", SortOrder.RECENT, "added_at", groupIdColumn = "stream_id", frenchOnly = true)
        assertEquals("SELECT * FROM vod_streams WHERE is_primary = 1 AND version_rank >= 30 ORDER BY added_at DESC, name COLLATE NOCASE", q.sql)
    }

    @Test
    fun frenchOnly_searchKeepsWholeGroupsWithAFrenchCopy() {
        val q = CatalogQuery.build("series", null, "arrival", SortOrder.NAME, "last_modified", groupIdColumn = "series_id", frenchOnly = true)
        assertEquals(
            "SELECT *, MAX(version_rank * 2 + is_primary) AS best_rank FROM series WHERE search_name LIKE ? AND " +
                "group_key IN (SELECT group_key FROM series WHERE is_primary = 1 AND version_rank >= 30) " +
                "GROUP BY CASE WHEN group_key = '' THEN 'id:' || series_id ELSE group_key END " +
                "ORDER BY display_name COLLATE NOCASE, name COLLATE NOCASE",
            q.sql,
        )
    }
}
