package io.tv2026.android.core.db

import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/**
 * 5 → 6: `is_primary` marks the preferred copy of each group so the unfiltered
 * film/series lists avoid a GROUP BY over the whole table. Filled here for the
 * catalogue already on the device (same rule as [io.tv2026.android.core.data.Versions]:
 * highest rank, ties → lowest id), so the lists stay complete without a refresh.
 */
val MIGRATION_5_6 = object : Migration(5, 6) {
    override fun migrate(db: SupportSQLiteDatabase) {
        addPrimary(db, table = "vod_streams", id = "stream_id", recent = "added_at")
        addPrimary(db, table = "series", id = "series_id", recent = "last_modified")
    }

    private fun addPrimary(db: SupportSQLiteDatabase, table: String, id: String, recent: String) {
        db.execSQL("ALTER TABLE `$table` ADD COLUMN `is_primary` INTEGER NOT NULL DEFAULT 1")
        // Temporary: makes the per-row lookup below an index seek (2.4x faster on 200k rows).
        // Dropped afterwards — Room checks that the indices match the entities.
        db.execSQL("CREATE INDEX IF NOT EXISTS `tmp_${table}_rank` ON `$table` (group_key, version_rank DESC, $id)")
        db.execSQL(
            """
            UPDATE `$table` SET is_primary = (
                group_key = '' OR $id = (
                    SELECT v.$id FROM `$table` v WHERE v.group_key = `$table`.group_key
                    ORDER BY v.version_rank DESC, v.$id LIMIT 1
                )
            )
            """.trimIndent(),
        )
        db.execSQL("DROP INDEX IF EXISTS `tmp_${table}_rank`")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_${table}_is_primary_$recent` ON `$table` (`is_primary`, `$recent`)")
    }
}

/** v7: films / episodes watched to the end (the ✓ on episodes, "Épisode suivant"). */
val MIGRATION_6_7 = object : Migration(6, 7) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `watched` (`kind` TEXT NOT NULL, `media_id` INTEGER NOT NULL, " +
                "`parent_id` INTEGER, `watched_at` INTEGER NOT NULL, PRIMARY KEY(`kind`, `media_id`))",
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_watched_parent_id` ON `watched` (`parent_id`)")
    }
}

/** v8: finished films / episodes stay in "en cours" (removed by hand only). */
val MIGRATION_7_8 = object : Migration(7, 8) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE `progress` ADD COLUMN `finished` INTEGER NOT NULL DEFAULT 0")
    }
}

/** v10: what is known of the followed series, to tell their new episodes. */
val MIGRATION_9_10 = object : Migration(9, 10) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `new_episodes` (`group_key` TEXT NOT NULL, `signature` INTEGER NOT NULL, " +
                "`latest` INTEGER NOT NULL, `entries` TEXT NOT NULL, `checked_at` INTEGER NOT NULL, PRIMARY KEY(`group_key`))",
        )
    }
}

/** Devices of the household: what is synced (core/sync). */
val MIGRATION_10_11 = object : Migration(10, 11) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `sync_records` (`type` TEXT NOT NULL, `key` TEXT NOT NULL, `value` TEXT, " +
                "`updated_at` INTEGER NOT NULL, `origin` TEXT NOT NULL, `seq` INTEGER NOT NULL, " +
                "`pending` INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(`type`, `key`))",
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_sync_records_seq` ON `sync_records` (`seq`)")
    }
}

/** "Ma liste". */
val MIGRATION_11_12 = object : Migration(11, 12) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `my_list` (`kind` TEXT NOT NULL, `id` INTEGER NOT NULL, `title` TEXT NOT NULL, " +
                "`image` TEXT, `group_key` TEXT NOT NULL, `added_at` INTEGER NOT NULL, PRIMARY KEY(`kind`, `id`))",
        )
    }
}

/** New episodes are counted only in the languages being watched: every series is checked again. */
val MIGRATION_12_13 = object : Migration(12, 13) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("UPDATE new_episodes SET signature = -1")
    }
}

/** Actor pages and "Dans le même esprit" find titles by TMDB id: indexed instead of a full scan. */
val MIGRATION_13_14 = object : Migration(13, 14) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_genre_lookups_kind_tmdb_id` ON `genre_lookups` (`kind`, `tmdb_id`)")
    }
}

/** Direct: favourite channels (synced) and channels watched lately. */
val MIGRATION_14_15 = object : Migration(14, 15) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS `live_favorites` (`stream_id` INTEGER NOT NULL, `position` INTEGER NOT NULL, `added_at` INTEGER NOT NULL, PRIMARY KEY(`stream_id`))")
        db.execSQL("CREATE TABLE IF NOT EXISTS `live_recent` (`stream_id` INTEGER NOT NULL, `watched_at` INTEGER NOT NULL, PRIMARY KEY(`stream_id`))")
    }
}

/** Direct: the programme guide (XMLTV), and its staging table while one downloads. */
val MIGRATION_15_16 = object : Migration(15, 16) {
    override fun migrate(db: SupportSQLiteDatabase) {
        for (t in listOf("epg_programmes", "epg_staging")) {
            db.execSQL("CREATE TABLE IF NOT EXISTS `$t` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `provider` INTEGER NOT NULL, `channel` TEXT NOT NULL, `start` INTEGER NOT NULL, `stop` INTEGER NOT NULL, `title` TEXT NOT NULL, `description` TEXT)")
        }
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_epg_programmes_provider_channel_start` ON `epg_programmes` (`provider`, `channel`, `start`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_epg_staging_provider` ON `epg_staging` (`provider`)")
    }
}

/** v17: programme reminders (Direct → guide). */
val MIGRATION_16_17 = object : Migration(16, 17) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS `reminders` (`stream_id` INTEGER NOT NULL, `start` INTEGER NOT NULL, `stop` INTEGER NOT NULL, `channel_name` TEXT NOT NULL, `title` TEXT NOT NULL, `created_at` INTEGER NOT NULL, PRIMARY KEY(`stream_id`, `start`))")
    }
}

/** v18: title index of the guide (programme search), filled from the guide already there. */
val MIGRATION_17_18 = object : Migration(17, 18) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("CREATE VIRTUAL TABLE IF NOT EXISTS `epg_fts` USING FTS4(`title` TEXT NOT NULL, tokenize=unicode61, content=`epg_programmes`)")
        db.execSQL("CREATE TRIGGER IF NOT EXISTS room_fts_content_sync_epg_fts_BEFORE_UPDATE BEFORE UPDATE ON `epg_programmes` BEGIN DELETE FROM `epg_fts` WHERE `docid`=OLD.`rowid`; END")
        db.execSQL("CREATE TRIGGER IF NOT EXISTS room_fts_content_sync_epg_fts_BEFORE_DELETE BEFORE DELETE ON `epg_programmes` BEGIN DELETE FROM `epg_fts` WHERE `docid`=OLD.`rowid`; END")
        db.execSQL("CREATE TRIGGER IF NOT EXISTS room_fts_content_sync_epg_fts_AFTER_UPDATE AFTER UPDATE ON `epg_programmes` BEGIN INSERT INTO `epg_fts`(`docid`, `title`) VALUES (NEW.`rowid`, NEW.`title`); END")
        db.execSQL("CREATE TRIGGER IF NOT EXISTS room_fts_content_sync_epg_fts_AFTER_INSERT AFTER INSERT ON `epg_programmes` BEGIN INSERT INTO `epg_fts`(`docid`, `title`) VALUES (NEW.`rowid`, NEW.`title`); END")
        db.execSQL("INSERT INTO `epg_fts`(`epg_fts`) VALUES('rebuild')")
    }
}

/** v19: what each film / series was last watched with (version, subtitles, audio). */
val MIGRATION_18_19 = object : Migration(18, 19) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `title_choices` (`kind` TEXT NOT NULL, `copy_id` INTEGER NOT NULL, `subtitle` TEXT, " +
                "`audio` TEXT, `updated_at` INTEGER NOT NULL, `subtitle_at` INTEGER NOT NULL DEFAULT 0, " +
                "`audio_at` INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(`kind`, `copy_id`))",
        )
    }
}
