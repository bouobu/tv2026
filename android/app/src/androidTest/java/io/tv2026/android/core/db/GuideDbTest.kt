package io.tv2026.android.core.db

import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.tv2026.android.core.epg.GuideImporter
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** The guide import on a real database: staging, then one swap; other providers untouched. */
@RunWith(AndroidJUnit4::class)
class GuideDbTest {
    private val db = Room.inMemoryDatabaseBuilder(InstrumentationRegistry.getInstrumentation().targetContext, AppDatabase::class.java).build()
    @After fun close() = db.close()

    private fun xml(vararg titles: String) = ("<tv>" + titles.mapIndexed { i, t ->
        """<programme start="2026122${i + 1}000000 +0000" stop="2026122${i + 1}010000 +0000" channel="a"><title>$t</title></programme>"""
    }.joinToString("") + "</tv>").byteInputStream()

    @Test fun replacesOnlyThatProvidersGuide() = runBlocking {
        val importer = GuideImporter(db.guideDao(), batch = 2)
        importer.import(0, xml("p0"), setOf("a"), 0, Long.MAX_VALUE)
        importer.import(1, xml("old1", "old2", "old3"), setOf("a"), 0, Long.MAX_VALUE)
        importer.import(1, xml("new"), setOf("a"), 0, Long.MAX_VALUE)
        assertEquals(1, db.guideDao().count(0))
        assertEquals(1, db.guideDao().count(1))
        val left = db.openHelper.readableDatabase.query("SELECT COUNT(*) FROM epg_staging").use { it.moveToFirst(); it.getInt(0) }
        assertEquals(0, left)
    }
}
