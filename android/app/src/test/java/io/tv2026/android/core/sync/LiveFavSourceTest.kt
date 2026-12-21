package io.tv2026.android.core.sync

import io.tv2026.android.core.data.LiveFavoriteEntity
import io.tv2026.android.core.data.ProviderIds
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveFavSourceTest {
    private fun ids(local: Int) = object : Identities {
        override fun identity(provider: Int) = if (provider == local) "acc" else null
        override fun idOf(identity: String) = if (identity == "acc") local else null
    }

    @Test fun phoneToTv_positionKept_underTheTvsIds_andRemoval() = runBlocking {
        val phone = LiveFavSource(
            all = { listOf(LiveFavoriteEntity(ProviderIds.global(2, 9), position = 3, addedAt = 50)) },
            put = { _, _, _ -> }, delete = { }, ids = ids(2),
        )
        val snap = phone.snapshot()
        assertEquals(setOf("acc|9"), snap.keys)

        val got = mutableListOf<String>()
        val tv = LiveFavSource(all = { emptyList() }, put = { id, pos, at -> got += "$id $pos $at" }, delete = { got += "del $it" }, ids = ids(0))
        assertTrue(tv.apply("acc|9", snap.values.single().value))
        assertTrue(tv.apply("acc|9", null))
        assertEquals(listOf("9 3 50", "del 9"), got)
        assertFalse("provider not here", tv.apply("other|1", snap.values.single().value))
        assertFalse("malformed", tv.apply("acc", snap.values.single().value))
    }

    @Test fun aMove_changesTheRecord() = runBlocking {
        var pos = 1
        val src = LiveFavSource(all = { listOf(LiveFavoriteEntity(5, pos, 50)) }, put = { _, _, _ -> }, delete = { }, ids = ids(0))
        val before = src.snapshot().values.single().value
        pos = 2
        assertTrue(before != src.snapshot().values.single().value)
    }
}
