package io.tv2026.android.core.db

import androidx.sqlite.db.SimpleSQLiteQuery
import io.tv2026.android.core.data.SearchText

enum class SortOrder { RECENT, NAME, RATING, PROVIDER }

/**
 * Builds the listing query for one catalogue table: optional category, tolerant
 * multi-word search on `search_name` (all words, any order), and a sort.
 * Only fixed identifiers are interpolated; user input goes through bind args.
 */
object CatalogQuery {
    fun build(
        table: String,
        categoryId: String?,
        search: String,
        sort: SortOrder,
        recentColumn: String,
        /** Set for films/series: one row per group of copies (the best-ranked one). */
        groupIdColumn: String? = null,
        /** Films/series: only titles with this TMDB genre (see Genres.kt). */
        genre: Pair<CatalogKind, Int>? = null,
        /** Only ids in this range (one provider's, see ProviderIds): column, first, last. */
        idRange: Triple<String, Long, Long>? = null,
        /** Films/series: only titles with a French copy (see Versions.FRENCH_RANK). */
        frenchOnly: Boolean = false,
    ): SimpleSQLiteQuery {
        val fr = io.tv2026.android.core.data.Versions.FRENCH_RANK
        val where = mutableListOf<String>()
        val args = mutableListOf<Any>()
        // Genres belong to a whole group of copies: filtering on them keeps whole groups.
        val genreWhere = genre?.let { "group_key IN (SELECT group_key FROM title_genres WHERE kind = ? AND genre_id = ?)" }
        val genreArgs = genre?.let { listOf<Any>(it.first.name, it.second) }.orEmpty()
        if (!categoryId.isNullOrEmpty()) {
            where += "category_id = ?"
            args += categoryId
        }
        idRange?.let { (column, first, last) ->
            where += "$column BETWEEN ? AND ?"
            args += first; args += last
        }
        for (p in SearchText.likePatterns(search)) {
            where += "search_name LIKE ?"
            args += p
        }
        // SQLite sorts NULLs first ascending, so last descending: no "IS NULL" term needed,
        // which lets the (is_primary, recent) index deliver the default order.
        val order = when (sort) {
            SortOrder.RECENT -> "$recentColumn DESC, name COLLATE NOCASE"
            SortOrder.NAME -> if (groupIdColumn != null) "display_name COLLATE NOCASE, name COLLATE NOCASE" else "name COLLATE NOCASE"
            SortOrder.RATING -> "rating DESC, name COLLATE NOCASE"
            SortOrder.PROVIDER -> "position"
        }
        // Unfiltered films/series: read the precomputed preferred copies. GROUP BY over the
        // whole table (200k rows) per page made opening a tab take seconds on a TV box.
        if (groupIdColumn != null && where.isEmpty()) {
            val g = genreWhere?.let { " AND $it" }.orEmpty() + if (frenchOnly) " AND version_rank >= $fr" else ""
            return SimpleSQLiteQuery("SELECT * FROM $table WHERE is_primary = 1$g ORDER BY $order", genreArgs.toTypedArray())
        }
        if (genreWhere != null) { where += genreWhere; args.addAll(genreArgs) }
        // The whole group counts: a search may match only its English copy ("Arrival").
        if (frenchOnly && groupIdColumn != null) {
            where += "group_key IN (SELECT group_key FROM $table WHERE is_primary = 1 AND version_rank >= $fr)"
        }
        val sql = buildString {
            // SQLite: with MAX(), the bare columns come from the row holding the maximum,
            // i.e. the best copy of each group; on a tie, the one the grids show (is_primary:
            // the main provider's when several have it).
            if (groupIdColumn != null) append("SELECT *, MAX(version_rank * 2 + is_primary) AS best_rank FROM ").append(table)
            else append("SELECT * FROM ").append(table)
            if (where.isNotEmpty()) append(" WHERE ").append(where.joinToString(" AND "))
            if (groupIdColumn != null) append(" GROUP BY CASE WHEN group_key = '' THEN 'id:' || $groupIdColumn ELSE group_key END")
            append(" ORDER BY ").append(order)
        }
        return SimpleSQLiteQuery(sql, args.toTypedArray())
    }
}
