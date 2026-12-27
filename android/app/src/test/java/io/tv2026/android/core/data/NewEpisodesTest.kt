package io.tv2026.android.core.data

import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressDao
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.SeriesEntity
import io.tv2026.android.core.db.WatchedEntity
import io.tv2026.android.core.model.Episode
import io.tv2026.android.core.model.Season
import io.tv2026.android.core.model.SeriesInfo
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NewEpisodesTest {
    private val progress = MutableStateFlow<Map<Pair<MediaKind, Long>, ProgressEntity>>(emptyMap())
    private val watched = MutableStateFlow<List<WatchedEntity>>(emptyList())
    private var lastModified = 1L
    private var episodes = 3

    private var twoCopies = false
    /** Version labels of the two copies, and episodes the other copy has (null = same). */
    private var labels = "" to ""
    private var otherEpisodes: Int? = null
    /** Other series followed, each its own title: series 2001, 2002… (group "x1", "x2"…). */
    private var extras = 0
    /** Copies each of them has (the others: 3001, 3002…). */
    private var extraCopies = 1
    /** Episodes they have (3 unless said). */
    private val extraEpisodes = mutableMapOf<Long, Int>()
    /** Episode ids: 70n in the first copy, 80n in the other; series × 100 + n in the other series. */
    private fun ep(series: Long, n: Int) =
        Episode(when (series) { SERIES -> 700L; OTHER -> 800L; else -> series * 100 } + n, "Épisode $n", 1, n, "mp4", null, null, null, null)
    private fun info(series: Long): SeriesInfo {
        val count = when (series) { SERIES -> episodes; OTHER -> otherEpisodes ?: episodes; else -> extraEpisodes[series] ?: 3 }
        return SeriesInfo(series, "Série", null, null, null, null, null, null, null, emptyList(), null, listOf(Season(1, null, (1..count).map { ep(series, it) })))
    }
    /** Titles whose check breaks (the database, not the provider). */
    private val broken = mutableSetOf<String>()

    private val progressDao = object : ProgressDao() {
        override suspend fun get(kind: MediaKind, id: Long) = progress.value[kind to id]
        override fun observe(kind: MediaKind, id: Long): Flow<ProgressEntity?> = progress.map { it[kind to id] }
        override fun observeAll(kind: MediaKind): Flow<List<ProgressEntity>> = progress.map { m -> m.values.filter { it.kind == kind } }
        override fun observeRecent(limit: Int): Flow<List<ProgressEntity>> = progress.map { it.values.toList() }
        override suspend fun upsert(row: ProgressEntity) { progress.value = progress.value + ((row.kind to row.mediaId) to row) }
        override suspend fun delete(kind: MediaKind, id: Long) { progress.value = progress.value - (kind to id) }
        override suspend fun upsertWatched(row: WatchedEntity) { watched.value = watched.value + row }
        override fun observeWatchedEpisodes(seriesId: Long): Flow<List<WatchedEntity>> = watched
        override suspend fun deleteSeriesEpisodes(seriesId: Long) { progress.value = progress.value.filterValues { it.parentId != seriesId } }
        override suspend fun deleteOlderEpisodes(seriesId: Long, before: Long) = Unit
    }

    private val rows = MutableStateFlow<Map<String, NewEpisodesEntity>>(emptyMap())
    private val dao = object : NewEpisodesDao() {
        override suspend fun get(group: String) = rows.value[group]
        override suspend fun upsert(row: NewEpisodesEntity) { rows.value = rows.value + (row.groupKey to row) }
        override fun withNew(): Flow<List<NewEpisodesEntity>> = rows.map { m -> m.values.filter { it.entries.isNotEmpty() } }
        override suspend fun followedGroups() = listOf(GROUP) + (1..extras).map { "x$it" }
        override suspend fun copies(group: String): List<SeriesEntity> {
            if (group in broken) throw IllegalStateException()
            if (group == GROUP) return listOfNotNull(
                SeriesEntity(SERIES, "Série", "serie", null, null, "5", null, lastModified, null, null, groupKey = GROUP, versionLabel = labels.first),
                SeriesEntity(OTHER, "Série", "serie", null, null, "p1:5", null, lastModified, null, null, groupKey = GROUP, versionLabel = labels.second).takeIf { twoCopies },
            )
            val n = group.drop(1).toLong()
            return (0 until extraCopies).map { SeriesEntity(2000L + n + 1000 * it, "Autre", "autre", null, null, "5", null, 1, null, null, groupKey = group, versionLabel = "") }
        }
        override suspend fun watchedIn(series: List<Long>) = watched.value.map { it.mediaId }
        override suspend fun watchedSeriesIn(series: List<Long>) = watched.value.mapNotNull { it.parentId }.distinct()
        override fun watchedEpisodes(): Flow<List<Long>> = watched.map { l -> l.map { it.mediaId } }
        override suspend fun progressIn(series: List<Long>) = progress.value.values.filter { it.parentId in series }
    }

    /** Copies that don't answer (network). */
    private val failing = mutableSetOf<Long>()
    /** The copy played last and when (the title's memory), if any. */
    private var lastPlayed: Pair<Long, Long>? = null
    private var clock = 1_000L
    /** Series asked for their episodes, in order. */
    private val asked = mutableListOf<Long>()
    /** Copies answering without any episode. */
    private val empty = mutableSetOf<Long>()
    /** Requests allowed per update for series without a sign of change (set before the first check). */
    private var cap = NewEpisodes.MAX_UNSIGNALLED_REQUESTS
    private val newEpisodes by lazy {
        NewEpisodes(
            dao, progressDao,
            { asked += it; if (it in failing) throw java.io.IOException() else if (it in empty) info(it).copy(seasons = emptyList()) else info(it) },
            now = { clock }, lastPlayed = { lastPlayed }, maxUnsignalledRequests = cap, pause = {},
        )
    }

    @Test fun firstCheckOnlyRecords_thenFlagsWhatComesAfter() = runBlocking {
        // All 3 episodes watched, the card shows the last one, finished.
        (1..3).forEach { watched.value = watched.value + WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())

        // Nothing changed at the provider: not even asked.
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())

        // Two episodes added.
        episodes = 5; lastModified = 2
        newEpisodes.check()
        assertEquals(listOf(704L, 705L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
        // The card moved on to the first new one, ready to play.
        val card = progress.value.values.single()
        assertEquals(704L, card.mediaId)
        assertTrue(!card.finished && card.positionMs == 0L)

        // Watching one removes it from the count.
        watched.value = watched.value + WatchedEntity(MediaKind.EPISODE, 704, SERIES, 2)
        assertEquals(listOf(705L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
    }

    @Test fun seriesRemovedFromEnCours_comesBackWithItsNewEpisode() = runBlocking {
        // All 3 watched, then "Retirer": no card left, the "Vu" marks stay.
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        newEpisodes.check()
        progressDao.deleteSeriesEpisodes(SERIES)
        newEpisodes.check()
        assertTrue(progress.value.isEmpty())

        episodes = 4; lastModified = 2
        newEpisodes.check()
        val card = progress.value.values.single()
        assertEquals(704L, card.mediaId)
        assertTrue(!card.finished && card.positionMs == 0L)
    }


    @Test fun providerNotSayingTheSeriesChanged_newEpisodeFoundAtTheCatalogueUpdate() = runBlocking {
        // Some panels add an episode without moving the series' "last modified".
        // Seen in full and removed from "en cours": it comes back all the same.
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        newEpisodes.check()
        episodes = 4
        // Not a catalogue update (the app starting): nothing asked.
        asked.clear()
        newEpisodes.check()
        assertTrue(asked.isEmpty() && progress.value.isEmpty())
        // The catalogue was updated: asked, and the new episode is found.
        newEpisodes.check(afterUpdate = true)
        assertEquals(704L, progress.value.values.single().mediaId)
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
    }

    @Test fun askedWithoutASign_isBounded_andNothingNewChangesNothing() = runBlocking {
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        newEpisodes.check()
        clock += 500
        // Over the number allowed for this update: left for the next one.
        asked.clear()
        assertTrue(newEpisodes.checkGroup(GROUP) { false })
        assertTrue(asked.isEmpty())
        // Allowed: asked, nothing new, so no card and no flag; the look is recorded.
        assertTrue(newEpisodes.checkGroup(GROUP) { true })
        assertEquals(listOf(SERIES), asked)
        assertTrue(progress.value.isEmpty() && newEpisodes.unseen.first().isEmpty())
        assertEquals(clock, rows.value[GROUP]!!.checkedAt)
    }

    @Test fun askedWithoutASign_noAnswer_attemptRecorded_andTheNewEpisodeIsFoundLater() = runBlocking {
        // A series whose details the provider doesn't give goes to the back of the line.
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        newEpisodes.check()
        episodes = 4
        clock += 500
        failing += SERIES
        assertEquals(false, newEpisodes.check(afterUpdate = true))
        assertEquals(clock, rows.value[GROUP]!!.checkedAt)
        // What was known is untouched: once it answers, the episode is new.
        failing.clear()
        newEpisodes.check(afterUpdate = true)
        assertEquals(704L, progress.value.values.single().mediaId)
    }

    @Test fun askedWithoutASign_theOnesAskedLongestAgoFirst_upToTheBound() = runBlocking {
        extras = 4; cap = 2
        // First looks, at different times.
        for (g in listOf("x3", GROUP, "x1", "x4", "x2")) { clock++; newEpisodes.checkGroup(g) }
        asked.clear(); clock += 10
        newEpisodes.check(afterUpdate = true)
        assertEquals(listOf(2003L, SERIES), asked)
        // The next update goes on with the following ones, then comes round again.
        asked.clear(); clock += 10
        newEpisodes.check(afterUpdate = true)
        assertEquals(listOf(2001L, 2004L), asked)
        asked.clear(); clock += 10
        newEpisodes.check(afterUpdate = true)
        assertEquals(listOf(2002L, SERIES), asked)
    }

    @Test fun askedWithoutASign_theBoundCountsRequests_oneACopy() = runBlocking {
        extras = 3; extraCopies = 2; cap = 3
        newEpisodes.check()
        asked.clear()
        newEpisodes.check(afterUpdate = true)
        // 1 request, then 2: the bound is reached, the other titles wait.
        assertEquals(listOf(SERIES, 2001L, 3001L), asked)
    }

    @Test fun askedWithoutASign_oneNotAnsweringDoesNotStopTheOthers_threeInARowDo() = runBlocking {
        extras = 4
        newEpisodes.check()
        failing += SERIES
        asked.clear(); clock += 10
        newEpisodes.check(afterUpdate = true)
        assertEquals(listOf(SERIES, 2001L, 2002L, 2003L, 2004L), asked)
        // Offline, or the provider down: no use waiting for each of them.
        failing += listOf(2001L, 2002L)
        asked.clear(); clock += 10
        newEpisodes.check(afterUpdate = true)
        assertEquals(listOf(SERIES, 2001L, 2002L), asked)
    }

    @Test fun answerWithoutAnyEpisode_isNoAnswer_theNewEpisodeStaysFlagged() = runBlocking {
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        newEpisodes.check()
        episodes = 4; lastModified = 2
        newEpisodes.check()
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
        // A passing error at the provider: the series comes without its episodes.
        empty += SERIES
        assertEquals(false, newEpisodes.check(afterUpdate = true))
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
        empty.clear()
        newEpisodes.check(afterUpdate = true)
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
    }

    @Test fun copyWithoutEpisodesBesideOneThatHasThem_isAnAnswer_theTitleIsFollowed() = runBlocking {
        // A title with an empty copy for good (a 4K entry never filled), followed from now.
        twoCopies = true; empty += OTHER
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        assertEquals(true, newEpisodes.check())
        assertEquals(10003, rows.value[GROUP]!!.latest)
        // Its new episode brings it back, and the change is recorded (not asked at every check).
        episodes = 4; lastModified = 2
        assertEquals(true, newEpisodes.check())
        assertEquals(704L, progress.value.values.single().mediaId)
        assertEquals(2L, rows.value[GROUP]!!.signature)
    }

    @Test fun checkThatBreaks_goesToTheBackOfTheLine_theOthersAreAsked() = runBlocking {
        extras = 2
        newEpisodes.check()
        broken += GROUP
        asked.clear(); clock += 10
        assertEquals(false, newEpisodes.check(afterUpdate = true))
        assertEquals(listOf(2001L, 2002L), asked)
        assertEquals(clock, rows.value[GROUP]!!.checkedAt)
    }

    @Test fun episodeInProgress_cardKept() = runBlocking {
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 702, 100, 1000, "Série", 5, "mp4", "S1 É2", SERIES, null))
        newEpisodes.check()
        episodes = 4; lastModified = 2
        newEpisodes.check()
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
        assertEquals(702L, progress.value.values.single().mediaId)
    }

    @Test fun watchedInTheOtherCopy_noLongerNew() = runBlocking {
        twoCopies = true
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 702, 100, 1000, "Série", 5, "mp4", "S1 É2", SERIES, null))
        newEpisodes.check()
        episodes = 4; lastModified = 2
        newEpisodes.check()
        val e = newEpisodes.unseen.first()[GROUP]!!.single()
        assertEquals(listOf(704L, 804L), e.ids) // the copy being watched first
        watched.value = watched.value + WatchedEntity(MediaKind.EPISODE, 804, OTHER, 2)
        assertTrue(newEpisodes.unseen.first().isEmpty())
    }

    @Test fun onlyTheLanguageBeingWatched() = runBlocking {
        twoCopies = true; labels = "FR · HD" to "EN · 4K"
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        newEpisodes.check()
        // Out in English only: not new for someone watching in French.
        otherEpisodes = 5; lastModified = 2
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())
        // Then out in French too: new, in the French copy only.
        episodes = 4; lastModified = 3
        newEpisodes.check()
        assertEquals(listOf(listOf(704L)), newEpisodes.unseen.first()[GROUP]!!.map { it.ids })
    }

    @Test fun aCardTheAppMadeInAnotherLanguage_doesNotMakeItWatched() = runBlocking {
        // A card ("Séries en cours", not started: 0 / 0) put on the English copy by an older
        // version: watching in French still, English episodes aren't new.
        twoCopies = true; labels = "FR · HD" to "EN · 4K"
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 804, 0, 0, "Série", 6, "mp4", "S1 É4", OTHER, null))
        newEpisodes.check()
        otherEpisodes = 6; lastModified = 2
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())
    }

    @Test fun theLanguageWatchedLast_counts() = runBlocking {
        // Once in English, since then in French: French it is.
        twoCopies = true; labels = "FR · HD" to "EN · 4K"
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 801, 10, 10, "Série", 2, "mp4", "S1 É1", OTHER, null, finished = true))
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        newEpisodes.check()
        otherEpisodes = 5; lastModified = 2
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())
    }

    @Test fun afterUpgrade_otherLanguageEntriesDropped() = runBlocking {
        twoCopies = true; labels = "FR" to "EN"; otherEpisodes = 5
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        // Stored before the filter: English episodes flagged, latest taken from them.
        dao.upsert(NewEpisodesEntity(GROUP, NewEpisodes.RESET, 10005, "804:10004,805:10005", 0))
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())
        // The French copy's next episode still counts as new.
        episodes = 4; lastModified = 2
        newEpisodes.check()
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
    }

    @Test fun recheck_dropsEntriesTheOldRuleKept_evenWithNothingNewAtTheProvider() = runBlocking {
        twoCopies = true; labels = "FR" to "EN"; otherEpisodes = 5
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        // Stored under the previous rule, provider unchanged since (same signature).
        dao.upsert(NewEpisodesEntity(GROUP, 1, 10005, "804:10004,805:10005", 0))
        newEpisodes.check(recheck = true)
        assertTrue(newEpisodes.unseen.first().isEmpty())
        episodes = 4; lastModified = 2
        newEpisodes.check()
        assertEquals(listOf(704L), newEpisodes.unseen.first()[GROUP]!!.map { it.id })
    }

    @Test fun recheck_movesACardTheOldRulePutInAnotherLanguage() = runBlocking {
        // Watching in French (1–3 watched); the old rule put the card on the Arabic copy's
        // episode 5. French has episode 4: the card goes there, ready to play.
        twoCopies = true; labels = "FR" to "AR"; otherEpisodes = 5; episodes = 4
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 805, 0, 0, "Série", 6, "mp4", "S1 É5", OTHER, null))
        dao.upsert(NewEpisodesEntity(GROUP, 1, 10005, "805:10005", 0))
        newEpisodes.check(recheck = true)
        val card = progress.value.values.single()
        assertEquals(704L, card.mediaId)
        assertEquals(SERIES, card.parentId)
    }

    @Test fun recheck_cardInAnotherLanguage_backToTheLastWatchedWhenNothingNew() = runBlocking {
        twoCopies = true; labels = "FR" to "AR"; otherEpisodes = 5
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) }
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 805, 0, 0, "Série", 6, "mp4", "S1 É5", OTHER, null))
        dao.upsert(NewEpisodesEntity(GROUP, 1, 10005, "805:10005", 0))
        newEpisodes.check(recheck = true)
        val card = progress.value.values.single()
        assertEquals(703L, card.mediaId)
        assertTrue("seen to the end, as before", card.finished)
    }

    @Test fun justFinished_languageOfTheCopyPlayedLast_notEveryLanguageEverWatched() = runBlocking {
        // Episodes watched in both copies over time. The last one just ended: the card is the
        // next episode, not started (0 / 0), so no progress tells the language any more.
        twoCopies = true; labels = "FR · HD" to "EN · 4K"
        watched.value = (1..3).map { WatchedEntity(MediaKind.EPISODE, 700L + it, SERIES, 1) } + WatchedEntity(MediaKind.EPISODE, 801, OTHER, 1)
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 0, 0, "Série", 5, "mp4", "S1 É3", SERIES, null))
        lastPlayed = SERIES to 900L
        newEpisodes.check()
        otherEpisodes = 5; lastModified = 2
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())
    }

    @Test fun copyPlayedSinceTheLastProgress_isTheLanguage() = runBlocking {
        // An English episode left half-way long ago; French played since (all finished).
        twoCopies = true; labels = "FR · HD" to "EN · 4K"
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 801, 100, 1000, "Série", 2, "mp4", "S1 É1", OTHER, null))
        lastPlayed = SERIES to 900L
        newEpisodes.check()
        otherEpisodes = 5; lastModified = 2
        newEpisodes.check()
        assertTrue(newEpisodes.unseen.first().isEmpty())
    }

    @Test fun check_saysWhetherEveryCopyAnswered() = runBlocking {
        // Offline at the first start after an upgrade: the one-off recheck must stay due.
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 703, 10, 10, "Série", 5, "mp4", "S1 É3", SERIES, null, finished = true))
        failing += SERIES
        assertEquals(false, newEpisodes.check(recheck = true))
        failing.clear()
        assertEquals(true, newEpisodes.check(recheck = true))
    }

    @Test fun copyNotAnswering_keepsItsEpisodes_andChecksAgain() = runBlocking {
        twoCopies = true
        progressDao.upsert(ProgressEntity(MediaKind.EPISODE, 702, 100, 1000, "Série", 5, "mp4", "S1 É2", SERIES, null))
        newEpisodes.check()
        episodes = 4; lastModified = 2
        newEpisodes.check()
        assertEquals(listOf(704L, 804L), newEpisodes.unseen.first()[GROUP]!!.single().ids)
        // The other copy times out on the next check: its id stays, and the check runs again.
        failing += OTHER; lastModified = 3
        newEpisodes.check()
        assertEquals(listOf(704L, 804L), newEpisodes.unseen.first()[GROUP]!!.single().ids)
        assertEquals(2L, rows.value[GROUP]!!.signature)
        failing.clear()
        newEpisodes.check()
        assertEquals(3L, rows.value[GROUP]!!.signature)
    }

    @Test fun langsOf() {
        assertEquals(setOf("FR"), Versions.langsOf("FR · 4K"))
        assertEquals(setOf("VOSTFR", "MULTI"), Versions.langsOf("VOSTFR · MULTI · HD"))
        assertTrue(Versions.langsOf("4K").isEmpty())
    }

    @Test fun encodeDecode() {
        val l = listOf(NewEpisode(listOf(1L shl 40 or 5, 5), 20003), NewEpisode(listOf(9), 10001))
        assertEquals(l, NewEpisodes.decode(NewEpisodes.encode(l)))
        assertTrue(NewEpisodes.decode("").isEmpty())
    }

    private companion object {
        const val SERIES = 999L
        val OTHER = ProviderIds.global(1, 999)
        const val GROUP = "serie|2025"
    }
}
