package io.tv2026.android.core.epg

import io.tv2026.android.core.db.LiveStreamEntity

/** The local guide, read by channel (see [GuideCursor.key]). Empty for a channel without guide id. */
class GuideReader(private val dao: GuideDao) {
    suspend fun row(ch: LiveStreamEntity, from: Long, to: Long): List<EpgProgrammeEntity> =
        GuideCursor.key(ch)?.let { (p, c) -> dao.programmes(p, c, from, to) }.orEmpty()

    suspend fun now(ch: LiveStreamEntity, at: Long): EpgProgrammeEntity? =
        GuideCursor.key(ch)?.let { (p, c) -> dao.onNow(p, listOf(c), at).firstOrNull() }

    suspend fun day(ch: LiveStreamEntity): List<EpgProgrammeEntity> =
        GuideCursor.key(ch)?.let { (p, c) -> dao.channel(p, c) }.orEmpty()

    fun hasGuide(provider: Int) = dao.hasGuide(provider)
}
