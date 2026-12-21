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

    @Test fun automaticRefresh_waitsForWifi_aRequestedOneDoesNot() = runBlocking {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = ctx.getSharedPreferences("guide_test_${System.nanoTime()}", android.content.Context.MODE_PRIVATE)
        var opened = 0
        val refresher = io.tv2026.android.core.epg.GuideRefresher(
            GuideImporter(db.guideDao()), prefs, providers = { listOf(0) }, channels = { setOf("a") to false },
            source = { opened++; xml("p0") }, allowed = { false },
        )
        refresher.refresh(force = false)
        refresher.refresh(force = true)
        assertEquals("mobile data, Wi-Fi only: no download", 0, opened)
        refresher.refresh(force = true, requested = true)
        assertEquals(1, opened)
    }

    @Test fun removingAProvider_dropsItsStagedGuideToo() = runBlocking {
        db.guideDao().stage(listOf(io.tv2026.android.core.epg.EpgProgrammeEntity(provider = 2, channel = "a", start = 0, stop = 1, title = "x", description = null)))
        db.catalogDao().deleteProvider(2)
        val left = db.openHelper.readableDatabase.query("SELECT COUNT(*) FROM epg_staging").use { it.moveToFirst(); it.getInt(0) }
        assertEquals(0, left)
    }

    @Test fun aProgrammeListedTwice_keptOnce() = runBlocking {
        // Guides merged from several sources repeat programmes; screens key rows by channel + start.
        val p = """<programme start="20261221200000 +0000" stop="20261221210000 +0000" channel="a"><title>%s</title></programme>"""
        val xml = "<tv>${p.format("Journal")}${p.format("Journal (bis)")}</tv>".byteInputStream()
        GuideImporter(db.guideDao(), batch = 1).import(0, xml, setOf("a"), 0, Long.MAX_VALUE)
        assertEquals(1, db.guideDao().count(0))
        assertEquals("the first one", "Journal", db.guideDao().channel(0, "a").single().title)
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

@RunWith(AndroidJUnit4::class)
class GuideSearchTest {
    private val db = Room.inMemoryDatabaseBuilder(InstrumentationRegistry.getInstrumentation().targetContext, AppDatabase::class.java).build()
    @After fun close() = db.close()

    private fun p(title: String, s: Long, provider: Int = 0) =
        io.tv2026.android.core.epg.EpgProgrammeEntity(provider = provider, channel = "a", start = s, stop = s + 10, title = title, description = null)

    @Test fun titlesFound_accentsIgnored_followsEachImport() = runBlocking {
        val dao = db.guideDao()
        dao.stage(listOf(p("Journal de 20h", 100), p("Été indien", 200), p("Le match Bruges-Anderlecht", 300)))
        dao.publish(0)
        dao.stage(listOf(p("Journal de la nuit", 100, provider = 1))); dao.publish(1)
        fun q(text: String) = io.tv2026.android.core.epg.ProgrammeSearch.ftsQuery(text)!!
        assertEquals(listOf("Journal de 20h"), dao.searchEnded(0, q("jour"), from = 0, now = 10_000).map { it.title })
        assertEquals(listOf("Été indien"), dao.searchEnded(0, q("ete"), from = 0, now = 10_000).map { it.title })
        assertEquals(listOf("Le match Bruges-Anderlecht"), dao.searchEnded(0, q("match bruges anderlecht"), from = 0, now = 10_000).map { it.title })
        assertEquals("still to come", listOf("Journal de 20h"), dao.searchComing(0, q("jour"), now = 50).map { it.title })
        // A new import replaces the index too.
        dao.stage(listOf(p("Journal du soir", 400))); dao.publish(0)
        assertEquals(listOf("Journal du soir"), dao.searchEnded(0, q("jour"), from = 0, now = 10_000).map { it.title })
        assertEquals(emptyList<String>(), dao.searchEnded(0, q("indien"), from = 0, now = 10_000).map { it.title })
    }

    @Test fun manyOldMatches_stillFindWhatIsOnAndComing() = runBlocking {
        val dao = db.guideDao()
        val now = 1_000_000L
        val old = (0 until 400).map { p("Journal $it", now - 100_000 + it * 10) }
        dao.stage(old + p("Journal du soir", now + 500) + p("Journal en cours", now - 5).copy(stop = now + 5)); dao.publish(0)
        val ch = io.tv2026.android.core.db.LiveStreamEntity(1, "A", "a", null, 1, "a", "1", hasArchive = false, position = 0)
        val reader = io.tv2026.android.core.epg.GuideReader(dao, channels = { _, _ -> mapOf("a" to ch) })
        assertEquals(listOf("Journal en cours", "Journal du soir"), reader.search(0, "journal", now).map { it.second.title })
    }

    @Test fun startingBetween_onTheseChannels() = runBlocking {
        val dao = db.guideDao()
        dao.stage(listOf(p("a1", 100), p("a2", 200), p("a3", 300), p("b", 150).copy(channel = "b"), p("c", 150).copy(channel = "c")))
        dao.publish(0)
        assertEquals(listOf("a2", "b"), dao.starting(0, listOf("a", "b"), from = 150, to = 300).map { it.title }.sorted())
    }
}
