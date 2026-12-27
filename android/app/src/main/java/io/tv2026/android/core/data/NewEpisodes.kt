package io.tv2026.android.core.data

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Upsert
import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressDao
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.SeriesEntity
import io.tv2026.android.core.model.Episode
import io.tv2026.android.core.model.SeriesInfo
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * What is known of a followed series (one title: all its copies), to tell new episodes.
 * [entries]: the new episodes not watched yet when last checked, "id|id…:position" (its id
 * in each copy, the one to play first) separated by commas, in viewing order
 * (position = season × 10 000 + episode).
 */
@Entity(tableName = "new_episodes")
data class NewEpisodesEntity(
    @PrimaryKey @ColumnInfo(name = "group_key") val groupKey: String,
    /** Latest "last modified" of the copies when checked: unchanged → nothing to ask. */
    val signature: Long,
    /** Position of the latest episode known. */
    val latest: Int,
    val entries: String,
    @ColumnInfo(name = "checked_at") val checkedAt: Long,
)

@Dao
abstract class NewEpisodesDao {
    @Query("SELECT * FROM new_episodes WHERE group_key = :group")
    abstract suspend fun get(group: String): NewEpisodesEntity?

    @Upsert
    abstract suspend fun upsert(row: NewEpisodesEntity)

    @Query("SELECT * FROM new_episodes WHERE entries != ''")
    abstract fun withNew(): Flow<List<NewEpisodesEntity>>

    /** Series with an episode watched or in "en cours": the ones followed. */
    @Query(
        """SELECT DISTINCT s.group_key FROM series s WHERE s.group_key != '' AND s.series_id IN (
             SELECT parent_id FROM watched WHERE kind = 'EPISODE' AND parent_id IS NOT NULL
             UNION SELECT parent_id FROM progress WHERE kind = 'EPISODE' AND parent_id IS NOT NULL)""",
    )
    abstract suspend fun followedGroups(): List<String>

    @Query("SELECT * FROM series WHERE group_key = :group")
    abstract suspend fun copies(group: String): List<SeriesEntity>

    @Query("SELECT media_id FROM watched WHERE kind = 'EPISODE' AND parent_id IN (:series)")
    abstract suspend fun watchedIn(series: List<Long>): List<Long>

    /** The copies among [series] that have a watched episode. */
    @Query("SELECT DISTINCT parent_id FROM watched WHERE kind = 'EPISODE' AND parent_id IN (:series)")
    abstract suspend fun watchedSeriesIn(series: List<Long>): List<Long>

    @Query("SELECT media_id FROM watched WHERE kind = 'EPISODE'")
    abstract fun watchedEpisodes(): Flow<List<Long>>

    @Query("SELECT * FROM progress WHERE kind = 'EPISODE' AND parent_id IN (:series)")
    abstract suspend fun progressIn(series: List<Long>): List<ProgressEntity>
}

/**
 * A new episode: its ids (one per copy of the series that has it, the one to play first)
 * and its place in the series. Watched in any copy, it is no longer new.
 */
data class NewEpisode(val ids: List<Long>, val position: Int) {
    val id: Long get() = ids.first()
}

/**
 * New episodes of the series being followed. After each catalogue update, the followed
 * series are asked for their episodes (information requests: they don't take the provider's
 * connection): the ones whose copies changed, and a bounded number of the others, as some
 * providers add an episode without saying so. The first check only records where a series
 * stands; later ones flag what came after it and after the last episode watched.
 */
class NewEpisodes(
    private val dao: NewEpisodesDao,
    private val progressDao: ProgressDao,
    private val seriesInfo: suspend (Long) -> SeriesInfo,
    private val now: () -> Long = System::currentTimeMillis,
    /** Among a series' copies: the one played last and when (the title's memory), if any. */
    private val lastPlayed: suspend (List<Long>) -> Pair<Long, Long>? = { null },
    /** One line per series asked. */
    private val log: (String) -> Unit = {},
    private val maxUnsignalledRequests: Int = MAX_UNSIGNALLED_REQUESTS,
    private val pause: suspend () -> Unit = { delay(PAUSE_MS) },
) {
    /** Unwatched new episodes, by title (group key). Watching one removes it. */
    val unseen: Flow<Map<String, List<NewEpisode>>> = combine(dao.withNew(), dao.watchedEpisodes()) { rows, watched ->
        val seen = watched.toHashSet()
        rows.mapNotNull { r -> decode(r.entries).filter { e -> e.ids.none { it in seen } }.takeIf { it.isNotEmpty() }?.let { r.groupKey to it } }.toMap()
    }

    /**
     * True when every series could be checked in full; false when the provider didn't answer
     * for some (offline): what is one-off ([recheck]) is then due again.
     */
    suspend fun check(recheck: Boolean = false, afterUpdate: Boolean = false): Boolean = checking.withLock {
        var complete = true
        // [afterUpdate]: the catalogue was just updated. Series the provider says nothing new
        // about are then asked all the same (see [checkGroup]), the ones asked longest ago
        // first and a bounded number per update: someone who watched hundreds of series
        // doesn't send hundreds of requests at once.
        // The bound counts requests: a title asks each of its copies in the language watched.
        var requestsLeft = if (afterUpdate) maxUnsignalledRequests else 0
        var failuresInARow = 0
        val groups = dao.followedGroups().map { it to (dao.get(it)?.checkedAt ?: 0L) }.sortedBy { it.second }.map { it.first }
        for (g in groups) {
            var withoutASign = false
            val ok = runCatching {
                checkGroup(g, recheck) { requests -> (requestsLeft > 0).also { if (it) { requestsLeft -= requests; withoutASign = true } } }
            }.getOrElse {
                // Unexpected: the attempt is recorded all the same, or this series would stay
                // first in line at every update.
                runCatching { dao.get(g)?.let { row -> dao.upsert(row.copy(checkedAt = now())) } }
                log("$g: check failed (${it::class.simpleName})")
                false
            }
            if (!ok) complete = false
            if (!withoutASign) continue
            // Several such looks in a row without an answer (offline, provider down): no more
            // of them in this check, rather than every series waiting its timeout. One series
            // the provider never answers for doesn't stop the others.
            failuresInARow = if (ok) 0 else failuresInARow + 1
            if (failuresInARow >= MAX_FAILURES_IN_A_ROW) requestsLeft = 0
        }
        complete
    }

    /** One check at a time: two at once would ask the same series twice. */
    private val checking = Mutex()

    /**
     * False when a copy didn't answer (network).
     * [mayAskUnsignalled]: asked only when the provider gives no sign that the series changed,
     * with the number of requests it would take; true has its episodes asked all the same,
     * false leaves it as it is.
     */
    internal suspend fun checkGroup(group: String, recheck: Boolean = false, mayAskUnsignalled: (Int) -> Boolean = { false }): Boolean {
        val copies = dao.copies(group).takeIf { it.isNotEmpty() } ?: return true
        val signature = copies.maxOf { it.lastModified ?: 0L }
        val row = dao.get(group)
        // Unchanged for the provider. Some panels add an episode without moving the series'
        // "last modified" (or never give one), others move it before their episode list
        // follows: a series removed from "en cours" would then never come back. So it is
        // asked anyway when the catalogue is updated, if [mayAskUnsignalled] (below).
        // [recheck]: once after the rule changed, for what it stored under the old one.
        val withoutASign = row != null && row.signature == signature && !recheck
        val ids = copies.map { it.seriesId }
        val progress = dao.progressIn(ids)
        // Only the languages being watched: an episode out only in another language's copy
        // (watching in French, out in English) isn't new for this household.
        // The language is the one of the copy watched last (a card the app put there, not
        // started — 0 / 0 —, isn't watching), by its progress or by the title's memory,
        // whichever is later: once an episode has ended only the memory tells (the card is
        // then the next episode, not started). Without any, the copies with episodes watched.
        val byProgress = progress.filter { it.positionMs > 0 || it.durationMs > 0 }.maxByOrNull { it.updatedAt }
            ?.let { p -> p.parentId?.let { it to p.updatedAt } }
        val byMemory = runCatching { lastPlayed(ids) }.getOrNull()?.takeIf { it.first in ids }
        val watchedLast = listOfNotNull(byProgress, byMemory).maxByOrNull { it.second }?.first
        val followed = watchedLast?.let { setOf(it) } ?: dao.watchedSeriesIn(ids).toSet()
        val langs = copies.filter { it.seriesId in followed }.map { Versions.langsOf(it.versionLabel) }.toSet()
        val inLanguage = if (langs.isEmpty()) copies
            else copies.filter { c -> Versions.langsOf(c.versionLabel).let { l -> l in langs || langs.any { it.intersect(l).isNotEmpty() } } }
        val currentIds = inLanguage.map { it.seriesId }.toHashSet()
        if (withoutASign && !mayAskUnsignalled(inLanguage.size)) return true
        val infos = inLanguage.mapNotNull { copy ->
            // Not in a burst: these looks come on top of the catalogue's own download.
            if (withoutASign) pause()
            runCatching { seriesInfo(copy.seriesId) }.getOrNull()
        }
        // A followed series has episodes: answers without a single one between them (a panel's
        // passing error) are no answer. Taken as one, they would drop the new episodes already
        // flagged, for good. One copy without episodes beside another that has them is an
        // answer: some titles have such an empty copy for good.
        if (infos.none { it.episodesInOrder().isNotEmpty() }) {
            // The attempt is recorded: a series whose details the provider never gives would
            // otherwise stay first in line at every update and take the others' place.
            if (withoutASign) row?.let { dao.upsert(it.copy(checkedAt = now())) }
            log("$group: no answer")
            return false
        }
        // A copy didn't answer (network): what is known of it is kept as it is, and the check
        // is done again next time (the signature isn't moved on).
        val partial = infos.size < inLanguage.size
        val seen = (dao.watchedIn(ids) + progress.map { it.mediaId }).toHashSet()
        val all = infos.flatMap { info -> info.episodesInOrder().map { info to it } }
        val lastSeen = all.filter { it.second.episodeId in seen }.maxOfOrNull { position(it.second) } ?: 0
        val latest = all.maxOfOrNull { position(it.second) } ?: 0
        if (row == null) {
            // Where the series stands, from every copy: a partial view would flag old episodes later.
            if (!partial) dao.upsert(NewEpisodesEntity(group, signature, latest, "", now()))
            log("$group: first look, stands at $latest (last seen $lastSeen)${if (partial) ", a copy didn't answer" else ""}")
            return !partial
        }
        // Rows from before the language filter (signature reset by MIGRATION_12_13): their
        // "latest" may come from another language's copy, which would hide this one's next
        // episodes; it is taken again from the copies kept, without flagging anything.
        val known = if (row.signature == RESET || recheck) minOf(row.latest, latest) else row.latest
        // Each new episode once, in the copy last watched when it has it.
        val preferred = progress.maxByOrNull { it.updatedAt }?.parentId
        val freshGroups = all.filter { position(it.second) > maxOf(known, lastSeen) }
            .groupBy { position(it.second) }.toSortedMap().values
            .map { same -> same.sortedByDescending { it.first.seriesId == preferred } }
        val fresh = freshGroups.map { it.first() }
        val episodeParent = all.associate { it.second.episodeId to it.first.seriesId }
        // Still new: not watched nor begun. The card put on a new episode, not started (0 / 0),
        // isn't watching it: its flag stays (a series is now asked at each catalogue update).
        val begun = (dao.watchedIn(ids) + progress.filter { it.finished || it.positionMs > 0 || it.durationMs > 0 }.map { it.mediaId }).toHashSet()
        val kept = decode(row.entries).filter { e -> e.ids.none { it in begun } }
            // Not in a copy kept any more (another language): dropped. Unknown here because
            // its copy didn't answer: kept.
            .mapNotNull { e ->
                e.ids.filter { id -> episodeParent[id]?.let { it in currentIds } ?: partial }
                    .takeIf { it.isNotEmpty() }?.let { e.copy(ids = it) }
            }
        val entries = (kept + freshGroups.map { same -> NewEpisode(same.map { it.second.episodeId }, position(same.first().second)) })
            .distinctBy { it.position }.sortedBy { it.position }
        dao.upsert(NewEpisodesEntity(group, if (partial) row.signature else signature, maxOf(latest, known), encode(entries), now()))
        // Readable with logcat on any build: why a series did or didn't come back.
        val why = when {
            withoutASign -> "no sign of change, asked anyway"
            recheck -> "checked again"
            else -> "changed (${row.signature} -> $signature)"
        }
        val found = "$group: $why, known $known, last seen $lastSeen, provider's latest $latest, " +
            "new ${fresh.size}${if (partial) ", a copy didn't answer" else ""}"
        if (!partial && moveCardOutOfLanguage(progress, currentIds, all, lastSeen)) {
            log("$found; card moved to the language watched")
            return true
        }
        if (fresh.isEmpty()) {
            log("$found; card untouched")
            return !partial
        }
        // The series card ("Séries en cours") shows the first new episode, ready to play,
        // when it was finished or removed (one in progress stays as it is).
        val current = progress.maxByOrNull { it.updatedAt }
        if (current != null && !current.finished) {
            log("$found; card kept on the episode in progress")
            return !partial
        }
        val (info, ep) = fresh.first()
        log("$found; card put on ${ep.label()}")
        if (current != null) progressDao.delete(MediaKind.EPISODE, current.mediaId)
        progressDao.upsert(
            ProgressEntity(
                MediaKind.EPISODE, ep.episodeId, 0, 0, info.name, now(),
                ext = ep.containerExtension, subtitle = ep.label(), parentId = info.seriesId, image = info.cover,
            ),
        )
        return !partial
    }

    /**
     * The series card ("Séries en cours") the app put, not started, on a copy in another
     * language (the rule before the copy watched last): moved to this language's next
     * episode, or back to the last one watched, seen to the end. True when it moved.
     */
    private suspend fun moveCardOutOfLanguage(
        progress: List<ProgressEntity>, currentIds: Set<Long>, all: List<Pair<SeriesInfo, Episode>>, lastSeen: Int,
    ): Boolean {
        val card = progress.maxByOrNull { it.updatedAt } ?: return false
        if (card.positionMs != 0L || card.durationMs != 0L || card.parentId == null || card.parentId in currentIds) return false
        val next = all.filter { position(it.second) > lastSeen }.minByOrNull { position(it.second) }
        val back = all.firstOrNull { position(it.second) == lastSeen }
        progressDao.delete(MediaKind.EPISODE, card.mediaId)
        val (info, ep) = next ?: back ?: return true
        progressDao.upsert(
            ProgressEntity(
                MediaKind.EPISODE, ep.episodeId, 0, 0, info.name, card.updatedAt,
                ext = ep.containerExtension, subtitle = ep.label(), parentId = info.seriesId, image = info.cover, finished = next == null,
            ),
        )
        return true
    }

    companion object {
        /** Signature that forces a new check (see MIGRATION_12_13). */
        const val RESET = -1L

        /**
         * Requests spent per catalogue update on series the provider reports unchanged (the
         * rest at the next updates, the ones asked longest ago first). One request per copy
         * of the title in the language watched; the title that passes the bound is still
         * asked in full, so a few more can go out.
         */
        const val MAX_UNSIGNALLED_REQUESTS = 60

        /** Between two of those requests. */
        const val PAUSE_MS = 150L

        /** This many of those looks without an answer, one after the other, end them for this check. */
        const val MAX_FAILURES_IN_A_ROW = 3

        fun position(e: Episode): Int = e.season * 10_000 + e.episodeNum

        internal fun encode(list: List<NewEpisode>) = list.joinToString(",") { e -> e.ids.joinToString("|") + ":" + e.position }

        internal fun decode(s: String): List<NewEpisode> = s.split(',').mapNotNull { part ->
            val (ids, pos) = part.split(':').takeIf { it.size == 2 } ?: return@mapNotNull null
            val list = ids.split('|').mapNotNull { it.toLongOrNull() }.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            NewEpisode(list, pos.toIntOrNull() ?: return@mapNotNull null)
        }
    }
}
