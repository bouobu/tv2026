package io.tv2026.android.core.db

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/**
 * The bulk insert lists its columns by hand: they must stay exactly Room's columns, in order,
 * or a refresh would leave a new column at its default (or shift values).
 */
class BulkInsertColumnsTest {
    private fun roomColumns(table: String): List<String> {
        val dir = File("schemas/io.tv2026.android.core.db.AppDatabase")
        val latest = dir.listFiles()!!.maxBy { it.nameWithoutExtension.toInt() }
        val db = Json.parseToJsonElement(latest.readText()).jsonObject["database"]!!.jsonObject
        val entity = db["entities"]!!.jsonArray.map { it.jsonObject }.first { it["tableName"]!!.jsonPrimitive.content == table }
        return entity["fields"]!!.jsonArray.map { it.jsonObject["columnName"]!!.jsonPrimitive.content }
    }

    @Test fun vodColumnsMatchTheSchema() = assertEquals(roomColumns("vod_streams"), CatalogDao.VOD_COLUMNS)
    @Test fun seriesColumnsMatchTheSchema() = assertEquals(roomColumns("series"), CatalogDao.SERIES_COLUMNS)
    @Test fun liveColumnsMatchTheSchema() = assertEquals(roomColumns("live_streams"), CatalogDao.LIVE_COLUMNS)
    // The id is left to SQLite (autoincrement).
    @Test fun guideStagingColumnsMatchTheSchema() =
        assertEquals(roomColumns("epg_staging") - "id", io.tv2026.android.core.epg.GuideDao.STAGING_COLUMNS)
}
