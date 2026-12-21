package io.tv2026.android.core.epg

import io.tv2026.android.core.model.EpgEntry
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.player.ProgressStore
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.ZoneId

class ReplayTest {
    private val brussels = ZoneId.of("Europe/Brussels")
    private val h = 3_600L
    private val day = 24 * h
    private val t = 1_797_883_200L // 2026-12-21 20:00 UTC

    @Test fun startText_inTheProvidersZone_acrossClockChanges() {
        assertEquals("2026-12-21 21:00:00", Replay.startText(t, brussels))
        assertEquals("2026-12-21 15:00:00", Replay.startText(t, ZoneId.of("America/New_York")))
        // 29 March 2026: 02:00 CET jumps to 03:00 CEST at 01:00 UTC.
        assertEquals("2026-03-29 01:30:00", Replay.startText(1_774_744_200L, brussels))
        assertEquals("2026-03-29 03:30:00", Replay.startText(1_774_747_800L, brussels))
        // 25 October 2026: 03:00 CEST goes back to 02:00 CET at 01:00 UTC.
        assertEquals("2026-10-25 02:30:00", Replay.startText(1_792_888_200L, brussels))
        assertEquals("2026-10-25 02:30:00", Replay.startText(1_792_891_800L, brussels))
    }

    @Test fun offer_byArchiveAndTime() {
        assertEquals(Replay.Offer.NONE, Replay.offer(hasArchive = false, start = t - 2 * h, stop = t - h, now = t))
        assertEquals(Replay.Offer.REPLAY, Replay.offer(hasArchive = true, start = t - 2 * h, stop = t - h, now = t))
        assertEquals(Replay.Offer.REPLAY, Replay.offer(hasArchive = true, start = t - 7 * day + 60, stop = t - 7 * day + h, now = t))
        assertEquals("older than the archive", Replay.Offer.NONE, Replay.offer(hasArchive = true, start = t - 7 * day - 60, stop = t - 7 * day + h, now = t))
        assertEquals(Replay.Offer.RESTART, Replay.offer(hasArchive = true, start = t - 600, stop = t + h, now = t))
        assertEquals(Replay.Offer.NONE, Replay.offer(hasArchive = true, start = t + 60, stop = t + h, now = t))
    }

    private fun entry(start: Long, text: String) = EpgEntry("x", null, start, start + h, false, null, true, text)

    @Test fun resolver_prefersTheProvidersOwnStartText() = runBlocking {
        var zoneAsks = 0
        val r = ReplayResolver(
            table = { listOf(entry(t - h, "2026-12-21 19:00:00"), entry(t, "2026-12-21 22:00:00")) },
            timezone = { zoneAsks++; "Europe/Brussels" },
            device = brussels,
        )
        assertEquals("taken as is, even if the zone says otherwise", "2026-12-21 22:00:00", r.startText(streamId = 5, provider = 0, start = t))
        assertEquals(0, zoneAsks)
    }

    @Test fun resolver_fallsBackToTheProviderZone_thenTheDevice() = runBlocking {
        var zoneAsks = 0
        val r = ReplayResolver(
            table = { throw java.io.IOException("down") },
            timezone = { p -> zoneAsks++; if (p == 0) "America/New_York" else "Not/AZone" },
            device = brussels,
        )
        assertEquals("2026-12-21 15:00:00", r.startText(5, 0, t))
        assertEquals("2026-12-21 15:00:00", r.startText(6, 0, t))
        assertEquals("zone asked once per provider", 1, zoneAsks)
        assertEquals("unknown zone: the device's", "2026-12-21 21:00:00", r.startText(7, 1, t))
    }

    @Test fun replayResume_keptPerProgramme_othersPassedOn() = runBlocking {
        val saved = HashMap<String, Long>()
        val delegate = object : ProgressStore {
            var got = 0
            override suspend fun get(req: PlayRequest): Long? { got++; return null }
            override suspend fun save(req: PlayRequest, positionMs: Long, durationMs: Long) {}
            override suspend fun clear(req: PlayRequest) {}
        }
        val store = ReplayAwareProgress(delegate, get = { saved[it] }, put = { k, v -> saved[k] = v }, remove = { saved.remove(it) })
        fun replay(start: Long) = PlayRequest(PlayKind.REPLAY, 5, "ts", "J", replayStart = start, startText = "x", durationMin = 30)
        store.save(replay(t), 60_000, 1_800_000)
        assertEquals(60_000L, store.get(replay(t)))
        assertNull("another programme of the channel", store.get(replay(t + h)))
        store.clear(replay(t))
        assertNull(store.get(replay(t)))
        store.get(PlayRequest(PlayKind.MOVIE, 5, "mp4", "Film"))
        assertEquals(1, delegate.got)
    }

    @Test fun resolver_retriesTheZoneAfterAFailure() = runBlocking {
        // Offline once must not pin the device's zone on that provider for good.
        var up = false
        val r = ReplayResolver(table = { emptyList() }, timezone = { if (up) "America/New_York" else throw java.io.IOException("down") }, device = brussels)
        assertEquals("2026-12-21 21:00:00", r.startText(5, 0, t))
        up = true
        assertEquals("2026-12-21 15:00:00", r.startText(5, 0, t))
    }

    @Test fun replayResume_oldProgrammesForgotten() = runBlocking {
        val saved = HashMap<String, Long>()
        val delegate = object : ProgressStore {
            override suspend fun get(req: PlayRequest): Long? = null
            override suspend fun save(req: PlayRequest, positionMs: Long, durationMs: Long) {}
            override suspend fun clear(req: PlayRequest) {}
        }
        val store = ReplayAwareProgress(
            delegate, get = { saved[it] }, put = { k, v -> saved[k] = v }, remove = { saved.remove(it) },
            keys = { saved.keys.toSet() }, now = { t },
        )
        saved["5@${t - 9 * day}"] = 1; saved["5@${t - 2 * day}"] = 2
        store.save(PlayRequest(PlayKind.REPLAY, 5, "ts", "J", replayStart = t - h, startText = "x", durationMin = 30), 3, 10)
        assertEquals(setOf("5@${t - 2 * day}", "5@${t - h}"), saved.keys)
    }
}
