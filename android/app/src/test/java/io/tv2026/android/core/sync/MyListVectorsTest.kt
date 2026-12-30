package io.tv2026.android.core.sync

import io.tv2026.android.core.data.MyListEntity
import io.tv2026.android.core.data.ProviderIds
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
 * The Android side of "Ma liste" shared with the PC app (`test/vectors/household-mylist.json`
 * at the repository root; the PC side is `test/main/household/myList.test.ts`). The PC writes
 * these records with code of its own: a text that differs by one character would be sent back
 * and forth as a change.
 */
class MyListVectorsTest {
    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val name = "test/vectors/household-mylist.json"
        val file = listOf("../../$name", name).map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    @Test fun title_isWrittenAsThePcWritesIt_andReadBack() = runTest {
        val all = vectors.getValue("titles").jsonArray
        assertTrue(all.size >= 3)
        for (e in all) {
            val v = e.jsonObject
            fun text(name: String) = v.getValue(name).jsonPrimitive.content
            val shared = text("identity")
            val kind = if (text("kind") == "movie") CatalogKind.VOD else CatalogKind.SERIES
            val id = ProviderIds.global(3, v.getValue("id").jsonPrimitive.long)
            val entry = MyListEntity(
                kind, id, text("title"), v.getValue("image").jsonPrimitive.contentOrNull, "", v.getValue("at").jsonPrimitive.long,
            )
            val ids = object : Identities {
                override fun identity(provider: Int) = shared.takeIf { provider == 3 }
                override fun idOf(identity: String) = 3.takeIf { identity == shared }
            }
            val got = mutableListOf<MyListEntity>()
            val source = MyListSource(
                all = { listOf(entry) },
                put = { k, i, title, image, at -> got += MyListEntity(k, i, title, image, "", at) },
                delete = { _, _ -> },
                ids = ids,
            )
            // Written by Android: the key and the text the PC computes.
            assertEquals(mapOf(text("key") to text("text")), source.snapshot().mapValues { it.value.value })
            // Written by the PC: read by Android as the same title.
            assertTrue(source.apply(text("key"), text("text")))
            assertEquals(listOf(entry), got)
        }
    }
}
