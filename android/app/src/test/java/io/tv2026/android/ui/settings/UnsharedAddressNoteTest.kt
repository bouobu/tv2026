package io.tv2026.android.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class UnsharedAddressNoteTest {
    private val good = "http://panel.example:8080"
    private val odd = "http://my_panel.example:8080"

    @Test fun nothingToSayOfAnAddressTheOthersRead() {
        assertEquals("", unsharedAddressNote(good, null))
        assertEquals("", unsharedAddressNote(good, odd))
        assertEquals("", unsharedAddressNote(good, good))
    }

    @Test fun aNewProviderIsToBeAddedByHandOnTheOthers() {
        assertTrue(unsharedAddressNote(odd, null).contains("ajoutez-y ce fournisseur à la main"))
        // Never shared: the others still don't have it.
        assertTrue(unsharedAddressNote(odd, odd).contains("ajoutez-y ce fournisseur à la main"))
    }

    @Test fun aProviderTheOthersHaveKeepsItsChangeHere() {
        val note = unsharedAddressNote(odd, good)
        assertTrue(note.contains("la modification reste sur cet appareil"))
        assertTrue(!note.contains("à la main"))
    }
}
