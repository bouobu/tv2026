package io.tv2026.android.core.db

import android.content.Context
import androidx.room.AutoMigration
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import io.tv2026.android.core.download.DownloadDao
import io.tv2026.android.core.download.DownloadEntity

/**
 * Local catalogue cache — Room counterpart of the desktop SQLite store
 * (`src/main/store/schema.ts`). Schema changes: bump [version] and ADD a
 * Migration; never edit one that has shipped (same rule as desktop).
 */
@Database(
    entities = [
        CategoryEntity::class, VodStreamEntity::class, SeriesEntity::class, LiveStreamEntity::class,
        ProgressEntity::class, DownloadEntity::class, TrendingEntity::class, WatchedEntity::class,
        GenreEntity::class, TitleGenreEntity::class, GenreLookupEntity::class,
        io.tv2026.android.core.data.NewEpisodesEntity::class,
        io.tv2026.android.core.sync.SyncRecordEntity::class,
        io.tv2026.android.core.data.MyListEntity::class,
        io.tv2026.android.core.data.TitleChoiceEntity::class,
        io.tv2026.android.core.data.LiveFavoriteEntity::class,
        io.tv2026.android.core.data.LiveRecentEntity::class,
        io.tv2026.android.core.epg.EpgProgrammeEntity::class,
        io.tv2026.android.core.epg.EpgStagingEntity::class,
        io.tv2026.android.core.reminder.ReminderEntity::class,
        io.tv2026.android.core.epg.EpgFtsEntity::class,
    ],
    version = 19,
    exportSchema = true,
    autoMigrations = [AutoMigration(from = 1, to = 2), AutoMigration(from = 2, to = 3), AutoMigration(from = 3, to = 4), AutoMigration(from = 4, to = 5)],
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun catalogDao(): CatalogDao
    abstract fun progressDao(): ProgressDao
    abstract fun downloadDao(): DownloadDao
    abstract fun trendingDao(): TrendingDao
    abstract fun genreDao(): GenreDao
    abstract fun castDao(): CastDao
    abstract fun newEpisodesDao(): io.tv2026.android.core.data.NewEpisodesDao
    abstract fun syncDao(): io.tv2026.android.core.sync.SyncDao
    abstract fun myListDao(): io.tv2026.android.core.data.MyListDao
    abstract fun titleChoiceDao(): io.tv2026.android.core.data.TitleChoiceDao
    abstract fun liveDao(): io.tv2026.android.core.data.LiveDao
    abstract fun guideDao(): io.tv2026.android.core.epg.GuideDao
    abstract fun reminderDao(): io.tv2026.android.core.reminder.ReminderDao

    companion object {
        fun build(context: Context): AppDatabase =
            Room.databaseBuilder(context, AppDatabase::class.java, "tv2026.db").addMigrations(MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8, MIGRATION_8_9, MIGRATION_9_10, MIGRATION_10_11, MIGRATION_11_12, MIGRATION_12_13, MIGRATION_13_14, MIGRATION_14_15, MIGRATION_15_16, MIGRATION_16_17, MIGRATION_17_18, MIGRATION_18_19).build()
    }
}
