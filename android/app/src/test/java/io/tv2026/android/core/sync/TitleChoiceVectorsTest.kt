package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.data.TitleChoiceEntity
import io.tv2026.android.core.data.TitleChoiceStore
import io.tv2026.android.core.data.TitleChoices
import io.tv2026.android.core.db.CatalogKind
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The Android side of the versions last watched shared with the PC app
 * (`test/vectors/household-titlechoice.json` at the repository root; the PC side is
 * `test/main/household/titleChoices.test.ts`): the same texts, and the same merge of two
 * devices' choices — or the two would send theirs back and forth.
 */
class TitleChoiceVectorsTest {
    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val name = "test/vectors/household-titlechoice.json"
        val file = listOf("../../$name", name).map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun ids(shared: String) = object : Identities {
        override fun identity(provider: Int) = shared.takeIf { provider == 3 }
        override fun idOf(identity: String) = 3.takeIf { identity == shared }
    }

    private class Store : TitleChoiceStore {
        val rows = linkedMapOf<Pair<CatalogKind, Long>, TitleChoiceEntity>()
        override suspend fun rows(kind: CatalogKind, ids: List<Long>) = ids.mapNotNull { rows[kind to it] }
        override suspend fun upsert(row: TitleChoiceEntity) { rows[row.kind to row.copyId] = row }
        override suspend fun delete(kind: CatalogKind, id: Long) { rows.remove(kind to id) }
    }

    private fun source(store: Store, shared: String): TitleChoiceSource {
        val choices = TitleChoices(store)
        return TitleChoiceSource(
            all = { store.rows.values.toList() },
            put = { choices.synced(it) },
            delete = { kind, id -> choices.removed(kind, id) },
            ids = ids(shared),
        )
    }

    @Test fun choice_isWrittenAsThePcWritesIt_andReadBack() = runTest {
        val all = vectors.getValue("choices").jsonArray
        assertTrue(all.size >= 4)
        for (e in all) {
            val v = e.jsonObject
            fun text(name: String) = v.getValue(name).jsonPrimitive.contentOrNull
            fun number(name: String) = v.getValue(name).jsonPrimitive.long
            val kind = if (text("kind") == "movie") CatalogKind.VOD else CatalogKind.SERIES
            val row = TitleChoiceEntity(
                kind, ProviderIds.global(3, number("id")), text("subtitle"), text("audio"),
                number("updatedAt"), number("subtitleAt"), number("audioAt"),
            )
            val written = Store().apply { upsert(row) }
            assertEquals(
                mapOf(text("key") to text("text")),
                source(written, text("identity")!!).snapshot().mapValues { it.value.value },
            )
            val read = Store()
            assertTrue(source(read, text("identity")!!).apply(text("key")!!, text("text")))
            assertEquals(listOf(row), read.rows.values.toList())
        }
    }

    @Test fun twoDevicesChoices_areMergedAsThePcMergesThem() = runTest {
        val all = vectors.getValue("merges").jsonArray
        assertTrue(all.size >= 3)
        val shared = "a1b2c3d4e5f6a1b2c3d4e5f6"
        for (e in all) {
            fun text(name: String) = e.jsonObject.getValue(name).jsonPrimitive.content
            val source = source(Store(), shared)
            source.apply("V|$shared|5", text("here"))
            source.apply("V|$shared|5", text("remote"))
            assertEquals(text("merged"), source.snapshot().getValue("V|$shared|5").value)
        }
    }
}
