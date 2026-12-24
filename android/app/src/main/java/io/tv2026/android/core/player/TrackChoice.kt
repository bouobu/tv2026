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
        add("sv", "swe", "swedish", "suedois", "svenska")
        add("pl", "pol", "polish", "polonais", "polski")
        add("ru", "rus", "russian", "russe")
        add("el", "gre", "ell", "greek", "grec")
        add("ro", "rum", "ron", "romanian", "roumain")
        add("da", "dan", "danish", "danois")
        add("fi", "fin", "finnish", "finnois")
        add("no", "nor", "nob", "norwegian", "norvegien")
        add("hu", "hun", "hungarian", "hongrois")
        add("cs", "cze", "ces", "czech", "tcheque")
        add("ja", "jpn", "japanese", "japonais")
        add("zh", "chi", "zho", "chinese", "chinois")
        add("ko", "kor", "korean", "coreen")
        add("he", "heb", "hebrew", "hebreu")
        add("hi", "hin", "hindi")
        // French releases name the French dub: France, Québec, international.
        put("vff", "fr"); put("vfq", "fr"); put("vfi", "fr")
    }

    /** Codes that say "no particular language". */
    private val NONE = setOf("und", "mul", "zxx", "qaa", "mis")
    private val CODE = Regex("^[a-z]{2,3}$")

    private fun plain(s: String) = Normalizer.normalize(s, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase()

    /** A language as written by a file ("fre", "fr-FR", "Français") → "fr"; null if unknown. */
    fun norm(lang: String?): String? {
        val s = lang?.let(::plain)?.trim()?.substringBefore('-')?.substringBefore('_') ?: return null
        // An unknown plain code is kept as is: the next file writes it the same way.
        return NAMES[s] ?: s.takeIf { CODE.matches(it) && it !in NONE }
    }

    /** The track's language: its tag, else a language name in what is shown ("Français · 5.1"). */
    fun langOf(track: Track): String? =
        norm(track.lang) ?: plain(track.name).split(Regex("[^a-z]+")).firstNotNullOfOrNull { w -> NAMES[w]?.takeIf { w.length >= 3 } }

    /** What is kept of a track picked by hand: "<language>|<its name>"; null if its language is unknown. */
    fun remember(track: Track): String? = langOf(track)?.let { "$it|${track.name}" }

    private fun forced(name: String) = plain(name).contains("forc")
    private fun words(name: String) = plain(name).split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }.toSet()

    /**
     * Track to select for [choice] ("fr", or "fr|Français VFF · 5.1" from [remember]): its id, -1
     * for off (or language absent), null = never chosen. Among the language's tracks of the same
     * kind (forced or full never stand in for each other: full subtitles over French speech, or
     * "forced" ones for someone who reads them all, are worse than none): the same name, else the
     * same variant (VFF / VFQ…), else the name sharing most words, first one on a tie. A bare
     * language (name unknown) takes what there is, full first.
     */
    fun pick(tracks: List<Track>, choice: String?): Int? {
        if (choice == null) return null
        if (choice == OFF) return -1
        val lang = choice.substringBefore('|').let { norm(it) ?: it }
        val name = choice.substringAfter('|', "")
        val same = tracks.filter { langOf(it) == lang }
        if (same.isEmpty()) return -1
        val wantForced = name.isNotEmpty() && forced(name)
        val kind = if (name.isEmpty()) same else same.filter { forced(it.name) == wantForced }
        if (kind.isEmpty()) return -1
        val want = words(name)
        return kind.maxBy { t ->
            val shared = words(t.name).intersect(want)
            val technical = shared.count(::technical)
            (if (name.isNotEmpty() && t.name == name) 10_000 else 0) +
                (if (forced(t.name) == wantForced) 1_000 else 0) +
                100 * shared.count { it in VARIANTS } +
                10 * (shared.size - technical) +
                // Codec and channels only settle a tie between otherwise equal names.
                minOf(technical, 9)
        }.id
    }

    /** Which dub or version a track is: what tells two tracks of one language apart. */
    private val VARIANTS = setOf("vff", "vfq", "vfi", "vf", "vf2", "vo", "vof", "ad", "sdh", "cc")
    private val CODECS = setOf(
        "aac", "ac3", "eac3", "e", "ac", "dts", "hd", "ma", "truehd", "atmos", "opus", "mp3", "mp2", "flac", "pcm", "vorbis",
        "stereo", "mono", "surround", "ch", "srt", "ass", "ssa", "pgs", "vobsub", "dvb", "subrip", "webvtt",
    )
    private fun technical(word: String) = word in CODECS || word.any { it.isDigit() } && word !in VARIANTS
}
