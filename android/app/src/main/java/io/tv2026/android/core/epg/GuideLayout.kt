package io.tv2026.android.core.epg

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/** The guide grid's arithmetic (times in epoch seconds), apart from Compose so it can be tested. */
object GuideLayout {
    private const val HALF_HOUR = 1_800L

    data class Cell(val x: Float, val width: Float)

    /** A programme, or a gap without information ([programme] null). */
    data class Slot(val start: Long, val stop: Long, val programme: EpgProgrammeEntity?)

    /** The time shown across the grid: [origin] at the left edge, [span] seconds over [widthPx]. */
    data class Window(val origin: Long, val span: Long, val widthPx: Float) {
        /** Where [start]..[stop] sits, clipped to the window; null when it is outside. */
        fun cell(start: Long, stop: Long): Cell? {
            val end = origin + span
            if (stop <= origin || start >= end) return null
            val from = maxOf(start, origin)
            val to = minOf(stop, end)
            val perSec = widthPx / span
            return Cell((from - origin) * perSec, (to - from) * perSec)
        }
    }

    /** What a guide cell shows: a narrow one (short programme) gives its room to the title. */
    data class CellText(val titleLines: Int, val times: Boolean)

    fun cellText(widthDp: Float, tall: Boolean = false): CellText {
        val extra = if (tall) 1 else 0
        return if (widthDp < NARROW_DP) CellText(2 + extra, false) else CellText(1 + extra, true)
    }

    private const val NARROW_DP = 110f

    fun floorHalfHour(t: Long): Long = Math.floorDiv(t, HALF_HOUR) * HALF_HOUR

    /**
     * The window origin once [start]..[stop] gets the focus: unchanged while some of it is on
     * screen (away from the right edge), else moved so it starts half an hour in.
     */
    fun originToShow(start: Long, stop: Long, origin: Long, span: Long): Long {
        val end = origin + span
        val visible = stop > origin && start < end - HALF_HOUR
        if (visible) return origin
        return if (stop <= origin) floorHalfHour(start) else floorHalfHour(start) - HALF_HOUR
    }

    /** [programmes] (sorted, one channel) from [from] to [to], gaps filled with empty slots. */
    fun fillGaps(programmes: List<EpgProgrammeEntity>, from: Long, to: Long): List<Slot> {
        val out = ArrayList<Slot>(programmes.size + 2)
        var at = from
        for (p in programmes) {
            if (p.stop <= at || p.start >= to) continue
            if (p.start > at) out += Slot(at, p.start, null)
            out += Slot(maxOf(p.start, at), minOf(p.stop, to), p)
            at = minOf(p.stop, to)
        }
        if (at < to) out += Slot(at, to, null)
        return out
    }

    private val DAY = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.FRENCH)

    /** "Aujourd'hui", "Demain", "Hier", else "lundi 28 décembre". */
    fun dayLabel(t: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val day = Instant.ofEpochSecond(t).atZone(zone).toLocalDate()
        val today = Instant.ofEpochSecond(now).atZone(zone).toLocalDate()
        return when (ChronoUnit.DAYS.between(today, day)) {
            0L -> "Aujourd'hui"
            1L -> "Demain"
            -1L -> "Hier"
            else -> DAY.format(day)
        }
    }

    /** Where a programme is in time: what its sheet offers depends on it. */
    enum class Phase { PAST, NOW, FUTURE }

    fun phase(start: Long, stop: Long, now: Long): Phase = when {
        now >= stop -> Phase.PAST
        now < start -> Phase.FUTURE
        else -> Phase.NOW
    }

    /** The local day of [t], to group a channel's programmes. */
    fun day(t: Long, zone: ZoneId = ZoneId.systemDefault()): LocalDate = Instant.ofEpochSecond(t).atZone(zone).toLocalDate()

    /** What is on at [now] on a channel ([row]: its programmes in order) and what follows. */
    fun nowAndNext(row: List<EpgProgrammeEntity>, now: Long): Pair<EpgProgrammeEntity?, EpgProgrammeEntity?> =
        row.firstOrNull { it.start <= now && now < it.stop } to row.firstOrNull { it.start > now }
}
