package io.tv2026.android.core.player

import io.tv2026.android.core.db.CatalogKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TitleTracksTest {
    private val snap = EngineSnapshot(
        audioTracks = listOf(Track(0, "Français", "fre"), Track(1, "English", "eng")),
        subtitleTracks = listOf(Track(4, "English", "eng"), Track(7, "Français", "fre")),
    )

    @Test fun subtitleRemembered_applied() {
        assertEquals(TitleTracks.Apply(subtitle = 7, audio = null), TitleTracks.apply(snap, Remembered("fr", null)))
        assertEquals(-1, TitleTracks.apply(snap, Remembered(TrackChoice.OFF, null)).subtitle)
    }

    @Test fun audioNeverPicked_untouched() {
        assertNull(TitleTracks.apply(snap, Remembered(null, null)).audio)
        assertEquals(1, TitleTracks.apply(snap, Remembered(null, "en")).audio)
    }

    @Test fun audioMissingLanguage_untouched() {
        // No German track: the player keeps its default (French preferred), not "no audio".
        assertNull(TitleTracks.apply(snap, Remembered(null, "de")).audio)
    }

    @Test fun titleCopy_episodeIsItsSeries() {
        assertEquals(CatalogKind.VOD to 42L, PlayRequest(PlayKind.MOVIE, 42, "mkv", "Film").titleCopy())
        assertEquals(CatalogKind.SERIES to 5L, PlayRequest(PlayKind.EPISODE, 712, "mkv", "Série", parentId = 5).titleCopy())
        assertNull(PlayRequest(PlayKind.LIVE, 7, "ts", "TF").titleCopy())
        assertNull(PlayRequest(PlayKind.EPISODE, 712, "mkv", "Série").titleCopy())
    }
}
