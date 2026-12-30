package io.tv2026.android.core.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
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
 * The PC app groups the copies of a film with a port of [Versions] (`src/shared/versions.ts`).
 * `test/vectors/versions.json`, at the repository root, holds what that port computes for a
 * list of titles: this checks the code here gives the same, so both apps show the same
 * title, label and group for the same catalogue.
 */
class VersionsVectorsTest {
    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val name = "test/vectors/versions.json"
        val file = listOf("../../$name", name).map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun JsonObject.textOrNull(name: String) = getValue(name).takeIf { it !is JsonNull }?.jsonPrimitive?.content
    private fun JsonObject.intOrNull(name: String) = getValue(name).takeIf { it !is JsonNull }?.jsonPrimitive?.int
    private fun JsonObject.texts(name: String) = getValue(name).jsonArray.map { it.jsonPrimitive.content }

    @Test fun titles_areReadAsThePcReadsThem() {
        val all = vectors.getValue("titles").jsonArray
        assertTrue(all.size >= 60)
        for (e in all) {
            val v = e.jsonObject
            val name = v.text("name")
            val p = Versions.parse(name, v.intOrNull("year"), v.textOrNull("category"))
            val want = v.getValue("parsed").jsonObject
            assertEquals(name, want.text("base"), p.base)
            assertEquals(name, want.intOrNull("year"), p.year)
            assertEquals(name, want.texts("langs"), p.langs)
            assertEquals(name, want.textOrNull("quality"), p.quality)
            assertEquals(name, want.texts("extras"), p.extras)
            assertEquals(name, want.textOrNull("loose"), p.loose)
            assertEquals(name, v.getValue("rank").jsonPrimitive.int, Versions.rank(p))
            assertEquals(name, v.text("label"), Versions.label(p))
            assertEquals(name, v.text("title"), SearchText.normalize(p.base))
        }
    }

    @Test fun copies_areGroupedAsThePcGroupsThem() {
        val all = vectors.getValue("groups").jsonArray
        assertTrue(all.size >= 12)
        for ((n, e) in all.withIndex()) {
            val g = e.jsonObject
            val id = { o: JsonObject -> ProviderIds.global(o.getValue("provider").jsonPrimitive.int, o.getValue("id").jsonPrimitive.long) }
            val items = g.getValue("items").jsonArray.map { it.jsonObject }.map {
                Versions.Input(id(it), it.text("name"), it.intOrNull("year"), it.textOrNull("categoryName"),
                    it.getValue("tmdbId").takeIf { t -> t !is JsonNull }?.jsonPrimitive?.long)
            }
            val want = g.getValue("out").jsonArray.map { it.jsonObject }.map {
                Versions.Output(id(it), it.text("groupKey"), it.text("displayName"), it.text("label"),
                    it.getValue("rank").jsonPrimitive.int, it.getValue("count").jsonPrimitive.int, it.getValue("primary").jsonPrimitive.boolean)
            }
            assertEquals("group $n", want, Versions.group(items, g.getValue("main").jsonPrimitive.int))
        }
    }
}
