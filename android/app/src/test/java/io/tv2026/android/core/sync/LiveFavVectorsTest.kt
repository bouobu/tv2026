package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.data.LiveFavoriteEntity
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The Android side of the favourite channels shared with the PC app
 * (`test/vectors/household-livefav.json` at the repository root; the PC side is
 * `test/main/household/liveFavourites.test.ts`). The PC writes these records with code of
 * its own: a text that differs by one character would be sent back and forth as a change.
 */
class LiveFavVectorsTest {
    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val name = "test/vectors/household-livefav.json"
        val file = listOf("../../$name", name).map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    @Test fun favourite_isWrittenAsThePcWritesIt_andReadBack() = runTest {
        val all = vectors.getValue("favourites").jsonArray
        assertTrue(all.size >= 3)
        for (e in all) {
            val v = e.jsonObject
            val identity = v.getValue("identity").jsonPrimitive.content
            val key = v.getValue("key").jsonPrimitive.content
            val text = v.getValue("text").jsonPrimitive.content
            val id = ProviderIds.global(3, v.getValue("id").jsonPrimitive.long)
            val pos = v.getValue("pos").jsonPrimitive.int
            val at = v.getValue("at").jsonPrimitive.long
            val ids = object : Identities {
                override fun identity(provider: Int) = identity.takeIf { provider == 3 }
                override fun idOf(identity: String) = 3.takeIf { identity == v.getValue("identity").jsonPrimitive.content }
            }
            val got = mutableListOf<Triple<Long, Int, Long>>()
            val source = LiveFavSource(
                all = { listOf(LiveFavoriteEntity(streamId = id, position = pos, addedAt = at)) },
                put = { stream, position, added -> got += Triple(stream, position, added) },
                delete = {},
                ids = ids,
            )
            // Written by Android: the key and the text the PC computes.
            assertEquals(mapOf(key to text), source.snapshot().mapValues { it.value.value })
            // Written by the PC: read by Android as the same favourite.
            assertTrue(source.apply(key, text))
            assertEquals(listOf(Triple(id, pos, at)), got)
        }
    }
}
