package io.tv2026.android.core.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ChannelRingTest {
    private val ring = ChannelRing(listOf(10L, 20L, 30L))

    @Test fun nextAndPrevious_wrapAround() {
        assertEquals(20L, ring.step(10, +1))
        assertEquals(10L, ring.step(30, +1))
        assertEquals(30L, ring.step(10, -1))
    }

    @Test fun channelNotInTheList_startsAtAnEnd() {
        assertEquals(10L, ring.step(99, +1))
        assertEquals(30L, ring.step(99, -1))
    }

    @Test fun nothingToZapTo() {
        assertNull(ChannelRing(emptyList()).step(10, +1))
        assertNull(ChannelRing(listOf(10L)).step(10, +1))
    }
}
