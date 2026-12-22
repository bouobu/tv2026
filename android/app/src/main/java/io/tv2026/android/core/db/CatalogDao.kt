package io.tv2026.android.core.db

import androidx.room.RoomDatabase
import androidx.paging.PagingSource
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import io.tv2026.android.core.data.ProviderIds
import androidx.room.RawQuery
import androidx.room.Transaction
import androidx.sqlite.db.SupportSQLiteQuery
import io.tv2026.android.core.data.Versions
import kotlinx.coroutines.flow.Flow

/** The five columns grouping needs (see core/data/Versions.kt), for films and series alike. */
data class GroupingRow(
    val id: Long,
    val name: String,
    val year: Int?,
    @ColumnInfo(name = "category_id") val categoryId: String,
    @ColumnInfo(name = "tmdb_id") val tmdbId: Long?,
)

@Dao
abstract class CatalogDao(private val db: RoomDatabase) {
    /**
     * Bulk rewrite of a 200k-row table: drop its indexes, rewrite, recreate them. Maintaining
     * 7 indexes row by row (and deleting row by row: Room's invalidation trigger prevents
     * SQLite's fast truncate) made the write ~3.5x slower. Run inside the transaction, so a
     * failure restores the old rows and indexes. The SQL is Room's own, from sqlite_master.
     */
    /** See [insertMany] (BulkInsert.kt). */
    protected fun <T> insertMany(table: String, columns: List<String>, rows: List<T>, bind: RowBinder.(T) -> Unit) =
        db.openHelper.writableDatabase.insertMany(table, columns, rows, bind)

    protected suspend fun withoutIndexes(table: String, block: suspend () -> Unit) {
        val w = db.openHelper.writableDatabase
        val indexes = w.query("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL", arrayOf(table))
            .use { c -> buildList { while (c.moveToNext()) add(c.getString(0) to c.getString(1)) } }
        val t0 = android.os.SystemClock.elapsedRealtime()
        indexes.forEach { (name, _) -> w.execSQL("DROP INDEX `$name`") }
        val t1 = android.os.SystemClock.elapsedRealtime()
        block()
        val t2 = android.os.SystemClock.elapsedRealtime()
        indexes.forEach { (_, sql) -> w.execSQL(sql) }
        val t3 = android.os.SystemClock.elapsedRealtime()
        android.util.Log.i("TV2026Refresh", "$table db detail: drop ${t1 - t0} ms, delete+insert ${t2 - t1} ms, indexes ${t3 - t2} ms")
    }

    // ------------------------------------------------------------ categories

    @Query("SELECT * FROM categories WHERE kind = :kind")
    abstract suspend fun categoryList(kind: CatalogKind): List<CategoryEntity>

    @Query("SELECT * FROM categories WHERE kind = :kind ORDER BY position")
    abstract fun categories(kind: CatalogKind): Flow<List<CategoryEntity>>

    @Query("DELETE FROM categories WHERE kind = :kind")
    abstract suspend fun deleteCategories(kind: CatalogKind)

    @Query("DELETE FROM categories WHERE kind = :kind AND category_id GLOB :glob")
    protected abstract suspend fun deleteCategoriesMatching(kind: CatalogKind, glob: String)

    @Query("DELETE FROM categories WHERE kind = :kind AND category_id NOT GLOB 'p[0-9]*:*'")
    protected abstract suspend fun deleteCategoriesOfFirst(kind: CatalogKind)

    /** One provider's categories (see ProviderIds.category). */
    open suspend fun deleteCategories(kind: CatalogKind, provider: Int) =
        if (provider == 0) deleteCategoriesOfFirst(kind)
        else deleteCategoriesMatching(kind, io.tv2026.android.core.data.ProviderIds.categoryGlob(provider))

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun insertCategories(rows: List<CategoryEntity>)

    // ------------------------------------------------------------ VOD

    @RawQuery(observedEntities = [VodStreamEntity::class])
    abstract fun vodPaging(query: SupportSQLiteQuery): PagingSource<Int, VodStreamEntity>

    @Query("SELECT * FROM vod_streams WHERE stream_id = :id")
    abstract suspend fun vod(id: Long): VodStreamEntity?

    /** All copies of a title: the preferred one, then best first (the [main] provider's on a tie). */
    @Query("SELECT * FROM vod_streams WHERE group_key = (SELECT group_key FROM vod_streams WHERE stream_id = :id) AND group_key != '' ORDER BY is_primary DESC, version_rank DESC, (stream_id >> 40) = :main DESC, stream_id")
    abstract fun vodVersions(id: Long, main: Int): Flow<List<VodStreamEntity>>

    /** Ids of all copies of the film [id] (itself included, even ungrouped). */
    @Query("SELECT stream_id FROM vod_streams WHERE stream_id = :id OR (group_key != '' AND group_key = (SELECT group_key FROM vod_streams WHERE stream_id = :id))")
    abstract suspend fun vodCopyIds(id: Long): List<Long>

    @Query("SELECT stream_id AS id, name, year, category_id, tmdb_id FROM vod_streams")
    abstract suspend fun vodGroupingRows(): List<GroupingRow>

    @Query("UPDATE vod_streams SET group_key = :key, display_name = :display, version_label = :label, version_rank = :rank, version_count = :count, is_primary = :primary WHERE stream_id = :id")
    protected abstract suspend fun setVodVersion(id: Long, key: String, display: String, label: String, rank: Int, count: Int, primary: Boolean)

    @Query("SELECT EXISTS(SELECT 1 FROM vod_streams WHERE group_key = '')")
    abstract suspend fun vodNeedsGrouping(): Boolean

    @Query("SELECT COUNT(*) FROM vod_streams")
    abstract fun vodCount(): Flow<Int>

    @Query("DELETE FROM vod_streams")
    abstract suspend fun deleteVod()

    @Query("DELETE FROM vod_streams WHERE stream_id BETWEEN :from AND :to")
    abstract suspend fun deleteVodRange(from: Long, to: Long)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun insertVod(rows: List<VodStreamEntity>)

    @Transaction
    open suspend fun replaceVod(provider: Int, categories: List<CategoryEntity>, rows: List<VodStreamEntity>) {
        deleteCategories(CatalogKind.VOD, provider)
        insertCategories(categories)
        withoutIndexes("vod_streams") {
            deleteVodRange(ProviderIds.first(provider), ProviderIds.last(provider))
            insertMany("vod_streams", VOD_COLUMNS, rows) { r ->
                long(r.streamId); text(r.name); text(r.searchName); text(r.streamIcon); double(r.rating)
                text(r.containerExtension); text(r.categoryId); long(r.year?.toLong()); long(r.addedAt); long(r.tmdbId)
                text(r.groupKey); text(r.displayName); text(r.versionLabel); long(r.versionRank.toLong())
                long(r.versionCount.toLong()); bool(r.isPrimary)
            }
        }
    }

    // ------------------------------------------------------------ series

    @RawQuery(observedEntities = [SeriesEntity::class])
    abstract fun seriesPaging(query: SupportSQLiteQuery): PagingSource<Int, SeriesEntity>

    @Query("SELECT * FROM series WHERE series_id = :id")
    abstract suspend fun series(id: Long): SeriesEntity?

    @Query("SELECT * FROM series WHERE group_key = (SELECT group_key FROM series WHERE series_id = :id) AND group_key != '' ORDER BY is_primary DESC, version_rank DESC, (series_id >> 40) = :main DESC, series_id")
    abstract fun seriesVersions(id: Long, main: Int): Flow<List<SeriesEntity>>

    /** Ids of all copies of the series [id] (itself included, even ungrouped). */
    @Query("SELECT series_id FROM series WHERE series_id = :id OR (group_key != '' AND group_key = (SELECT group_key FROM series WHERE series_id = :id))")
    abstract suspend fun seriesCopyIds(id: Long): List<Long>

    @Query("SELECT series_id AS id, name, year, category_id, tmdb_id FROM series")
    abstract suspend fun seriesGroupingRows(): List<GroupingRow>

    @Query("UPDATE series SET group_key = :key, display_name = :display, version_label = :label, version_rank = :rank, version_count = :count, is_primary = :primary WHERE series_id = :id")
    protected abstract suspend fun setSeriesVersion(id: Long, key: String, display: String, label: String, rank: Int, count: Int, primary: Boolean)

    @Query("SELECT EXISTS(SELECT 1 FROM series WHERE group_key = '')")
    abstract suspend fun seriesNeedsGrouping(): Boolean

    @Query("SELECT COUNT(*) FROM series")
    abstract fun seriesCount(): Flow<Int>

    @Query("DELETE FROM series")
    abstract suspend fun deleteSeries()

    @Query("DELETE FROM series WHERE series_id BETWEEN :from AND :to")
    abstract suspend fun deleteSeriesRange(from: Long, to: Long)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun insertSeries(rows: List<SeriesEntity>)

    @Transaction
    open suspend fun replaceSeries(provider: Int, categories: List<CategoryEntity>, rows: List<SeriesEntity>) {
        deleteCategories(CatalogKind.SERIES, provider)
        insertCategories(categories)
        withoutIndexes("series") {
            deleteSeriesRange(ProviderIds.first(provider), ProviderIds.last(provider))
            insertMany("series", SERIES_COLUMNS, rows) { r ->
                long(r.seriesId); text(r.name); text(r.searchName); text(r.cover); double(r.rating); text(r.categoryId)
                long(r.year?.toLong()); long(r.lastModified); text(r.plot); text(r.genre); long(r.tmdbId)
                text(r.groupKey); text(r.displayName); text(r.versionLabel); long(r.versionRank.toLong())
                long(r.versionCount.toLong()); bool(r.isPrimary)
            }
        }
    }

    // ------------------------------------------------------------ live

    @RawQuery(observedEntities = [LiveStreamEntity::class, io.tv2026.android.core.data.LiveFavoriteEntity::class, io.tv2026.android.core.data.LiveRecentEntity::class])
    abstract fun livePaging(query: SupportSQLiteQuery): PagingSource<Int, LiveStreamEntity>

    /** A [LiveQuery] list whole (the guide grid's rows), followed. */
    @RawQuery(observedEntities = [LiveStreamEntity::class, io.tv2026.android.core.data.LiveFavoriteEntity::class, io.tv2026.android.core.data.LiveRecentEntity::class])
    abstract fun liveRows(query: SupportSQLiteQuery): Flow<List<LiveStreamEntity>>

    /** The ids of a [LiveQuery] list (built with idsOnly), for zapping. */
    @RawQuery
    abstract suspend fun liveIds(query: SupportSQLiteQuery): List<Long>

    @Query("SELECT * FROM live_streams WHERE stream_id = :id")
    abstract suspend fun live(id: Long): LiveStreamEntity?

    @Query("SELECT COUNT(*) FROM live_streams")
    abstract fun liveCount(): Flow<Int>

    @Query("DELETE FROM live_streams")
    abstract suspend fun deleteLive()

    @Query("DELETE FROM live_streams WHERE stream_id BETWEEN :from AND :to")
    abstract suspend fun deleteLiveRange(from: Long, to: Long)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun insertLive(rows: List<LiveStreamEntity>)

    @Transaction
    open suspend fun replaceLive(provider: Int, categories: List<CategoryEntity>, rows: List<LiveStreamEntity>) {
        deleteCategories(CatalogKind.LIVE, provider)
        insertCategories(categories)
        withoutIndexes("live_streams") {
            deleteLiveRange(ProviderIds.first(provider), ProviderIds.last(provider))
            insertMany("live_streams", LIVE_COLUMNS, rows) { r ->
                long(r.streamId); text(r.name); text(r.searchName); text(r.icon); long(r.number?.toLong())
                text(r.epgChannelId); text(r.categoryId); bool(r.hasArchive); long(r.position.toLong())
            }
        }
    }

    /** Everything of a removed provider. */
    @Transaction
    open suspend fun deleteProvider(provider: Int) {
        for (kind in CatalogKind.entries) deleteCategories(kind, provider)
        deleteVodRange(ProviderIds.first(provider), ProviderIds.last(provider))
        deleteSeriesRange(ProviderIds.first(provider), ProviderIds.last(provider))
        deleteLiveRange(ProviderIds.first(provider), ProviderIds.last(provider))
        // Its "en cours" cards could no longer play ("Vu" marks are kept: harmless, and back
        // in use if the same provider is added again under this number — it never is).
        deleteProgressRange(ProviderIds.first(provider), ProviderIds.last(provider))
        // Its "Ma liste" entries (unplayable now) and the new-episode checks of titles gone.
        deleteMyListRange(ProviderIds.first(provider), ProviderIds.last(provider))
        deleteOrphanNewEpisodes()
        deleteLiveFavoritesRange(ProviderIds.first(provider), ProviderIds.last(provider))
        deleteRemindersRange(ProviderIds.first(provider), ProviderIds.last(provider))
        deleteLiveRecentRange(ProviderIds.first(provider), ProviderIds.last(provider))
        deleteGuide(provider)
        deleteGuideStaging(provider)
    }

    @Query("DELETE FROM epg_programmes WHERE provider = :provider")
    protected abstract suspend fun deleteGuide(provider: Int)

    /** An import cut short (or under way) for it. */
    @Query("DELETE FROM epg_staging WHERE provider = :provider")
    protected abstract suspend fun deleteGuideStaging(provider: Int)

    /** A provider's channels' guide ids (trimmed), for the guide import. */
    @Query("SELECT DISTINCT TRIM(epg_channel_id) FROM live_streams WHERE stream_id BETWEEN :first AND :last AND epg_channel_id IS NOT NULL AND TRIM(epg_channel_id) <> ''")
    abstract suspend fun epgChannelIds(first: Long, last: Long): List<String>

    /** A provider's channels under these guide ids (several channels may share one). */
    @Query("SELECT * FROM live_streams WHERE stream_id BETWEEN :first AND :last AND TRIM(epg_channel_id) IN (:ids) ORDER BY position")
    abstract suspend fun liveByGuideIds(first: Long, last: Long, ids: List<String>): List<LiveStreamEntity>

    @Query("SELECT EXISTS(SELECT 1 FROM live_streams WHERE stream_id BETWEEN :first AND :last AND has_archive = 1)")
    abstract suspend fun hasReplay(first: Long, last: Long): Boolean

    @Query("DELETE FROM live_favorites WHERE stream_id BETWEEN :first AND :last")
    protected abstract suspend fun deleteLiveFavoritesRange(first: Long, last: Long)

    @Query("DELETE FROM reminders WHERE stream_id BETWEEN :first AND :last")
    protected abstract suspend fun deleteRemindersRange(first: Long, last: Long)

    @Query("DELETE FROM live_recent WHERE stream_id BETWEEN :first AND :last")
    protected abstract suspend fun deleteLiveRecentRange(first: Long, last: Long)

    @Query("DELETE FROM my_list WHERE id BETWEEN :first AND :last")
    protected abstract suspend fun deleteMyListRange(first: Long, last: Long)

    @Query("DELETE FROM new_episodes WHERE group_key NOT IN (SELECT group_key FROM series)")
    protected abstract suspend fun deleteOrphanNewEpisodes()

    @Query("DELETE FROM progress WHERE media_id BETWEEN :first AND :last")
    protected abstract suspend fun deleteProgressRange(first: Long, last: Long)

    @Transaction
    open suspend fun setVodVersions(rows: List<Versions.Output>) {
        rows.forEach { setVodVersion(it.id, it.groupKey, it.displayName, it.label, it.rank, it.count, it.primary) }
    }

    @Transaction
    open suspend fun setSeriesVersions(rows: List<Versions.Output>) {
        rows.forEach { setSeriesVersion(it.id, it.groupKey, it.displayName, it.label, it.rank, it.count, it.primary) }
    }

    internal companion object {
        const val CHUNK = 500
        internal val VOD_COLUMNS = listOf(
            "stream_id", "name", "search_name", "stream_icon", "rating", "container_extension", "category_id", "year",
            "added_at", "tmdb_id", "group_key", "display_name", "version_label", "version_rank", "version_count", "is_primary",
        )
        internal val SERIES_COLUMNS = listOf(
            "series_id", "name", "search_name", "cover", "rating", "category_id", "year", "last_modified", "plot", "genre",
            "tmdb_id", "group_key", "display_name", "version_label", "version_rank", "version_count", "is_primary",
        )
        internal val LIVE_COLUMNS = listOf(
            "stream_id", "name", "search_name", "icon", "number", "epg_channel_id", "category_id", "has_archive", "position",
        )
    }
}
