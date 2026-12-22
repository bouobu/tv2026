package io.tv2026.android.core.player

import java.text.Normalizer

/**
 * A title's remembered subtitle / audio choice is a language, never a track number (each
 * episode's file numbers its tracks its own way): this finds the track of that language.
 */
object TrackChoice {
    /** Subtitles turned off ("Désactivés"). */
    const val OFF = "off"

    /** Codes and names of each language → its 2-letter code. */
    private val NAMES: Map<String, String> = buildMap {
        fun add(code: String, vararg names: String) { put(code, code); names.forEach { put(it, code) } }
        add("fr", "fre", "fra", "french", "francais")
        add("en", "eng", "english", "anglais")
        add("nl", "nld", "dut", "dutch", "neerlandais", "flemish", "vlaams")
        add("de", "deu", "ger", "german", "allemand", "deutsch")
        add("es", "spa", "spanish", "espagnol", "espanol")
        add("it", "ita", "italian", "italien", "italiano")
        add("pt", "por", "portuguese", "portugais")
        add("ar", "ara", "arabic", "arabe")
        add("tr", "tur", "turkish", "turc")
    }

    private fun plain(s: String) = Normalizer.normalize(s, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase()

    /** A language as written by a file ("fre", "fr-FR", "Français") → "fr"; null if unknown. */
    fun norm(lang: String?): String? {
        val s = lang?.let(::plain)?.trim()?.substringBefore('-')?.substringBefore('_') ?: return null
        return NAMES[s]
    }

    /** The track's language: its tag, else a language name in what is shown ("Français · 5.1"). */
    fun langOf(track: Track): String? =
        norm(track.lang) ?: plain(track.name).split(Regex("[^a-z]+")).firstNotNullOfOrNull { w -> NAMES[w]?.takeIf { w.length > 3 } }

    /** Track to select for [choice]: its id, -1 for off (or language absent), null = never chosen. */
    fun pick(tracks: List<Track>, choice: String?): Int? {
        if (choice == null) return null
        if (choice == OFF) return -1
        val want = norm(choice) ?: choice
        return tracks.firstOrNull { langOf(it) == want }?.id ?: -1
    }
}
