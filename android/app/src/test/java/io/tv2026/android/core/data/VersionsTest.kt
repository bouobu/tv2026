package io.tv2026.android.core.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VersionsTest {
    private fun p(name: String, year: Int? = null, cat: String? = null) = Versions.parse(name, year, cat)

    @Test fun `strips the usual prefixes`() {
        for (n in listOf("FR - Dune", "|FR| Dune", "[FR] Dune", "FR: Dune", "FR | Dune", "(FR) Dune", "NF - FR - Dune", "4K-FR - Dune")) {
            assertEquals(n, "Dune", p(n).base)
            assertEquals(n, listOf("FR"), p(n).langs)
        }
        assertEquals("4K", p("4K-FR - Dune").quality)
    }

    @Test fun `strips bracketed and trailing tags, keeps real title words`() {
        p("Dune (2021) [MULTI] 4K HDR").let {
            assertEquals("Dune", it.base); assertEquals(2021, it.year)
            assertEquals(listOf("MULTI"), it.langs); assertEquals("4K", it.quality); assertEquals(listOf("HDR"), it.extras)
        }
        assertEquals("Mission: Impossible", p("Mission: Impossible - VF").base)
        assertEquals("Blade Runner (Director's Cut)", p("Blade Runner (Director's Cut) (1982)").base)
        assertEquals("Blade Runner 2049", p("Blade Runner 2049").base) // a year-looking title stays
        assertEquals("Spider-Man - No Way Home", p("Spider-Man - No Way Home").base)
        assertEquals("Us", p("Us (2019)").base)
        assertEquals("Dune", p("Dune - 2021").base)
        assertEquals("Dune", p("Dune 2021", year = 2021).base)
    }

    @Test fun `language from the category when the title has none`() {
        assertEquals(listOf("FR"), p("Dune", cat = "FILMS | FRENCH").langs)
        assertEquals(listOf("EN"), p("Dune", cat = "VOD EN 4K").langs)
        assertEquals(listOf("VOSTFR"), p("Dune VOSTFR", cat = "FILMS FR").langs) // the title wins
    }

    @Test fun `French first, then quality`() {
        val fr = Versions.rank(p("FR - Dune HD")); val fr4k = Versions.rank(p("FR - Dune 4K"))
        val multi = Versions.rank(p("Dune MULTI 4K")); val vost = Versions.rank(p("Dune VOSTFR 4K")); val en4k = Versions.rank(p("EN - Dune 4K"))
        assertTrue(fr4k > fr); assertTrue(fr > multi); assertTrue(multi > vost); assertTrue(vost > en4k)
        assertEquals("FR · 4K · HDR", Versions.label(p("|FR| Dune 4K HDR")))
    }

    @Test fun `groups copies and keeps remakes apart`() {
        val out = Versions.group(listOf(
            Versions.Input(1, "EN - Dune (2021) 4K", 2021, null),
            Versions.Input(2, "FR - Dune (2021)", 2021, null),
            Versions.Input(3, "Dune [MULTI]", null, null), // no year: joins the only Dune year… but two exist below
            Versions.Input(4, "Dune (1984)", 1984, null),
            Versions.Input(5, "Arrival", 2016, "FILMS EN"),
            Versions.Input(6, "Premier Contact", 2016, "FILMS FR"), // translated title: cannot be matched
        )).associateBy { it.id }
        assertEquals(out[1]!!.groupKey, out[2]!!.groupKey)
        assertNotEquals(out[1]!!.groupKey, out[4]!!.groupKey)
        assertNotEquals("ambiguous year stays alone", out[1]!!.groupKey, out[3]!!.groupKey)
        assertEquals(2, out[1]!!.count)
        assertEquals("Dune", out[1]!!.displayName)
        assertNotEquals(out[5]!!.groupKey, out[6]!!.groupKey)
    }

    @Test fun `a copy without year joins the single matching year`() {
        val out = Versions.group(listOf(
            Versions.Input(1, "FR - Oppenheimer (2023)", 2023, null),
            Versions.Input(2, "Oppenheimer 4K", null, null),
            Versions.Input(3, "oppenheimer - vostfr", null, null),
        ))
        assertEquals(1, out.map { it.groupKey }.distinct().size)
        assertTrue(out.all { it.count == 3 })
    }

    @Test fun `same TMDB id groups translated titles`() {
        val out = Versions.group(listOf(
            Versions.Input(1, "EN - Arrival (2016)", 2016, null, tmdbId = 329865),
            Versions.Input(2, "FR - Premier Contact (2016)", 2016, null, tmdbId = 329865),
            Versions.Input(3, "Arrival 4K", null, null), // no id: joins through its title
        )).associateBy { it.id }
        assertEquals(1, out.values.map { it.groupKey }.distinct().size)
        assertEquals("tmdb:329865", out[1]!!.groupKey)
        assertEquals("French first gives the French title", "Premier Contact", out[1]!!.displayName)
        assertEquals(3, out[3]!!.count)
    }

    @Test fun `a title match never merges two different TMDB ids`() {
        val out = Versions.group(listOf(
            Versions.Input(1, "FR - The Thing", 1982, null, tmdbId = 1091),
            Versions.Input(2, "EN - The Thing", 1982, null, tmdbId = 60935), // wrong-looking but distinct ids
            Versions.Input(3, "The Thing MULTI", 1982, null),
        )).associateBy { it.id }
        assertNotEquals(out[1]!!.groupKey, out[2]!!.groupKey)
        assertTrue(out[3]!!.groupKey == out[1]!!.groupKey || out[3]!!.groupKey == out[2]!!.groupKey)
    }

    @Test fun `same name twice in one category without a year stays apart`() {
        val out = Versions.group(listOf(
            Versions.Input(1, "TR - Stiller Konussun", null, "|TR| DIZI/SERIE"),
            Versions.Input(2, "TR - Stiller Konussun", null, "|TR| DIZI/SERIE"),
            Versions.Input(3, "TR - Stiller Konussun", null, "|TR| EXXEN"),
            Versions.Input(4, "FR - Dune", null, "|FR| FILMS"),
            Versions.Input(5, "EN - Dune", null, "|EN| MOVIES"),
        ))
        assertEquals("episodes keep their own card", 3, out.take(3).map { it.groupKey }.distinct().size)
        assertTrue(out.take(3).all { it.count == 1 })
        assertEquals("different categories still group", out[3].groupKey, out[4].groupKey)
    }

    @Test fun `output follows input order and quality can come from the category`() {
        val inputs = listOf(
            Versions.Input(9, "FR - Anniversary (2025)", 2025, "|FR| FILMS UHD"),
            Versions.Input(3, "EN - Anniversary (2025)", 2025, "|EN| MOVIES"),
            Versions.Input(5, "Solo", null, null),
        )
        val out = Versions.group(inputs)
        assertEquals(inputs.map { it.id }, out.map { it.id })
        assertEquals("FR · 4K", out[0].label)
        assertEquals(2, out[1].count)
        assertEquals(1, out[2].count)
    }

    @Test fun `a trailing country does not override the leading language`() {
        assertEquals("IT · 4K", Versions.label(Versions.parse("IT-[4K] - Lupin (2021) (FR)")))
        assertEquals("FR · 4K", Versions.label(Versions.parse("4K - Lupin (2021) (FR)")))
        assertEquals(listOf("FR", "MULTI"), Versions.parse("FR - Dune [MULTI]").langs)
    }

    @Test
    fun exactlyOnePrimaryPerGroupTiesToLowestId() {
        val out = Versions.group(listOf(
            Versions.Input(30, "FR - Lupin (2021)", 2021, null, 7L),
            Versions.Input(10, "FR - Lupin (2021)", 2021, null, 7L),
            Versions.Input(20, "EN - Lupin (2021)", 2021, null, 7L),
            Versions.Input(40, "Solo", 2020, null),
        ))
        val byId = out.associateBy { it.id }
        assertEquals(1, out.filter { it.groupKey == byId.getValue(10).groupKey }.count { it.primary })
        assertTrue(byId.getValue(10).primary) // French ranks first; tie between 10 and 30 → lowest id
        assertTrue(byId.getValue(40).primary)
    }

    @Test fun `two providers - best copy wins, main provider on a tie`() {
        val a = { id: Long -> ProviderIds.global(0, id) }
        val b = { id: Long -> ProviderIds.global(1, id) }
        // Same quality on both: provider 1 is main → its copy, although its id is higher.
        var out = Versions.group(listOf(
            Versions.Input(a(10), "FR - Dune (2021)", 2021, null, tmdbId = 438631),
            Versions.Input(b(5), "FR - Dune (2021)", 2021, null, tmdbId = 438631),
        ), mainProvider = 1).associateBy { it.id }
        assertEquals(out[a(10)]!!.groupKey, out[b(5)]!!.groupKey)
        assertTrue(out[b(5)]!!.primary)
        // Main is provider 0, but provider 1 has the better copy (4K): it wins.
        out = Versions.group(listOf(
            Versions.Input(a(10), "FR - Dune (2021)", 2021, null, tmdbId = 438631),
            Versions.Input(b(5), "FR - Dune (2021) 4K", 2021, null, tmdbId = 438631),
        ), mainProvider = 0).associateBy { it.id }
        assertTrue(out[b(5)]!!.primary)
        assertEquals(2, out[a(10)]!!.count)
    }

    @Test fun `same name in the same category on two providers - copies, not episodes`() {
        val out = Versions.group(listOf(
            Versions.Input(ProviderIds.global(0, 3), "Film 3", null, "Films FR"),
            Versions.Input(ProviderIds.global(1, 3), "Film 3", null, "Films FR"),
        ))
        assertEquals(1, out.map { it.groupKey }.distinct().size)
        // On one provider, the same name twice in one category stays apart (episodes).
        val one = Versions.group(listOf(
            Versions.Input(1, "Film 3", null, "Films FR"),
            Versions.Input(2, "Film 3", null, "Films FR"),
        ))
        assertEquals(2, one.map { it.groupKey }.distinct().size)
    }
}
