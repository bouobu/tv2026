package io.tv2026.android.core.epg

import io.tv2026.android.core.db.LiveStreamEntity

/** The local guide, read by channel (see [GuideCursor.key]). Empty for a channel without guide id. */
class GuideReader(
    private val dao: GuideDao,
    /** A provider's channels by guide id. */
    private val channels: suspend (Int, List<String>) -> Map<String, LiveStreamEntity> = { _, _ -> emptyMap() },
) {
    suspend fun row(ch: LiveStreamEntity, from: Long, to: Long): List<EpgProgrammeEntity> =
        GuideCursor.key(ch)?.let { (p, c) -> dao.programmes(p, c, from, to) }.orEmpty()

    suspend fun now(ch: LiveStreamEntity, at: Long): EpgProgrammeEntity? =
        GuideCursor.key(ch)?.let { (p, c) -> dao.onNow(p, listOf(c), at).firstOrNull() }

    suspend fun day(ch: LiveStreamEntity): List<EpgProgrammeEntity> =
        GuideCursor.key(ch)?.let { (p, c) -> dao.channel(p, c) }.orEmpty()

    fun hasGuide(provider: Int) = dao.hasGuide(provider)

    /**
     * Programmes of [provider] whose title matches [text], with their channel: on air, then
     * coming, then ended ones the channel can replay (see [ProgrammeSearch.order]).
     */
    suspend fun search(provider: Int, text: String, now: Long, limit: Int = 50): List<Pair<LiveStreamEntity, EpgProgrammeEntity>> {
        val q = ProgrammeSearch.ftsQuery(text) ?: return emptyList()
        val found = dao.searchComing(provider, q, now) + dao.searchEnded(provider, q, from = now - 7 * 86_400L, now = now)
        val byId = channels(provider, found.map { it.channel }.distinct())
        // Programmes are kept once per channel and start (see GuideDao.copyStaging); rows are keyed so.
        val kept = found.filter { it.channel in byId }.distinctBy { it.channel to it.start }
        return ProgrammeSearch.order(kept, now) { p ->
            Replay.offer(byId.getValue(p.channel).hasArchive, p.start, p.stop, now) == Replay.Offer.REPLAY
        }.take(limit).map { byId.getValue(it.channel) to it }
    }

    /** What starts in the next [hours] on [list] (favourite and recent channels), soonest first. */
    suspend fun tonight(list: List<LiveStreamEntity>, now: Long, hours: Int = 6, limit: Int = 30): List<Pair<LiveStreamEntity, EpgProgrammeEntity>> {
        val keyed = list.mapNotNull { ch -> GuideCursor.key(ch)?.let { it to ch } }
        val out = ArrayList<Pair<LiveStreamEntity, EpgProgrammeEntity>>()
        for ((provider, group) in keyed.groupBy({ it.first.first }, { it.first.second to it.second })) {
            val byId = group.toMap()
            for (p in dao.starting(provider, byId.keys.toList(), now, now + hours * 3_600L)) out += byId.getValue(p.channel) to p
        }
        return out.distinctBy { it.first.streamId to it.second.start }.sortedBy { it.second.start }.take(limit)
    }
}
