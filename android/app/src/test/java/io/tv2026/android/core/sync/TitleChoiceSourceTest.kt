package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.data.TitleChoiceEntity
import io.tv2026.android.core.db.CatalogKind
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TitleChoiceSourceTest {
    private fun ids(local: Int) = object : Identities {
        override fun identity(provider: Int) = if (provider == local) "acc" else null
        override fun idOf(identity: String) = if (identity == "acc") local else null
    }

    @Test fun phoneToTv_sameCopyAndLanguages_andRemoval() = runBlocking {
        val phone = TitleChoiceSource(
            all = { listOf(TitleChoiceEntity(CatalogKind.SERIES, ProviderIds.global(3, 712), "fr", null, 50, subtitleAt = 40, audioAt = 0)) },
            put = { }, delete = { _, _ -> }, ids = ids(3),
        )
        val snap = phone.snapshot()
        assertEquals(setOf("S|acc|712"), snap.keys)

        val got = mutableListOf<Any>()
        val tv = TitleChoiceSource(all = { emptyList() }, put = { got += it }, delete = { k, id -> got += "del $k $id" }, ids = ids(1))
        assertTrue(tv.apply("S|acc|712", snap.values.single().value))
        assertTrue(tv.apply("S|acc|712", null))
        assertEquals(listOf<Any>(TitleChoiceEntity(CatalogKind.SERIES, ProviderIds.global(1, 712), "fr", null, 50, subtitleAt = 40, audioAt = 0), "del SERIES ${ProviderIds.global(1, 712)}"), got)
    }

    @Test fun source_unknownProvider_notApplied() = runBlocking {
        val tv = TitleChoiceSource(all = { emptyList() }, put = { }, delete = { _, _ -> }, ids = ids(1))
        assertFalse(tv.apply("V|other|5", """{"sub":"fr","at":1}"""))
        assertFalse(tv.apply("X|acc|5", """{"sub":"fr","at":1}"""))
    }
}
