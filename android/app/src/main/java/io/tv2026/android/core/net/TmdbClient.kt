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
 * Privacy: the trending lists send nothing. The genre and cast lookups send a title's TMDB
 * id, or its clean title and year when the provider gives no id; the actor pages send an
 * actor's TMDB id or name — never the provider's address, account or category names.
 * Actor photos are loaded from TMDB's image server. The key is never logged or put in
 * exception messages.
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

    /** An actor: [photo] is a full image URL, or null when TMDB has none. */
    data class Person(val id: Long, val name: String, val character: String?, val photo: String?)

    /** What a person played in, as TMDB ids. */
    data class Filmography(val movies: List<Long>, val shows: List<Long>)

    /**
     * Main cast of one title, in billing order (series: all seasons, most episodes first);
     * null when TMDB doesn't know this id.
     */
    suspend fun cast(media: Media, id: Long, max: Int = MAX_CAST): List<Person>? = withContext(Dispatchers.IO) {
        val path = if (media == Media.MOVIE) "movie/$id/credits" else "tv/$id/aggregate_credits"
        val root = get(path, mapOf("language" to LANGUAGE)) ?: return@withContext null
        root["cast"]?.jsonArray.orEmpty().mapNotNull { c ->
            val o = c.jsonObject
            val pid = o["id"]?.jsonPrimitive?.longOrNull ?: return@mapNotNull null
            val name = o["name"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val role = o["character"]?.jsonPrimitive?.contentOrNull
                ?: o["roles"]?.jsonArray?.firstOrNull()?.jsonObject?.get("character")?.jsonPrimitive?.contentOrNull
            Person(pid, name, role?.takeIf { it.isNotBlank() }, photoUrl(o))
        }.distinctBy { it.id }.take(max)
    }

    /** The best match for an actor's name (the provider's cast list has names only). */
    suspend fun findPerson(name: String): Person? = searchPeople(name, actorsOnly = false).firstOrNull()

    /**
     * People whose name matches [query], most popular first. [actorsOnly]: leaves out those
     * known for other work (directors…), whose page would list nothing.
     */
    suspend fun searchPeople(query: String, actorsOnly: Boolean = true, max: Int = 12): List<Person> = withContext(Dispatchers.IO) {
        val root = get("search/person", mapOf("query" to query, "language" to LANGUAGE, "include_adult" to "false"))
            ?: return@withContext emptyList()
        root["results"]?.jsonArray.orEmpty().mapNotNull { r ->
            val o = r.jsonObject
            val id = o["id"]?.jsonPrimitive?.longOrNull ?: return@mapNotNull null
            val name = o["name"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val dept = o["known_for_department"]?.jsonPrimitive?.contentOrNull
            if (actorsOnly && dept != null && dept != "Acting") return@mapNotNull null
            Person(id, name, null, photoUrl(o))
        }.take(max)
    }

    /** Films and series a person acted in; null when TMDB doesn't know this id. */
    suspend fun filmography(personId: Long): Filmography? = withContext(Dispatchers.IO) {
        val root = get("person/$personId/combined_credits", mapOf("language" to LANGUAGE)) ?: return@withContext null
        val movies = LinkedHashSet<Long>()
        val shows = LinkedHashSet<Long>()
        root["cast"]?.jsonArray.orEmpty().forEach { c ->
            val o = c.jsonObject
            val id = o["id"]?.jsonPrimitive?.longOrNull ?: return@forEach
            when (o["media_type"]?.jsonPrimitive?.contentOrNull) {
                "movie" -> movies += id
                "tv" -> shows += id
            }
        }
        Filmography(movies.toList(), shows.toList())
    }

    /**
     * Titles "in the same spirit" as [id], as TMDB ids in TMDB's order: its recommendations
     * ([similar] false) or the titles similar to it (true). Empty when TMDB doesn't know it.
     */
    suspend fun related(media: Media, id: Long, similar: Boolean = false, page: Int = 1): List<Long> = withContext(Dispatchers.IO) {
        val path = (if (media == Media.MOVIE) "movie" else "tv") + "/$id/" + (if (similar) "similar" else "recommendations")
        val root = get(path, mapOf("language" to LANGUAGE, "page" to page.toString())) ?: return@withContext emptyList()
        root["results"]?.jsonArray.orEmpty().mapNotNull { it.jsonObject["id"]?.jsonPrimitive?.longOrNull }
    }

    /** Episode summaries of one season: episode number → summary (French; empty ones left out). */
    suspend fun seasonOverviews(tvId: Long, season: Int): Map<Int, String> = withContext(Dispatchers.IO) {
        val root = get("tv/$tvId/season/$season", mapOf("language" to LANGUAGE)) ?: return@withContext emptyMap()
        root["episodes"]?.jsonArray.orEmpty().mapNotNull { e ->
            val o = e.jsonObject
            val n = o["episode_number"]?.jsonPrimitive?.intOrNull ?: return@mapNotNull null
            val text = o["overview"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            n to text
        }.toMap()
    }

    private fun photoUrl(o: JsonObject): String? =
        o["profile_path"]?.jsonPrimitive?.contentOrNull?.takeIf { it.startsWith("/") }?.let { "$IMAGE_BASE$it" }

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
        const val MAX_CAST = 20
        /** Actor photos, 185 px wide: enough for a round thumbnail on a TV. */
        const val IMAGE_BASE = "https://image.tmdb.org/t/p/w185"
        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            // The key is in the URL: never follow a redirect to another scheme.
            .followSslRedirects(false)
            .build()
    }
}
