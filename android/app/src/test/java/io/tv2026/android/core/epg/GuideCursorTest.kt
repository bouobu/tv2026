package io.tv2026.android.core.epg

import io.tv2026.android.core.db.LiveStreamEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GuideCursorTest {
    private val h = 3_600L
    private val o = 1_797_883_200L // 20:00, window 2 h
    private val span = 2 * h
    private fun prog(s: Long, e: Long) = EpgProgrammeEntity(provider = 0, channel = "a", start = s, stop = e, title = "x", description = null)
    private val slots = GuideLayout.fillGaps(listOf(prog(o - h, o + 1800), prog(o + 1800, o + h), prog(o + h, o + 3 * h)), o - 3 * h, o + 6 * h)

    @Test fun slotAt() {
        assertEquals(o + 1800, GuideCursor.slotAt(slots, o + 2000)!!.start)
        assertEquals("on a boundary: the one starting there", o + h, GuideCursor.slotAt(slots, o + h)!!.start)
        assertNull(GuideCursor.slotAt(slots, o + 7 * h))
    }

    @Test fun right_toTheNextProgramme_windowFollows() {
        assertEquals(GuideCursor.Pos(time = o + 1800, origin = o), GuideCursor.right(slots, GuideCursor.Pos(o, o), span, limit = o + 3 * 24 * h))
        // From the 21:00–23:00 one, the next starts at 23:00 (a gap): off the right edge, the window moves.
        assertEquals(GuideCursor.Pos(time = o + 3 * h, origin = o + 3 * h - 1800), GuideCursor.right(slots, GuideCursor.Pos(o + h, o), span, limit = o + 3 * 24 * h))
        assertNull("at the end of the guide", GuideCursor.right(slots, GuideCursor.Pos(o + h, o), span, limit = o + 3 * h))
    }

    @Test fun left_toThePreviousOne_notBeforeTheLimit() {
        assertEquals(GuideCursor.Pos(time = o, origin = o), GuideCursor.left(slots, GuideCursor.Pos(o + 1800, o), span, limit = o - 7 * 24 * h))
        // The 19:00 one started before the window; the one before it (17:00–19:00, a gap) is
        // off screen: the window moves back so it shows whole.
        assertEquals(GuideCursor.Pos(time = o - 3 * h, origin = o - 3 * h), GuideCursor.left(slots, GuideCursor.Pos(o, o), span, limit = o - 7 * 24 * h))
        assertNull("already at the earliest: focus leaves the grid", GuideCursor.left(slots, GuideCursor.Pos(o, o), span, limit = o - h))
    }

    @Test fun guideKey_trimmedPerProvider() {
        fun ch(id: Long, epg: String?) = LiveStreamEntity(streamId = id, name = "n", searchName = "n", icon = null, number = null, epgChannelId = epg, categoryId = "1", hasArchive = false, position = 0)
        assertEquals(2 to "tf1.fr", GuideCursor.key(ch((2L shl 40) or 5, " tf1.fr ")))
        assertNull(GuideCursor.key(ch(5, "  ")))
        assertNull(GuideCursor.key(ch(5, null)))
    }

    @Test fun progress() {
        assertEquals(0.25f, GuideCursor.progress(prog(o, o + h), o + 900), 0.001f)
        assertEquals(1f, GuideCursor.progress(prog(o, o + h), o + 2 * h), 0.001f)
    }

    @Test fun swipe_movesTheWindowByHalfHours_withinTheGuide() {
        val h = 1_800L
        val at = GuideCursor.Pos(10 * h + 60, 10 * h)
        // Two half-hours later: the cursor follows the window's start.
        assertEquals(GuideCursor.Pos(12 * h, 12 * h), GuideCursor.swipe(at, 2, span = 4 * h, from = 0, to = 40 * h))
        // Not before the oldest programme kept, nor past the last (the window ends there).
        assertEquals(GuideCursor.Pos(4 * h, 4 * h), GuideCursor.swipe(at, -9, span = 4 * h, from = 4 * h, to = 40 * h))
        assertEquals(GuideCursor.Pos(36 * h, 36 * h), GuideCursor.swipe(at, 50, span = 4 * h, from = 0, to = 40 * h))
    }
}
