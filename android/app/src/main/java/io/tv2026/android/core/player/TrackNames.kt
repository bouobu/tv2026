package io.tv2026.android.core.player

import java.util.Locale

/**
 * One way of naming audio and subtitle tracks for both players: "Français · 5.1 · E-AC3",
 * from what the stream declares.
 */
internal object TrackNames {
    fun name(n: Int, label: String?, language: String?, audio: Boolean, channels: Int = 0, codec: String? = null, forced: Boolean = false): String {
        val lang = languageName(language)
        val title = label?.takeIf { it.isNotBlank() }
        return buildList {
            add(title ?: lang ?: "Piste ${n + 1}")
            if (title != null && lang != null && !title.contains(lang, ignoreCase = true)) add(lang)
            if (audio) {
                when (channels) { 1 -> add("Mono"); 2 -> add("Stéréo"); 6 -> add("5.1"); 8 -> add("7.1") }
                codec?.let(::add)
            }
            if (!audio && forced) add("forcés")
        }.joinToString(" · ")
    }

    /** "fr", "fra", "fre", "fr-FR" → "Français"; null when unknown. */
    fun languageName(code: String?): String? {
        val c = code?.trim()?.lowercase()?.takeIf { it.isNotEmpty() && it != "und" && it != "unknown" } ?: return null
        val tag = BIBLIOGRAPHIC[c] ?: (if (c.length == 3) ISO3[c] else null) ?: c
        val name = runCatching { Locale.forLanguageTag(tag).getDisplayLanguage(Locale.FRENCH) }.getOrNull()
        return name?.takeIf { it.isNotBlank() && !it.equals(tag, ignoreCase = true) }?.replaceFirstChar { it.titlecase(Locale.FRENCH) }
    }

    /** Media3 sample MIME type → short name. */
    fun codecFromMime(mime: String?): String? = when (mime) {
        "audio/ac3" -> "AC3"
        "audio/eac3", "audio/eac3-joc" -> "E-AC3"
        "audio/vnd.dts", "audio/vnd.dts.hd" -> "DTS"
        "audio/true-hd" -> "TrueHD"
        "audio/mp4a-latm" -> "AAC"
        "audio/mpeg" -> "MP3"
        "audio/opus" -> "Opus"
        else -> null
    }

    /** VLC codec fourcc → short name. */
    fun codecFromFourcc(fourcc: String?): String? = when (fourcc?.trim()?.lowercase()) {
        "a52", "ac-3", "ac3" -> "AC3"
        "eac3" -> "E-AC3"
        "dts" -> "DTS"
        "mlp", "trhd" -> "TrueHD"
        "mp4a" -> "AAC"
        "mpga", "mp3" -> "MP3"
        "opus" -> "Opus"
        else -> null
    }

    /** "fra" → "fr": Locale names 3-letter codes only on some systems. */
    private val ISO3: Map<String, String> by lazy {
        Locale.getISOLanguages().mapNotNull { two -> runCatching { Locale(two).isO3Language to two }.getOrNull() }.toMap()
    }

    /** ISO 639-2/B codes (used in MKV) that Locale doesn't know. */
    private val BIBLIOGRAPHIC = mapOf(
        "fre" to "fr", "ger" to "de", "dut" to "nl", "chi" to "zh", "cze" to "cs", "gre" to "el", "per" to "fa",
        "rum" to "ro", "slo" to "sk", "alb" to "sq", "arm" to "hy", "baq" to "eu", "bur" to "my", "geo" to "ka",
        "ice" to "is", "mac" to "mk", "mao" to "mi", "may" to "ms", "tib" to "bo", "wel" to "cy",
    )
}
