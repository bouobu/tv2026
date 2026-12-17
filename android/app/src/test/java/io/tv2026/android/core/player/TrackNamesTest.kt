package io.tv2026.android.core.player

import org.junit.Assert.assertEquals
import org.junit.Test

class TrackNamesTest {
    @Test fun audio_languageChannelsCodec() {
        assertEquals("Français · 5.1 · AC3", TrackNames.name(0, null, "fre", audio = true, channels = 6, codec = TrackNames.codecFromFourcc("a52 ")))
        assertEquals("Anglais · Stéréo · AAC", TrackNames.name(1, null, "en", audio = true, channels = 2, codec = TrackNames.codecFromMime("audio/mp4a-latm")))
        assertEquals("Français", TrackNames.name(0, null, "fra", audio = false))
    }

    @Test fun label_keptWithLanguage_unknownFallsBack() {
        assertEquals("VFF · Français · E-AC3", TrackNames.name(0, "VFF", "fr", audio = true, codec = "E-AC3"))
        assertEquals("Français · 5.1", TrackNames.name(0, "Français", "fr", audio = true, channels = 6))
        assertEquals("Piste 3", TrackNames.name(2, null, "und", audio = true))
        assertEquals("Anglais · forcés", TrackNames.name(0, null, "eng", audio = false, forced = true))
    }
}
