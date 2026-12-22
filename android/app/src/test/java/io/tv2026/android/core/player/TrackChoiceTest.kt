package io.tv2026.android.core.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TrackChoiceTest {
    @Test fun languageVariants_sameLanguage() {
        for (l in listOf("fr", "fre", "fra", "fr-FR", "French", "Français")) assertEquals(l, "fr", TrackChoice.norm(l))
        assertEquals("en", TrackChoice.norm("eng"))
        assertNull(TrackChoice.norm("und"))
    }

    @Test fun pick_fullTrackNotTheForcedOne() {
        // MULTi releases list "forced" French first: a full pick must stay full next episode.
        val t = listOf(Track(3, "English", "eng"), Track(5, "Français · forcés", "fre"), Track(6, "Français", "fre"))
        assertEquals(6, TrackChoice.pick(t, TrackChoice.remember(Track(9, "Français", "fre"))))
        assertEquals(5, TrackChoice.pick(t, TrackChoice.remember(Track(9, "Français · forcés", "fre"))))
        // Only a language known (older choice): the full track.
        assertEquals(6, TrackChoice.pick(t, "fr"))
    }

    @Test fun pick_sameVariant_byItsName() {
        val t = listOf(Track(0, "Français VFQ · 5.1 · E-AC3", "fre"), Track(1, "Français VFF · 5.1 · E-AC3", "fre"))
        assertEquals(1, TrackChoice.pick(t, TrackChoice.remember(Track(4, "Français VFF · 2.0 · AAC", "fra"))))
    }

    @Test fun remember_isTheLanguageAndTheName() {
        assertEquals("fr|Français · forcés", TrackChoice.remember(Track(5, "Français · forcés", "fre")))
        assertNull(TrackChoice.remember(Track(2, "Piste 1")))
    }

    @Test fun pick_offAndMissing() {
        val t = listOf(Track(3, "English", "eng"))
        assertEquals(-1, TrackChoice.pick(t, TrackChoice.OFF))
        assertEquals(-1, TrackChoice.pick(t, "fr"))
        assertNull(TrackChoice.pick(t, null))
    }

    @Test fun noLanguageTag_matchesByName() {
        assertEquals(4, TrackChoice.pick(listOf(Track(2, "Piste 1"), Track(4, "Français")), "fr"))
    }

    @Test fun otherLanguages_rememberedToo() {
        assertEquals("sv", TrackChoice.norm("swe"))
        assertEquals("pl", TrackChoice.norm("Polish"))
        // Unknown but a plain code: kept as is (matches the same code in the next file).
        assertEquals("xho", TrackChoice.norm("xho"))
        assertEquals(2, TrackChoice.pick(listOf(Track(1, "A", "zul"), Track(2, "B", "xho")), "xho"))
        for (none in listOf("und", "mul", "zxx", "qaa", "")) assertNull(none, TrackChoice.norm(none))
    }

    @Test fun shortNames_inTrackNames() {
        assertEquals("fr", TrackChoice.langOf(Track(2, "VFF 5.1")))
        assertEquals("fr", TrackChoice.langOf(Track(2, "VFQ")))
        assertEquals("en", TrackChoice.langOf(Track(3, "Piste 1 [eng]")))
        // Two-letter words stay ignored ("de", "it" are also ordinary words).
        assertNull(TrackChoice.langOf(Track(4, "Piste de 1")))
    }
}
