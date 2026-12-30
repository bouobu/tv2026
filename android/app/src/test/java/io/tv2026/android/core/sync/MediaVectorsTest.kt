package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.db.MediaKind
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The Android side of the resume points and "Vu" marks shared with the PC app
 * (`test/vectors/household-media.json` at the repository root; the PC side is
 * `test/main/household/media.test.ts`). The PC writes these records with code of its own:
 * a text that differs by one character would be sent back and forth as a change.
 */
class MediaVectorsTest {
    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val name = "test/vectors/household-media.json"
        val file = listOf("../../$name", name).map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun JsonObject.long(name: String) = getValue(name).jsonPrimitive.long
    private fun JsonObject.textOrNull(name: String) = getValue(name).takeIf { it !is JsonNull }?.jsonPrimitive?.content

    @Test fun key_isTheOneThePcWrites_andIsReadBack() {
        val all = vectors.getValue("keys").jsonArray
        assertTrue(all.size >= 3)
        for (e in all) {
            val v = e.jsonObject
            val identity = v.text("identity")
            val ids = object : Identities {
                override fun identity(provider: Int) = identity.takeIf { provider == 3 }
                override fun idOf(identity: String) = 3.takeIf { identity == v.text("identity") }
            }
            val kind = if (v.text("kind") == "M") MediaKind.MOVIE else MediaKind.EPISODE
            val id = ProviderIds.global(3, v.long("id"))
            assertEquals(v.text("key"), MediaKeys.of(kind, id, ids))
            assertEquals(kind to id, MediaKeys.parse(v.text("key"), ids))
        }
    }

    @Test fun progress_isWrittenAsThePcWritesIt_andReadBack() {
        val all = vectors.getValue("progress").jsonArray
        assertTrue(all.size >= 4)
        for (e in all) {
            val v = e.jsonObject
            val value = ProgressSource.Value(
                v.long("pos"), v.long("dur"), v.text("title"), v.long("at"), v.text("ext"),
                v.textOrNull("sub"), v.textOrNull("parent"), v.textOrNull("image"), v.getValue("fin").jsonPrimitive.boolean,
            )
            assertEquals(v.text("text"), SyncJson.encodeToString(ProgressSource.Value.serializer(), value))
            assertEquals(value, SyncJson.decodeFromString(ProgressSource.Value.serializer(), v.text("text")))
        }
    }

    @Test fun watched_isWrittenAsThePcWritesIt_andReadBack() {
        val all = vectors.getValue("watched").jsonArray
        assertTrue(all.size >= 2)
        for (e in all) {
            val v = e.jsonObject
            val value = WatchedSource.Value(v.long("at"), v.textOrNull("parent"))
            assertEquals(v.text("text"), SyncJson.encodeToString(WatchedSource.Value.serializer(), value))
            assertEquals(value, SyncJson.decodeFromString(WatchedSource.Value.serializer(), v.text("text")))
        }
    }
}
