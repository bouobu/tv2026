package io.tv2026.android.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class UnsharedAddressNoteTest {
    private val good = "http://panel.example:8080"
    private val odd = "http://my_panel.example:8080"

    @Test fun nothingToSayOfAnAddressTheOthersRead() {
        assertEquals("", unsharedAddressNote(good, held = false))
        assertEquals("", unsharedAddressNote(good, held = true))
    }

    @Test fun aProviderTheOthersDoNotHaveIsToBeAddedByHand() {
        // New, or never shared: the others still don't have it.
        assertTrue(unsharedAddressNote(odd, held = false).contains("ajoutez-y ce fournisseur à la main"))
    }

    @Test fun aProviderTheOthersHaveKeepsItsChangeHere() {
        val note = unsharedAddressNote(odd, held = true)
        assertTrue(note.contains("la modification reste sur cet appareil"))
        assertTrue(!note.contains("à la main"))
    }

    /**
     * Edited once to an address the others can't read, then again (the password, say): the
     * address it had before is now the unreadable one, and the household still has it.
     * Telling the person to add it by hand would make a second copy on the other devices.
     */
    @Test fun aSecondEditOfAProviderTheOthersHaveStillSaysTheyKeepIt() {
        var address = good
        val held = true // the household's record is not touched by either edit
        for (edit in 1..2) {
            address = odd
            val note = unsharedAddressNote(address, held)
            assertTrue("edit $edit", note.contains("ils gardent ce fournisseur tel qu’ils l’ont"))
            assertTrue("edit $edit", !note.contains("à la main"))
        }
    }
}
