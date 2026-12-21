package io.tv2026.android.core.data

import java.text.Normalizer

/**
 * Tolerant title search — port of `src/main/store/searchText.ts`. Accents, case,
 * ligatures and punctuation are ignored and query words may appear in any order.
 *
 * Room cannot register a custom SQL function like the desktop `search_norm`,
 * so the normalised title is stored in a `search_name` column at insert time.
 */
object SearchText {
    const val MAX_WORDS = 8

    /**
     * Lower-case, accents removed, œ/æ/ß spelled out, every run of characters that are
     * neither letters nor numbers turned into one space, trimmed. Same result as the
     * original regex chain (`\\p{Mn}+` → "", `[^\\p{L}\\p{N}]+` → " "), in one pass:
     * the regexes made a 200k-title refresh crawl on a 32-bit TV box.
     */
    /** A name found by what was typed: every word of [query] in it (accents, case ignored). */
    fun matches(name: String, query: String): Boolean {
        val words = normalize(query).split(' ').filter { it.isNotEmpty() }
        if (words.isEmpty()) return true
        val n = normalize(name)
        return words.all { it in n }
    }

    fun normalize(value: String?): String {
        if (value == null) return ""
        val lower = value.lowercase()
        val s = if (lower.all { it.code < 0x80 }) lower else Normalizer.normalize(lower, Normalizer.Form.NFD)
        val out = StringBuilder(s.length)
        var gap = false
        var i = 0
        while (i < s.length) {
            val cp = s.codePointAt(i)
            i += Character.charCount(cp)
            val keep: String? = when {
                cp == 'œ'.code -> "oe"
                cp == 'æ'.code -> "ae"
                cp == 'ß'.code -> "ss"
                else -> null
            }
            when {
                keep != null -> { if (gap && out.isNotEmpty()) out.append(' '); gap = false; out.append(keep) }
                Character.getType(cp) == Character.NON_SPACING_MARK.toInt() -> Unit // accent: dropped
                isLetterOrNumber(cp) -> { if (gap && out.isNotEmpty()) out.append(' '); gap = false; out.appendCodePoint(cp) }
                else -> gap = true
            }
        }
        return out.toString()
    }

    private fun isLetterOrNumber(cp: Int): Boolean = when (Character.getType(cp)) {
        Character.UPPERCASE_LETTER.toInt(), Character.LOWERCASE_LETTER.toInt(), Character.TITLECASE_LETTER.toInt(),
        Character.MODIFIER_LETTER.toInt(), Character.OTHER_LETTER.toInt(),
        Character.DECIMAL_DIGIT_NUMBER.toInt(), Character.LETTER_NUMBER.toInt(), Character.OTHER_NUMBER.toInt() -> true
        else -> false
    }

    /** LIKE patterns, one per query word (AND-ed by the caller). Empty if nothing searchable. */
    fun likePatterns(query: String): List<String> =
        normalize(query).split(' ').filter { it.isNotEmpty() }.take(MAX_WORDS).map { "%$it%" }
}
