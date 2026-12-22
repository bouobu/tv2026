package io.tv2026.android.core.epg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.ZoneId

class GuideLayoutTest {
    private val h = 3_600L
    // 2026-12-21 20:10 UTC
    private val t = 1_797_883_800L
    private val half = 1_797_883_200L // 20:00

    @Test fun origin_isTheHalfHourBefore() {
        assertEquals(half, GuideLayout.floorHalfHour(t))
        assertEquals(half, GuideLayout.floorHalfHour(half))
    }

    @Test fun cell_placedAndClippedToTheWindow() {
        // Window 20:00 → 22:00 over 1200 px: 10 px per minute.
        val w = GuideLayout.Window(origin = half, span = 2 * h, widthPx = 1200f)
        assertEquals(GuideLayout.Cell(x = 300f, width = 600f), w.cell(half + 1800, half + 5400))
        assertEquals("started before: from the left edge", GuideLayout.Cell(0f, 300f), w.cell(half - 1800, half + 1800))
        assertEquals("ends after: to the right edge", GuideLayout.Cell(900f, 300f), w.cell(half + 5400, half + 3 * h))
        assertNull("outside", w.cell(half - 2 * h, half - h))
        assertNull("outside", w.cell(half + 3 * h, half + 4 * h))
    }

    @Test fun focusingACellOffScreen_movesTheWindow() {
        val span = 2 * h
        assertEquals("visible: no move", half, GuideLayout.originToShow(half + 1800, half + 3600, half, span))
        assertEquals("long one started before, still on: no move", half, GuideLayout.originToShow(half - h, half + h, half, span))
        assertEquals("ended before: its start", half - 2 * h, GuideLayout.originToShow(half - 2 * h, half - h, half, span))
        assertEquals("starts near the right edge: half an hour before it", half + h + 1800, GuideLayout.originToShow(half + 2 * h, half + 3 * h, half, span))
    }

    @Test fun gaps_filled_soEveryRowCanBeCrossed() {
        val p = { s: Long, e: Long -> EpgProgrammeEntity(provider = 0, channel = "a", start = s, stop = e, title = "x", description = null) }
        val filled = GuideLayout.fillGaps(listOf(p(half, half + h), p(half + 2 * h, half + 3 * h)), from = half - h, to = half + 4 * h)
        assertEquals(
            listOf(half - h to half, half to half + h, half + h to half + 2 * h, half + 2 * h to half + 3 * h, half + 3 * h to half + 4 * h),
            filled.map { it.start to it.stop },
        )
        assertEquals(listOf(true, false, true, false, true), filled.map { it.programme == null })
        assertEquals(1, GuideLayout.fillGaps(emptyList(), half, half + h).size)
    }

    @Test fun dayHeadings() {
        val zone = ZoneId.of("Europe/Brussels")
        assertEquals("Aujourd'hui", GuideLayout.dayLabel(t, now = t, zone = zone))
        assertEquals("Demain", GuideLayout.dayLabel(t + 24 * h, now = t, zone = zone))
        assertEquals("Hier", GuideLayout.dayLabel(t - 24 * h, now = t, zone = zone))
        assertEquals("lundi 28 décembre", GuideLayout.dayLabel(t + 7 * 24 * h, now = t, zone = zone))
    }

    @Test fun phase_startInclusive_stopExclusive() {
        assertEquals(GuideLayout.Phase.FUTURE, GuideLayout.phase(half, half + h, now = half - 1))
        assertEquals(GuideLayout.Phase.NOW, GuideLayout.phase(half, half + h, now = half))
        assertEquals(GuideLayout.Phase.NOW, GuideLayout.phase(half, half + h, now = half + h - 1))
        assertEquals(GuideLayout.Phase.PAST, GuideLayout.phase(half, half + h, now = half + h))
    }

    @Test fun nowAndNext_fromAChannelsRow() {
        fun p(s: Long, e: Long) = EpgProgrammeEntity(provider = 0, channel = "a", start = s, stop = e, title = "$s", description = null)
        val row = listOf(p(0, 100), p(100, 200), p(200, 300))
        assertEquals(p(100, 200) to p(200, 300), GuideLayout.nowAndNext(row, 150))
        assertEquals("gap: nothing on, next known", null to p(200, 300), GuideLayout.nowAndNext(listOf(p(0, 100), p(200, 300)), 150))
        assertEquals(null to null, GuideLayout.nowAndNext(emptyList(), 150))
    }

    @Test fun shortProgramme_titleOnTwoLinesWithoutTimes() {
        // A 10-minute programme is ~50 dp wide on TV: the time line pushed the title out.
        assertEquals(GuideLayout.CellText(titleLines = 2, times = false), GuideLayout.cellText(50f))
        assertEquals(GuideLayout.CellText(titleLines = 1, times = true), GuideLayout.cellText(200f))
    }

    @Test fun phoneRows_tallerForLongTitles() {
        // Phone: no detail strip (no cursor), the row itself gives the title more lines.
        assertEquals(GuideLayout.CellText(titleLines = 3, times = false), GuideLayout.cellText(50f, tall = true))
        assertEquals(GuideLayout.CellText(titleLines = 2, times = true), GuideLayout.cellText(200f, tall = true))
    }
}
