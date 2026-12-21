package io.tv2026.android.core.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test

class SearchTextTest {
    @Test
    fun normalizesAccentsLigaturesPunctuation() {
        assertEquals("elephant", SearchText.normalize("Éléphant"))
        assertEquals("oeuvre soeur", SearchText.normalize("Œuvre & sœur!"))
        assertEquals("the matrix reloaded 2003", SearchText.normalize("The Matrix: Reloaded (2003)"))
    }

    @Test
    fun likePatternsPerWordCapped() {
        assertEquals(listOf("%matrix%", "%reloaded%"), SearchText.likePatterns("  Matrix,  RELOADED "))
        assertEquals(emptyList<String>(), SearchText.likePatterns(" ;; "))
        assertEquals(SearchText.MAX_WORDS, SearchText.likePatterns("a b c d e f g h i j").size)
    }

    @Test
    fun singlePassMatchesTheRegexVersion() {
        val inputs = listOf(
            "", "   ", "!!!", "Éléphant", "Œuvre & sœur!", "STRASSE Straße", "Ærø", "L'Âge de glace 2",
            "e\u0301t\u0301e\u0301", "!\u0301a", "a\u0301!b", "Ⅳ ½ x² ٣", "Ｆｕｌｌ Ｗｉｄｔｈ", "日本語のタイトル",
            "Привет, мир", "emoji 🎬 film", "𝔄𝔟𝔠 math", "tab\tnew\nline", "FR - Lupin (2021) [MULTI] 4K",
            "İstanbul", "ǅemal", "ﬁlm ligature", "a__b--c..d",
        )
        for (s in inputs) assertEquals(s, regexNormalize(s), SearchText.normalize(s))
    }

    /** The original implementation, kept as the reference. */
    private fun regexNormalize(value: String): String =
        java.text.Normalizer.normalize(value.lowercase(), java.text.Normalizer.Form.NFD)
            .replace(Regex("\\p{Mn}+"), "")
            .replace("œ", "oe").replace("æ", "ae").replace("ß", "ss")
            .replace(Regex("[^\\p{L}\\p{N}]+"), " ")
            .trim()

    @Test fun filterNames_everyWordFound_accentsAndCaseIgnored() {
        assertTrue(SearchText.matches("FR | SPORTS HD", "sport"))
        assertTrue(SearchText.matches("Éducation", "EDUC"))
        assertTrue("words in any order", SearchText.matches("FR | SPORTS HD", "hd fr"))
        assertFalse(SearchText.matches("FR | SPORTS HD", "sport be"))
        assertTrue("nothing typed: all", SearchText.matches("Cinéma", "  "))
    }
}
