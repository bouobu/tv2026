package io.tv2026.android.core.epg

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class FakeGuideStore : GuideStore {
    val staging = mutableListOf<EpgProgrammeEntity>()
    val published = mutableMapOf<Int, List<EpgProgrammeEntity>>()
    val batches = mutableListOf<Int>()
    override suspend fun clearStaging(provider: Int) { staging.removeAll { it.provider == provider } }
    override suspend fun stage(rows: List<EpgProgrammeEntity>) { batches += rows.size; staging += rows }
    override suspend fun publish(provider: Int) {
        published[provider] = staging.filter { it.provider == provider }
        staging.removeAll { it.provider == provider }
    }
}

class GuideImporterTest {
    private fun xml(vararg p: String) = ("<tv>" + p.joinToString("") + "</tv>").byteInputStream()
    private fun prog(ch: String, start: String, stop: String, title: String = "T") =
        """<programme start="$start +0000" stop="$stop +0000" channel="$ch"><title>$title</title></programme>"""

    @Test fun keepsOnlyTheUsersChannels_insideTheWindow_inBatches() = runBlocking {
        val store = FakeGuideStore()
        // 2026-12-21 00:00 UTC = 1797811200
        val input = xml(
            prog("a", "20261220000000", "20261220010000"),        // ended before the window
            prog("a", "20261221000000", "20261221010000", "in"),   // in
            prog(" b ", "20261221010000", "20261221020000", "b"),  // channel id trimmed
            prog("zz", "20261221000000", "20261221010000"),        // not one of the user's channels
            prog("a", "20261230000000", "20261230010000"),        // starts after the window
        )
        val n = GuideImporter(store, batch = 1).import(
            provider = 2, input = input, channels = setOf("a", "b"),
            from = 1_797_811_200L, to = 1_797_811_200L + 3 * 86_400,
        )
        assertEquals(2, n.kept)
        assertEquals(listOf("in", "b"), store.published[2]!!.map { it.title })
        assertEquals(listOf("a", "b"), store.published[2]!!.map { it.channel })
        assertEquals(listOf(1, 1), store.batches)
    }

    @Test fun aFailedDownload_leavesTheOldGuide() = runBlocking {
        val store = FakeGuideStore()
        store.published[0] = listOf(EpgProgrammeEntity(provider = 0, channel = "a", start = 1, stop = 2, title = "old", description = null))
        val broken = object : java.io.InputStream() {
            var n = 0
            override fun read(): Int = if (n++ < 40) '<'.code else throw java.io.IOException("cut")
        }
        try {
            GuideImporter(store).import(0, broken, setOf("a"), 0, Long.MAX_VALUE)
        } catch (_: java.io.IOException) {}
        assertEquals(listOf("old"), store.published[0]!!.map { it.title })
        assertEquals(emptyList<EpgProgrammeEntity>(), store.staging)
    }

    @Test fun window_reachesBackOnlyWithReplay() {
        val now = 1_797_811_200L
        assertEquals(now - 2 * 3600 to now + 3 * 86_400, Guide.window(now, replay = false))
        assertEquals(now - 7 * 86_400 to now + 3 * 86_400, Guide.window(now, replay = true))
    }

    @Test fun stale_afterTwentyHours_orNever() {
        val now = 1_797_811_200L
        assertEquals(true, Guide.stale(lastAt = null, now = now))
        assertEquals(false, Guide.stale(lastAt = now - 19 * 3600, now = now))
        assertEquals(true, Guide.stale(lastAt = now - 21 * 3600, now = now))
        assertEquals("clock moved back", true, Guide.stale(lastAt = now + 3600, now = now))
    }

    @Test fun providerRemovedMeanwhile_nothingPublished_nothingLeftStaged() = runBlocking {
        // The provider was removed while its guide was downloading: writing it now would bring
        // back a guide for a provider that is gone.
        val store = FakeGuideStore()
        val input = xml(prog("a", "20261221000000", "20261221010000", "in"))
        GuideImporter(store).import(
            provider = 2, input = input, channels = setOf("a"), from = 1_797_811_200L, to = 1_797_811_200L + 86_400,
            commit = { false },
        )
        assertEquals(emptyMap<Int, List<EpgProgrammeEntity>>(), store.published)
        assertEquals(emptyList<EpgProgrammeEntity>(), store.staging)
    }
}
