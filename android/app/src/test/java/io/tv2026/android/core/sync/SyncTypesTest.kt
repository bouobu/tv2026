package io.tv2026.android.core.sync

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncTypesTest {
    @Test fun everyKind_isInTheList() {
        // A kind left out would never make the others send what they skipped before (as the
        // favourite channels were, sent to a box whose version didn't know them yet).
        val consts = SyncTypes::class.java.declaredFields
            .filter { java.lang.reflect.Modifier.isStatic(it.modifiers) && it.type == String::class.java }
            .map { it.get(null) as String }
        assertTrue(consts.isNotEmpty())
        for (c in consts) assertTrue(c, c in SyncTypes.ALL)
    }

    @Test fun aKindSyncedNow_thatWasNotBefore_asksForEverythingAgain() {
        assertTrue("before any list was kept", SyncTypes.resendNeeded(null))
        assertTrue(SyncTypes.resendNeeded("mylist,progress,provider,setting,watched"))
        assertFalse(SyncTypes.resendNeeded(SyncTypes.signature()))
    }
}
