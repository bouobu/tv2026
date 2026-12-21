package io.tv2026.android.ui.common

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TvChipRowTest {
    @Test fun selectionMovesToAnotherChip_stillKnownAsShown() {
        val row = TvChipRow()
        row.selectedEntered()           // "Tout" selected
        row.selectedEntered()           // "Favoris" picked: its effect runs first…
        row.selectedLeft()              // …then "Tout"'s is disposed
        assertTrue(row.selectedShown)
        row.selectedLeft()
        assertFalse(row.selectedShown)
    }
}
