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
    ],
    version = 10,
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

    companion object {
        fun build(context: Context): AppDatabase =
            Room.databaseBuilder(context, AppDatabase::class.java, "tv2026.db").addMigrations(MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8, MIGRATION_8_9, MIGRATION_9_10).build()
    }
}
