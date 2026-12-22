package io.tv2026.android.core.epg

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.db.LiveStreamEntity

/**
 * Where the guide grid's cursor is: a point in time (kept when moving between channels) and
 * the window's left edge. Left/right move by programme; the window follows.
 */
object GuideCursor {
    private const val HALF_HOUR = 1_800L

    data class Pos(val time: Long, val origin: Long)

    /** The slot on at [t] (the one starting there on a boundary). */
    fun slotAt(slots: List<GuideLayout.Slot>, t: Long): GuideLayout.Slot? = slots.firstOrNull { t >= it.start && t < it.stop }

    /** To the next programme; null at [limit] (the end of the guide). */
    /** Touch: the window moved by [halfHours], between [from] and the window ending at [to]. */
    fun swipe(at: Pos, halfHours: Int, span: Long, from: Long, to: Long): Pos {
        val min = GuideLayout.floorHalfHour(from)
        val max = maxOf(min, GuideLayout.floorHalfHour(to - span))
        val origin = (GuideLayout.floorHalfHour(at.origin) + halfHours * HALF_HOUR).coerceIn(min, max)
        return Pos(origin, origin)
    }

        fun right(slots: List<GuideLayout.Slot>, at: Pos, span: Long, limit: Long): Pos? {
        val cur = slotAt(slots, at.time) ?: return null
        val t = cur.stop
        if (t >= limit) return null
        val origin = if (t < at.origin + span - HALF_HOUR) at.origin else GuideLayout.floorHalfHour(t) - HALF_HOUR
        return Pos(t, origin)
    }

    /** To the previous programme; null when the current one starts at [limit] or before. */
    fun left(slots: List<GuideLayout.Slot>, at: Pos, span: Long, limit: Long): Pos? {
        val cur = slotAt(slots, at.time) ?: return null
        if (cur.start <= limit) return null
        val prev = slotAt(slots, cur.start - 1)
        if (prev == null) {
            // Not loaded yet: step just before, the row loads around it.
            val t = cur.start - 1
            return Pos(t, if (t >= at.origin) at.origin else GuideLayout.floorHalfHour(t))
        }
        if (prev.stop > at.origin) return Pos(maxOf(prev.start, at.origin), at.origin)
        val end = Math.floorDiv(prev.stop + HALF_HOUR - 1, HALF_HOUR) * HALF_HOUR
        val origin = maxOf(GuideLayout.floorHalfHour(prev.start), end - span)
        return Pos(maxOf(prev.start, origin), origin)
    }

    /** The guide a channel's programmes are under: its provider and trimmed guide id. */
    fun key(ch: LiveStreamEntity): Pair<Int, String>? =
        ch.epgChannelId?.trim()?.takeIf { it.isNotEmpty() }?.let { ProviderIds.provider(ch.streamId) to it }

    /** How far [p] has run at [now], 0..1. */
    fun progress(p: EpgProgrammeEntity, now: Long): Float =
        ((now - p.start).toFloat() / (p.stop - p.start).coerceAtLeast(1)).coerceIn(0f, 1f)
}
