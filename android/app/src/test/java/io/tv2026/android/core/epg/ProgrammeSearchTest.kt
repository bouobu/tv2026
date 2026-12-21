package io.tv2026.android.core.epg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProgrammeSearchTest {
    private val h = 3_600L
    private val t = 1_797_883_200L

    @Test fun query_wordsAsPrefixes_operatorsAndQuotesDropped() {
        assertEquals("le match* bruges* anderlecht*", ProgrammeSearch.ftsQuery("le match Bruges-Anderlecht"))
        assertEquals("journal*", ProgrammeSearch.ftsQuery("  \"Journal\" OR* -( ) "))
        assertEquals("été* télé*", ProgrammeSearch.ftsQuery("Été télé"))
        assertNull("too short to search", ProgrammeSearch.ftsQuery("a"))
        assertNull(ProgrammeSearch.ftsQuery("  -* "))
    }

    private fun p(id: Long, s: Long, e: Long) = EpgProgrammeEntity(id = id, provider = 0, channel = "a", start = s, stop = e, title = "x", description = null)

    @Test fun order_onAirThenUpcomingThenReplays_endedWithoutReplayDropped() {
        val ended = p(1, t - 3 * h, t - 2 * h)
        val endedRecent = p(2, t - 2 * h, t - h)
        val onAir = p(3, t - 600, t + h)
        val later = p(4, t + 2 * h, t + 3 * h)
        val soon = p(5, t + h, t + 2 * h)
        val noReplay = p(6, t - 2 * h, t - h)
        val sorted = ProgrammeSearch.order(
            listOf(ended, later, noReplay, onAir, endedRecent, soon), now = t,
            replay = { it.id != 6L },
        )
        assertEquals(listOf(3L, 5L, 4L, 2L, 1L), sorted.map { it.id })
    }

    @Test fun twoLetterWords_wholeWordsOnly() {
        // "le*" would expand to every word starting with "le": slow on a box, and no use.
        assertEquals("le match* tf1*", ProgrammeSearch.ftsQuery("le match TF1"))
    }
}
