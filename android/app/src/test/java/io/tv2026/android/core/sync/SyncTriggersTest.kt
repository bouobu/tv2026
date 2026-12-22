package io.tv2026.android.core.sync

import org.junit.Assert.assertTrue
import org.junit.Test

class SyncTriggersTest {
    @Test fun favouriteChannelsAndReminders_sentAsSoonAsTheyChange() {
        // Without them, a favourite or a reminder waited for the 5-minute check (lost if the
        // app was closed before).
        for (t in listOf("progress", "watched", "my_list", "live_favorites", "reminders")) {
            assertTrue(t, t in CHANGE_TABLES)
        }
    }
}
