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

    @Test fun pick_firstTrackOfTheLanguage() {
        val t = listOf(Track(3, "English", "eng"), Track(5, "Français · forcés", "fre"), Track(6, "Français", "fre"))
        assertEquals(5, TrackChoice.pick(t, "fr"))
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
}
