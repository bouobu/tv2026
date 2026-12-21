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

@RunWith(AndroidJUnit4::class)
class GuideQueriesTest {
    private val db = Room.inMemoryDatabaseBuilder(InstrumentationRegistry.getInstrumentation().targetContext, AppDatabase::class.java).build()
    @After fun close() = db.close()

    private fun p(ch: String, s: Long, e: Long, provider: Int = 0) =
        io.tv2026.android.core.epg.EpgProgrammeEntity(provider = provider, channel = ch, start = s, stop = e, title = "$ch $s", description = null)

    @Test fun windowNowAndChannel() = runBlocking {
        val dao = db.guideDao()
        dao.stage(listOf(p("a", 0, 10), p("a", 10, 20), p("a", 20, 30), p("b", 5, 25), p("a", 10, 20, provider = 1)))
        dao.publish(0)
        dao.stage(listOf(p("a", 10, 20, provider = 1))); dao.publish(1)
        assertEquals(listOf(10L, 20L), dao.programmes(0, "a", from = 12, to = 25).map { it.start })
        assertEquals(setOf("a 10", "b 5"), dao.onNow(0, listOf("a", "b", "c"), now = 12).map { it.title }.toSet())
        assertEquals(listOf(0L, 10L, 20L), dao.channel(0, "a").map { it.start })
    }
}
