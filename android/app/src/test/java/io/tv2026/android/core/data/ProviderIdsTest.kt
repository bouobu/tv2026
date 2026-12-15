package io.tv2026.android.core.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProviderIdsTest {
    @Test fun providerZero_keepsItsIds() {
        assertEquals(12345L, ProviderIds.global(0, 12345))
        assertEquals(0, ProviderIds.provider(12345))
        assertEquals("17", ProviderIds.category(0, "17"))
    }

    @Test fun otherProviders_roundTrip_andDontCollide() {
        val a = ProviderIds.global(1, 12345)
        val b = ProviderIds.global(2, 12345)
        assertTrue(a != b && a != 12345L)
        assertEquals(1, ProviderIds.provider(a))
        assertEquals(12345L, ProviderIds.remote(a))
        assertEquals(2, ProviderIds.provider(b))
        assertTrue(a in ProviderIds.first(1)..ProviderIds.last(1))
        assertFalse(a in ProviderIds.first(2)..ProviderIds.last(2))
        assertEquals("p1:17", ProviderIds.category(1, "17"))
    }

    @Test fun hugeRemoteIds_dontFit() {
        assertTrue(ProviderIds.fits(2_147_483_647L))
        assertFalse(ProviderIds.fits(1L shl 41))
        assertFalse(ProviderIds.fits(-1))
    }

    @Test fun categoryProvider_fromItsId() {
        assertEquals(0, ProviderIds.categoryProvider("17"))
        assertEquals(1, ProviderIds.categoryProvider(ProviderIds.category(1, "17")))
        assertEquals(12, ProviderIds.categoryProvider("p12:abc"))
        assertEquals(0, ProviderIds.categoryProvider("pas un préfixe"))
    }
}
