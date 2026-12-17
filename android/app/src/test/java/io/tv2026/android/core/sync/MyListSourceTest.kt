package io.tv2026.android.core.sync

import io.tv2026.android.core.data.MyListEntity
import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.db.CatalogKind
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MyListSourceTest {
    private fun ids(local: Int) = object : Identities {
        override fun identity(provider: Int) = if (provider == local) "acc" else null
        override fun idOf(identity: String) = if (identity == "acc") local else null
    }

    @Test fun phoneToTv_underTheTvsIds_andRemoval() = runBlocking {
        val phone = MyListSource(
            all = { listOf(MyListEntity(CatalogKind.SERIES, ProviderIds.global(2, 9), "Série", "img", "g", 50)) },
            put = { _, _, _, _, _ -> }, delete = { _, _ -> }, ids = ids(2),
        )
        val snap = phone.snapshot()
        assertEquals(setOf("S|acc|9"), snap.keys)

        val got = mutableListOf<String>()
        val tv = MyListSource(
            all = { emptyList() },
            put = { kind, id, title, image, at -> got += "$kind $id $title $image $at" },
            delete = { kind, id -> got += "del $kind $id" }, ids = ids(0),
        )
        assertTrue(tv.apply("S|acc|9", snap.values.single().value))
        assertTrue(tv.apply("S|acc|9", null))
        assertEquals(listOf("SERIES 9 Série img 50", "del SERIES 9"), got)
        assertFalse("provider not here", tv.apply("V|other|1", snap.values.single().value))
    }
}
