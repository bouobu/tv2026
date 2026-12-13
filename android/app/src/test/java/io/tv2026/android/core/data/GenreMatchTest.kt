package io.tv2026.android.core.data

import io.tv2026.android.core.net.TmdbClient.Hit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GenreMatchTest {
    private fun hit(id: Long, title: String, year: Int?, original: String = title) = Hit(id, title, original, year, listOf(1))

    @Test fun sameTitleIgnoringAccentsCaseAndPunctuation() {
        val h = hit(1, "Le Seigneur des anneaux : La Communauté de l'anneau", 2001)
        assertEquals(h, GenreIndexer.pickHit("Le seigneur des Anneaux - La communaute de l anneau", 2001, listOf(h)))
    }

    @Test fun originalTitleCounts() {
        val h = hit(2, "Premier Contact", 2016, original = "Arrival")
        assertEquals(h, GenreIndexer.pickHit("Arrival", 2016, listOf(h)))
    }

    @Test fun yearMayBeOffByOne_notMore() {
        val h = hit(3, "Dune", 2021)
        assertEquals(h, GenreIndexer.pickHit("Dune", 2020, listOf(h)))
        assertNull(GenreIndexer.pickHit("Dune", 1984, listOf(h)))
    }

    @Test fun skipsOtherTitlesForTheMatchingOne() {
        val wrong = hit(4, "Dune: Part Two", 2024)
        val right = hit(5, "Dune", 2021)
        assertEquals(right, GenreIndexer.pickHit("Dune", null, listOf(wrong, right)))
    }

    @Test fun noMatchIsNullNotAGuess() {
        assertNull(GenreIndexer.pickHit("Film 45", 2010, listOf(hit(6, "Film 46", 2010))))
        assertNull(GenreIndexer.pickHit("   ", null, listOf(hit(7, "", null))))
    }
}
