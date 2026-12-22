package io.tv2026.android.core.db

import androidx.room.Room
import androidx.room.testing.MigrationTestHelper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The database of the first public version (v7, PR #100) brought up to the current one, data
 * kept: every migration runs and the result matches the exported schema exactly.
 */
@RunWith(AndroidJUnit4::class)
class MigrationTest {
    private val name = "migration-test"

    @get:Rule
    val helper = MigrationTestHelper(InstrumentationRegistry.getInstrumentation(), AppDatabase::class.java)

    @Test
    fun v7_toLatest_keepsData() {
        helper.createDatabase(name, 7).use { db ->
            db.execSQL(
                "INSERT INTO vod_streams (stream_id, name, search_name, container_extension, category_id, group_key) " +
                    "VALUES (1, 'FR - Dune (2021)', 'dune', 'mkv', '5', 'dune|2021')",
            )
            db.execSQL(
                "INSERT INTO series (series_id, name, search_name, category_id, group_key) " +
                    "VALUES (2, 'FR - Dark', 'dark', '6', 'dark|')",
            )
            db.execSQL(
                "INSERT INTO progress (kind, media_id, position_ms, duration_ms, title, updated_at, ext) " +
                    "VALUES ('MOVIE', 1, 60000, 600000, 'Dune', 5, 'mkv')",
            )
            db.execSQL("INSERT INTO watched (kind, media_id, parent_id, watched_at) VALUES ('EPISODE', 21, 2, 6)")
        }

        val db = helper.runMigrationsAndValidate(
            name, LATEST, true,
            MIGRATION_7_8, MIGRATION_8_9, MIGRATION_9_10, MIGRATION_10_11, MIGRATION_11_12, MIGRATION_12_13, MIGRATION_13_14, MIGRATION_14_15, MIGRATION_15_16, MIGRATION_16_17, MIGRATION_17_18, MIGRATION_18_19,
        )
        db.query("SELECT position_ms, finished FROM progress WHERE media_id = 1").use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(60000L, c.getLong(0))
            assertEquals(0, c.getInt(1))
        }
        db.query("SELECT COUNT(*) FROM watched").use { c -> c.moveToFirst(); assertEquals(1, c.getInt(0)) }
        db.query("SELECT COUNT(*) FROM vod_streams").use { c -> c.moveToFirst(); assertEquals(1, c.getInt(0)) }
        // Tables added on the way are there and empty.
        for (t in listOf("my_list", "sync_records", "new_episodes", "genre_lookups", "live_favorites", "live_recent", "epg_programmes", "epg_staging", "reminders", "epg_fts", "title_choices")) {
            db.query("SELECT COUNT(*) FROM $t").use { c -> c.moveToFirst(); assertEquals(t, 0, c.getInt(0)) }
        }
        db.close()

        // And Room itself opens it (its own check of every table and index).
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        Room.databaseBuilder(context, AppDatabase::class.java, name)
            .addMigrations(MIGRATION_7_8, MIGRATION_8_9, MIGRATION_9_10, MIGRATION_10_11, MIGRATION_11_12, MIGRATION_12_13, MIGRATION_13_14, MIGRATION_14_15, MIGRATION_15_16, MIGRATION_16_17, MIGRATION_17_18, MIGRATION_18_19)
            .build().apply { openHelper.writableDatabase; close() }
    }

    private companion object { const val LATEST = 19 }

    @Test
    fun v17_to18_indexesTheGuideAlreadyThere_andFollowsChanges() {
        helper.createDatabase(name, 17).use { db ->
            db.execSQL("INSERT INTO epg_programmes (provider, channel, start, stop, title, description) VALUES (0, 'a', 0, 10, 'Journal télévisé', NULL)")
        }
        helper.runMigrationsAndValidate(name, 18, true, MIGRATION_17_18).use { db ->
            fun found(q: String) = db.query("SELECT COUNT(*) FROM epg_fts WHERE epg_fts MATCH '$q'").use { it.moveToFirst(); it.getInt(0) }
            assertEquals("rows from before the upgrade", 1, found("televise*"))
            db.execSQL("INSERT INTO epg_programmes (provider, channel, start, stop, title, description) VALUES (0, 'a', 10, 20, 'Météo', NULL)")
            assertEquals(1, found("meteo*"))
            db.execSQL("DELETE FROM epg_programmes")
            assertEquals(0, found("televise*") + found("meteo*"))
        }
    }

    @Test
    fun v18_to19_keepsWhatWasThere_andRemembersChoices() {
        helper.createDatabase(name, 18).use { db ->
            db.execSQL("INSERT INTO my_list (kind, id, title, image, group_key, added_at) VALUES ('SERIES', 2, 'Dark', NULL, 'dark|', 5)")
        }
        val db = helper.runMigrationsAndValidate(name, 19, true, MIGRATION_18_19)
        db.query("SELECT COUNT(*) FROM my_list").use { c -> c.moveToFirst(); assertEquals(1, c.getInt(0)) }
        db.execSQL("INSERT INTO title_choices (kind, copy_id, subtitle, audio, updated_at) VALUES ('SERIES', 2, 'fr', NULL, 7)")
        db.query("SELECT subtitle FROM title_choices WHERE copy_id = 2").use { c -> assertTrue(c.moveToFirst()); assertEquals("fr", c.getString(0)) }
        db.close()
    }
}
