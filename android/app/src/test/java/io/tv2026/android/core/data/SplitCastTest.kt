package io.tv2026.android.core.data

import org.junit.Assert.assertEquals
import org.junit.Test

class SplitCastTest {
    @Test fun splitsTrimsAndDeduplicates() {
        val a = CastRepository.splitCast(" Amy Adams, Jeremy Renner ,Amy Adams; Forest Whitaker / ")
        assertEquals(listOf("Amy Adams", "Jeremy Renner", "Forest Whitaker"), a.map { it.name })
        assertEquals(null, a.first().id)
    }

    @Test fun emptyOrNull_isNoActor() {
        assertEquals(0, CastRepository.splitCast(null).size)
        assertEquals(0, CastRepository.splitCast(" , ").size)
    }
}
