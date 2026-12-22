package io.tv2026.android.core.data

import io.tv2026.android.core.db.CatalogKind
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TitleChoicesTest {
    private class Store : TitleChoiceStore {
        val rows = mutableMapOf<Pair<CatalogKind, Long>, TitleChoiceEntity>()
        override suspend fun rows(kind: CatalogKind, ids: List<Long>) = ids.mapNotNull { rows[kind to it] }
        override suspend fun upsert(row: TitleChoiceEntity) { rows[row.kind to row.copyId] = row }
    }
    private var t = 0L
    private val store = Store()
    private val choices = TitleChoices(store) { ++t }
    private val S = CatalogKind.SERIES

    @Test fun played_thenSubtitle_remembered() = runBlocking {
        choices.played(S, 10, listOf(10, 11))
        choices.setSubtitle(S, 10, "fr")
        assertEquals("fr", choices.of(S, listOf(10, 11))?.subtitle)
        assertNull(choices.of(S, listOf(10, 11))?.audio)
    }

    @Test fun latestOf_newestCopy() = runBlocking {
        choices.played(S, 10, listOf(10, 11))
        choices.played(S, 11, listOf(10, 11))
        assertEquals(11L, choices.latestOf(S, listOf(10, 11)))
    }

    @Test fun latestOf_ignoresCopiesNotListed() = runBlocking {
        choices.played(S, 12, listOf(12))
        // 12 left the catalogue: the page lists only 10 and 11.
        assertNull(choices.latestOf(S, listOf(10, 11)))
    }

    @Test fun played_newCopy_keepsLanguages() = runBlocking {
        choices.played(S, 10, listOf(10, 11))
        choices.setSubtitle(S, 10, "fr")
        choices.setAudio(S, 10, "en")
        choices.played(S, 11, listOf(10, 11))
        val c = choices.of(S, listOf(10, 11))!!
        assertEquals(11L, c.copyId); assertEquals("fr", c.subtitle); assertEquals("en", c.audio)
    }
}
