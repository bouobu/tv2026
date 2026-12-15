package io.tv2026.android.ui.settings

import io.tv2026.android.core.security.ProviderInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExpiryTextTest {
    private val now = 1_800_000_000_000L // ms
    private val day = 24 * 3600L

    @Test fun unlimited() = assertEquals("Abonnement : sans date de fin", expiryText(ProviderInfo.UNLIMITED, now))

    @Test fun farAway() = assertTrue(expiryText(now / 1000 + 100 * day, now).startsWith("Abonnement : jusqu'au "))

    @Test fun soon() {
        assertTrue(expiryText(now / 1000 + 5 * day + 60, now).startsWith("Abonnement : expire dans 5 jours ("))
        assertTrue(expiryText(now / 1000 + day + 60, now).startsWith("Abonnement : expire dans 1 jour ("))
        assertTrue(expiryText(now / 1000 + 3600, now).startsWith("Abonnement : expire aujourd'hui ("))
    }

    @Test fun past() = assertTrue(expiryText(now / 1000 - day, now).startsWith("Abonnement expiré le "))
}
