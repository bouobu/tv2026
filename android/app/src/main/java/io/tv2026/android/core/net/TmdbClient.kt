package io.tv2026.android.core.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

class TmdbException(val authFailed: Boolean, message: String) : Exception(message)

/**
 * TMDB lookups: the weekly trending lists, and the genres of the catalogue's titles.
 *
 * Privacy: the trending lists send nothing. The genre lookup sends a title's TMDB id, or
 * its clean title and year when the provider gives no id — never the provider's address,
 * account or category names. The key is never logged or put in exception messages.
 *
 * Accepts a v3 API key (sent as `api_key`) or a v4 read access token (a JWT,
 * sent as a Bearer header).
 */
class TmdbClient(
    private val key: String,
    private val baseUrl: String = "https://api.themoviedb.org/3",
    private val http: OkHttpClient = defaultHttp,
) {
    enum class Media(val path: String) { MOVIE("movie"), TV("tv") }

    /** One search result: enough to check it is the right title. */
    data class Hit(val id: Long, val title: String, val originalTitle: String, val year: Int?, val genreIds: List<Int>)

    private val isToken = key.startsWith("eyJ")

    /** TMDB ids of this week's trending titles, most trending first. */
    suspend fun trending(media: Media, pages: Int = 1): List<Long> = withContext(Dispatchers.IO) {
        val ids = LinkedHashSet<Long>()
        for (page in 1..pages) {
            val root = get("trending/${media.path}/week", mapOf("page" to page.toString()))
                ?: throw TmdbException(false, "TMDB a répondu HTTP 404.")
            val results = root["results"]?.jsonArray ?: break
            results.forEach { r -> r.jsonObject["id"]?.jsonPrimitive?.longOrNull?.let(ids::add) }
            val total = root["total_pages"]?.jsonPrimitive?.longOrNull ?: 1
            if (page >= total) break
        }
        ids.toList()
    }

    /** TMDB's genre names, in French: id → name. */
    suspend fun genreNames(media: Media): Map<Int, String> = withContext(Dispatchers.IO) {
        val root = get("genre/${media.path}/list", mapOf("language" to LANGUAGE)) ?: return@withContext emptyMap()
        root["genres"]?.jsonArray.orEmpty().mapNotNull { g ->
            val o = g.jsonObject
            val id = o["id"]?.jsonPrimitive?.intOrNull ?: return@mapNotNull null
            val name = o["name"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            id to name
        }.toMap()
    }

    /** Genre ids of one title; null when TMDB doesn't know this id. */
    suspend fun genresOf(media: Media, id: Long): List<Int>? = withContext(Dispatchers.IO) {
        val root = get("${media.path}/$id", mapOf("language" to LANGUAGE)) ?: return@withContext null
        root["genres"]?.jsonArray.orEmpty().mapNotNull { it.jsonObject["id"]?.jsonPrimitive?.intOrNull }
    }

    /** First page of a title search (most relevant first). */
    suspend fun search(media: Media, title: String, year: Int?): List<Hit> = withContext(Dispatchers.IO) {
        val params = buildMap {
            put("query", title)
            put("language", LANGUAGE)
            put("include_adult", "false")
            if (year != null) put(if (media == Media.MOVIE) "year" else "first_air_date_year", year.toString())
        }
        val root = get("search/${media.path}", params) ?: return@withContext emptyList()
        root["results"]?.jsonArray.orEmpty().mapNotNull { r ->
            val o = r.jsonObject
            val id = o["id"]?.jsonPrimitive?.longOrNull ?: return@mapNotNull null
            fun str(k: String) = o[k]?.jsonPrimitive?.contentOrNull.orEmpty()
            val (t, ot, date) = if (media == Media.MOVIE) Triple(str("title"), str("original_title"), str("release_date"))
                else Triple(str("name"), str("original_name"), str("first_air_date"))
            Hit(id, t, ot, date.take(4).toIntOrNull(), o["genre_ids"]?.jsonArray.orEmpty().mapNotNull { it.jsonPrimitive.intOrNull })
        }
    }

    /**
     * GET [path] as a JSON object; null on 404. Waits and retries when TMDB says
     * "too many requests" (429), up to [MAX_RETRIES] times.
     */
    private suspend fun get(path: String, params: Map<String, String>): JsonObject? {
        val url = "$baseUrl/$path".toHttpUrl().newBuilder()
            .apply { params.forEach { (k, v) -> addQueryParameter(k, v) } }
            .apply { if (!isToken) addQueryParameter("api_key", key) }
            .build()
        val req = Request.Builder().url(url).header("Accept", "application/json")
            .apply { if (isToken) header("Authorization", "Bearer $key") }
            .build()
        var attempt = 0
        while (true) {
            var waitSecs = 0L
            val body = try {
                http.newCall(req).execute().use { res ->
                    when {
                        res.code == 401 || res.code == 403 -> throw TmdbException(true, "Clé TMDB refusée.")
                        res.code == 404 -> return null
                        res.code == 429 && attempt < MAX_RETRIES -> {
                            waitSecs = res.header("Retry-After")?.toLongOrNull()?.coerceIn(1, 30) ?: 2
                            null
                        }
                        !res.isSuccessful -> throw TmdbException(false, "TMDB a répondu HTTP ${res.code}.")
                        else -> res.body?.string().orEmpty()
                    }
                }
            } catch (e: IOException) {
                throw TmdbException(false, "TMDB injoignable (${e.javaClass.simpleName}).")
            }
            if (body != null) {
                return runCatching { Json.parseToJsonElement(body).jsonObject }.getOrNull()
                    ?: throw TmdbException(false, "Réponse TMDB illisible.")
            }
            attempt++
            delay(waitSecs * 1000)
        }
    }

    private companion object {
        const val LANGUAGE = "fr-FR"
        const val MAX_RETRIES = 3
        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }
}
