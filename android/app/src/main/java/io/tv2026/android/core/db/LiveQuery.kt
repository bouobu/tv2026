package io.tv2026.android.core.db

import androidx.sqlite.db.SimpleSQLiteQuery
import io.tv2026.android.core.data.LiveList
import io.tv2026.android.core.data.LiveSpecial
import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.data.SearchText

/**
 * The channels of a [LiveList], in the order Direct shows them: the provider's order, the
 * user's for favourites, last watched first for "Récentes". [idsOnly]: the same list as ids
 * (what the player zaps through).
 */
object LiveQuery {
    fun build(list: LiveList, idsOnly: Boolean = false): SimpleSQLiteQuery {
        val where = mutableListOf<String>()
        val args = mutableListOf<Any>()
        list.provider?.let { p ->
            where += "s.stream_id BETWEEN ? AND ?"
            args += ProviderIds.first(p); args += ProviderIds.last(p)
        }
        if (list.special == null && !list.category.isNullOrEmpty()) {
            where += "s.category_id = ?"
            args += list.category
        }
        for (p in SearchText.likePatterns(list.search)) {
            where += "s.search_name LIKE ?"
            args += p
        }
        val (join, order) = when (list.special) {
            LiveSpecial.FAVORITES -> " JOIN live_favorites f ON f.stream_id = s.stream_id" to "f.position, f.added_at"
            LiveSpecial.RECENTS -> " JOIN live_recent r ON r.stream_id = s.stream_id" to "r.watched_at DESC"
            null -> "" to "s.position"
        }
        val sql = buildString {
            append(if (idsOnly) "SELECT s.stream_id" else "SELECT s.*").append(" FROM live_streams s").append(join)
            if (where.isNotEmpty()) append(" WHERE ").append(where.joinToString(" AND "))
            append(" ORDER BY ").append(order)
        }
        return SimpleSQLiteQuery(sql, args.toTypedArray())
    }
}
