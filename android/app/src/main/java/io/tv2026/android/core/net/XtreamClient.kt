package io.tv2026.android.core.net

import io.tv2026.android.core.model.AccountInfo
import io.tv2026.android.core.model.AccountStatus
import io.tv2026.android.core.model.Category
import io.tv2026.android.core.model.EpgEntry
import io.tv2026.android.core.model.Episode
import io.tv2026.android.core.model.LiveStream
import io.tv2026.android.core.model.Season
import io.tv2026.android.core.model.SeriesInfo
import io.tv2026.android.core.model.SeriesStream
import io.tv2026.android.core.model.VodInfo
import io.tv2026.android.core.model.VodStream
import io.tv2026.android.core.model.XtreamCredentials
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.DecodeSequenceMode
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeToSequence
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.URLEncoder
import java.util.Base64
import java.util.concurrent.TimeUnit

/**
 * Typed client for the Xtream Codes `player_api.php` API — Kotlin port of
 * `src/main/xtream/XtreamClient.ts`. Same provider quirks:
 *
 *  - numbers often sent as strings → coerced (see JsonCoerce.kt);
 *  - `auth: 0` with HTTP 200 → AUTH_FAILED; HTTP 401/403/512 → AUTH_FAILED;
 *  - `container_extension` varies per item → always read per stream;
 *  - the media endpoints (`/movie/…`, `/series/…`, `/live/…`) answer 302 → a
 *    short-lived signed URL. build*Url() return only the stable unsigned URL;
 *    callers follow redirects, never cache the resolved URL, and hold the
 *    ConnectionLock while the media connection is open.
 *
 * This client only issues metadata requests; it never opens a media endpoint.
 * Credentials are never logged: [maskUrl] redacts them.
 */
class XtreamClient(
    creds: XtreamCredentials,
    private val http: OkHttpClient = defaultHttpClient(),
) {
    private val username: String
    private val password: String
    private val baseUrl: String

    init {
        if (creds.baseUrl.isBlank() || creds.username.isBlank() || creds.password.isBlank()) {
            throw XtreamException(XtreamErrorKind.NO_CREDENTIALS, "Missing Xtream credentials.")
        }
        username = creds.username
        password = creds.password
        baseUrl = creds.baseUrl.trim().trimEnd('/')
    }

    // ---------------------------------------------------------------- transport

    /** Issues the request and maps transport / HTTP-status failures. Caller closes the response. */
    private fun execute(url: String): Response {
        val request = Request.Builder()
            .url(url)
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json")
            .build()
        val res = try {
            http.newCall(request).execute()
        } catch (e: IOException) {
            throw XtreamException(
                XtreamErrorKind.NETWORK_ERROR,
                "Could not reach the IPTV provider. Check your connection and base URL.",
                "${e.javaClass.simpleName}: ${e.message} @ ${maskUrl(url)}",
            )
        }
        val code = res.code
        if (code !in 200..299) {
            res.close()
            // This panel answers HTTP 512 (empty body) for invalid credentials.
            val isAuth = code == 401 || code == 403 || code == 512
            throw XtreamException(
                if (isAuth) XtreamErrorKind.AUTH_FAILED else XtreamErrorKind.NETWORK_ERROR,
                if (isAuth) "Authentication failed (invalid username or password)."
                else "Provider returned HTTP $code.",
                "${maskUrl(url)} -> $code",
            )
        }
        return res
    }

    private fun interrupted(e: IOException, url: String) = XtreamException(
        XtreamErrorKind.NETWORK_ERROR,
        "Connection to the IPTV provider was interrupted.",
        "${e.javaClass.simpleName}: ${e.message} @ ${maskUrl(url)}",
    )

    /** Small responses only (account, one item's detail, one channel's EPG). */
    private suspend fun apiGet(params: Map<String, String> = emptyMap()): JsonElement =
        withContext(Dispatchers.IO) {
            val url = buildApiUrl(params)
            execute(url).use { res ->
                val text = try {
                    res.body?.string().orEmpty()
                } catch (e: IOException) {
                    throw interrupted(e, url)
                }
                val trimmed = text.trim()
                if (trimmed.isEmpty() || trimmed.equals("false", true) || trimmed.equals("null", true)) {
                    throw XtreamException(XtreamErrorKind.MALFORMED, "Provider returned an empty response.")
                }
                try {
                    JSON.parseToJsonElement(trimmed)
                } catch (e: Exception) {
                    throw XtreamException(
                        XtreamErrorKind.MALFORMED,
                        "Provider returned a malformed (non-JSON) response.",
                        "body starts with: ${trimmed.take(80)}",
                    )
                }
            }
        }

    private fun buildApiUrl(params: Map<String, String>): String {
        val base = "$baseUrl/player_api.php".toHttpUrlOrNull()
            ?: throw XtreamException(XtreamErrorKind.NETWORK_ERROR, "Invalid provider URL.")
        val b = base.newBuilder()
            .addQueryParameter("username", username)
            .addQueryParameter("password", password)
        for ((k, v) in params) b.addQueryParameter(k, v)
        return b.build().toString()
    }

    /**
     * Array endpoints (categories, full catalogue lists). The body is decoded as a
     * stream, one element at a time, and mapped straight away: a whole-catalogue
     * response is tens of MB of JSON, and building it as one String plus a
     * JsonElement tree exhausts the app heap (OutOfMemoryError on refresh).
     */
    @OptIn(ExperimentalSerializationApi::class)
    private suspend fun <T : Any> apiGetList(
        action: String,
        extra: Map<String, String> = emptyMap(),
        map: (JsonObject) -> T?,
    ): List<T> = withContext(Dispatchers.IO) {
        val url = buildApiUrl(mapOf("action" to action) + extra)
        execute(url).use { res ->
            val body = res.body
                ?: throw XtreamException(XtreamErrorKind.MALFORMED, "Provider returned an empty response.")
            try {
                JSON.decodeToSequence(body.byteStream(), JsonElement.serializer(), DecodeSequenceMode.ARRAY_WRAPPED)
                    .mapNotNull { it.asObjectOrNull()?.let(map) }
                    .toList()
            } catch (e: IOException) {
                throw interrupted(e, url)
            } catch (e: SerializationException) {
                throw XtreamException(
                    XtreamErrorKind.MALFORMED,
                    "$action did not return an array.",
                    e.message?.take(120),
                )
            }
        }
    }

    // ---------------------------------------------------------------- account

    suspend fun getAccountInfo(): AccountInfo {
        val raw = apiGet() as? JsonObject
            ?: throw XtreamException(XtreamErrorKind.MALFORMED, "Account response is not an object.")
        val ui = raw.obj("user_info")
            ?: throw XtreamException(XtreamErrorKind.MALFORMED, "Account response missing user_info.")
        val auth = ui.int("auth")
        if (auth == 0) {
            throw XtreamException(XtreamErrorKind.AUTH_FAILED, "Authentication failed (invalid username or password).")
        }
        val si = raw.obj("server_info") ?: JsonObject(emptyMap())
        return AccountInfo(
            username = ui.str("username"),
            auth = auth ?: 0,
            status = parseStatus(ui.rawStr("status")),
            expiresAt = ui.long("exp_date"),
            maxConnections = ui.int("max_connections"),
            activeConnections = ui.int("active_cons"),
            isTrial = if (ui["is_trial"] == null) null else ui.int("is_trial") == 1,
            serverUrl = si.str("url"),
            serverTimezone = si.str("timezone"),
            serverTimestampNow = si.long("timestamp_now"),
        )
    }

    // ---------------------------------------------------------------- VOD

    suspend fun getVodCategories(): List<Category> =
        apiGetList("get_vod_categories", map = ::mapCategory)

    /**
     * Without a category this returns the whole catalogue (~26k items) in one
     * response: the caller batch-inserts it into Room, never hands it to the UI.
     */
    suspend fun getVodStreams(categoryId: String? = null): List<VodStream> =
        apiGetList("get_vod_streams", categoryParam(categoryId)) { mapStream(it, categoryId) }

    suspend fun getVodInfo(vodId: Long): VodInfo {
        val raw = apiGet(mapOf("action" to "get_vod_info", "vod_id" to vodId.toString())) as? JsonObject
        val info = raw?.obj("info")
        val movie = raw?.obj("movie_data")
        // Provider returns {info:[], movie_data:null} or {} for unknown ids.
        if (raw == null || info == null || movie == null) {
            throw XtreamException(XtreamErrorKind.NOT_FOUND, "No movie detail found for id $vodId.")
        }
        return mapInfo(vodId, info, movie)
    }

    // ---------------------------------------------------------------- series

    suspend fun getSeriesCategories(): List<Category> =
        apiGetList("get_series_categories", map = ::mapCategory)

    suspend fun getSeries(categoryId: String? = null): List<SeriesStream> =
        apiGetList("get_series", categoryParam(categoryId)) { mapSeries(it, categoryId) }

    suspend fun getSeriesInfo(seriesId: Long): SeriesInfo {
        val raw = apiGet(mapOf("action" to "get_series_info", "series_id" to seriesId.toString())) as? JsonObject
        if (raw == null || raw["episodes"] == null || raw["info"] is JsonArray) {
            throw XtreamException(XtreamErrorKind.NOT_FOUND, "No series detail found for id $seriesId.")
        }
        return mapSeriesInfo(seriesId, raw)
    }

    // ---------------------------------------------------------------- live

    suspend fun getLiveCategories(): List<Category> =
        apiGetList("get_live_categories", map = ::mapCategory)

    suspend fun getLiveStreams(categoryId: String? = null): List<LiveStream> =
        apiGetList("get_live_streams", categoryParam(categoryId)) { mapLiveStream(it, categoryId) }

    /** Short EPG (now/next) for one channel. Empty list if none. */
    suspend fun getShortEpg(streamId: Long, limit: Int = 2): List<EpgEntry> {
        val raw = apiGet(
            mapOf("action" to "get_short_epg", "stream_id" to streamId.toString(), "limit" to limit.toString()),
        ) as? JsonObject
        return raw?.arr("epg_listings")?.mapNotNull { it.asObjectOrNull()?.let(::mapEpg) } ?: emptyList()
    }

    /** Full programme guide for one channel, sorted by start time. */
    suspend fun getFullEpg(streamId: Long): List<EpgEntry> {
        val raw = apiGet(mapOf("action" to "get_simple_data_table", "stream_id" to streamId.toString())) as? JsonObject
        return raw?.arr("epg_listings")
            ?.mapNotNull { it.asObjectOrNull()?.let(::mapEpg) }
            ?.sortedBy { it.startSecs ?: 0 }
            ?: emptyList()
    }

    // ---------------------------------------------------------------- media URLs

    fun buildMovieUrl(streamId: Long, ext: String): String =
        "$baseUrl/movie/${pathCreds()}/$streamId.${cleanExt(ext, "mkv")}"

    fun buildEpisodeUrl(episodeId: Long, ext: String): String =
        "$baseUrl/series/${pathCreds()}/$episodeId.${cleanExt(ext, "mkv")}"

    fun buildLiveUrl(streamId: Long, ext: String = "ts"): String =
        "$baseUrl/live/${pathCreds()}/$streamId.${cleanExt(ext, "ts")}"

    fun buildXmltvUrl(): String =
        "$baseUrl/xmltv.php".toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("username", username)
            .addQueryParameter("password", password)
            .build().toString()

    /**
     * The provider's whole guide (`xmltv.php`), as a stream the caller reads and closes:
     * blocking, to call off the main thread. Tens of MB: never read into memory.
     */
    fun openXmltv(): java.io.InputStream {
        val url = buildXmltvUrl()
        val res = execute(url)
        val body = res.body ?: run { res.close(); throw interrupted(IOException("empty body"), url) }
        return body.byteStream()
    }

    /**
     * Catch-up URL: `/timeshift/U/P/{minutes}/{YYYY-MM-DD:HH-MM}/{id}.ts`. [startText]
     * is the guide's own provider-local `start`, passed through untouched.
     */
    fun buildTimeshiftUrl(streamId: Long, startText: String, durationMin: Double): String {
        val m = TIMESHIFT_START.matchEntire(startText.trim())
            ?: throw XtreamException(XtreamErrorKind.MALFORMED, "Unreadable programme start time.")
        val minutes = Math.round(durationMin).coerceIn(1, TIMESHIFT_MAX_MIN.toLong())
        val (date, hh, mm) = m.destructured
        return "$baseUrl/timeshift/${pathCreds()}/$minutes/$date:$hh-$mm/$streamId.ts"
    }

    private fun pathCreds() = "${encodeUriComponent(username)}/${encodeUriComponent(password)}"

    // ---------------------------------------------------------------- mappers

    private fun mapCategory(c: JsonObject): Category? {
        val id = c.str("category_id") ?: return null
        return Category(categoryId = id, categoryName = c.rawStr("category_name") ?: "", parentId = c.int("parent_id") ?: 0)
    }

    private fun mapStream(s: JsonObject, fallbackCategoryId: String?): VodStream? {
        val streamId = s.long("stream_id") ?: return null
        val name = s.rawStr("name") ?: ""
        return VodStream(
            streamId = streamId,
            name = name,
            streamIcon = s.str("stream_icon"),
            rating = s.num("rating"),
            containerExtension = s.str("container_extension") ?: "mkv",
            categoryId = s.str("category_id") ?: fallbackCategoryId ?: "",
            year = extractYear(name, null),
            addedAt = s.long("added"),
            tmdbId = tmdbOf(s),
        )
    }

    private fun mapInfo(streamId: Long, info: JsonObject, movie: JsonObject): VodInfo {
        val name = movie.str("name") ?: info.str("name") ?: ""
        val trailer = info.str("youtube_trailer")
        return VodInfo(
            streamId = streamId,
            name = name,
            title = info.str("o_name") ?: info.str("name"),
            year = extractYear(name, info.str("releasedate")),
            plot = info.str("plot") ?: info.str("description"),
            cast = info.str("cast") ?: info.str("actors"),
            director = info.str("director"),
            genre = info.str("genre"),
            // Prefer the "HH:MM:SS" duration: some panels fill duration_secs with MINUTES.
            durationSecs = parseClockDuration(info.str("duration")) ?: info.long("duration_secs"),
            rating = info.num("rating"),
            posterUrl = info.str("movie_image") ?: info.str("cover_big"),
            backdropUrls = info.stringList("backdrop_path"),
            trailer = trailer?.let { "https://www.youtube.com/watch?v=$it" },
            containerExtension = movie.str("container_extension") ?: "mkv",
            sizeBytes = info.long("movie_size"),
            bitrate = info.long("bitrate"),
            tmdbId = info.long("tmdb_id"),
        )
    }

    private fun mapSeries(s: JsonObject, fallbackCategoryId: String?): SeriesStream? {
        val seriesId = s.long("series_id") ?: return null
        val name = s.rawStr("name") ?: ""
        return SeriesStream(
            seriesId = seriesId,
            name = name,
            cover = s.str("cover"),
            rating = s.num("rating"),
            categoryId = s.str("category_id") ?: fallbackCategoryId ?: "",
            year = extractYear(name, s.str("releaseDate") ?: s.str("release_date")),
            lastModified = s.long("last_modified"),
            plot = s.str("plot"),
            genre = s.str("genre"),
            tmdbId = tmdbOf(s),
        )
    }

    private fun mapSeriesInfo(seriesId: Long, raw: JsonObject): SeriesInfo {
        val info = raw.obj("info") ?: JsonObject(emptyMap())
        val name = info.str("name") ?: info.str("title") ?: ""
        val trailer = info.str("youtube_trailer")
        // `episodes` is an object keyed by season number ("1", "2", …).
        val bySeason = sortedMapOf<Int, MutableList<Episode>>()
        raw.obj("episodes")?.forEach { (seasonKey, list) ->
            val fromKey = seasonKey.trim().toIntOrNull() ?: 0
            (list as? JsonArray)?.forEach { ep ->
                val mapped = ep.asObjectOrNull()?.let { mapEpisode(it, fromKey) } ?: return@forEach
                bySeason.getOrPut(mapped.season) { mutableListOf() }.add(mapped)
            }
        }
        return SeriesInfo(
            seriesId = seriesId,
            name = name,
            plot = info.str("plot"),
            cast = info.str("cast"),
            director = info.str("director"),
            genre = info.str("genre"),
            year = extractYear(name, info.str("releaseDate") ?: info.str("release_date")),
            rating = info.num("rating"),
            cover = info.str("cover_big") ?: info.str("cover"),
            backdropUrls = info.stringList("backdrop_path"),
            trailer = trailer?.let { "https://www.youtube.com/watch?v=$it" },
            seasons = bySeason.map { (n, eps) -> Season(n, null, eps.sortedBy { it.episodeNum }) },
        )
    }

    private fun mapEpisode(ep: JsonObject, seasonFromKey: Int): Episode? {
        val episodeId = ep.long("id") ?: return null
        val epInfo = ep.obj("info") ?: JsonObject(emptyMap())
        return Episode(
            episodeId = episodeId,
            title = ep.str("title") ?: "Episode ${ep.long("episode_num") ?: episodeId}",
            season = ep.int("season") ?: seasonFromKey,
            episodeNum = ep.int("episode_num") ?: 0,
            containerExtension = ep.str("container_extension") ?: "mkv",
            durationSecs = epInfo.long("duration_secs"),
            plot = epInfo.str("plot"),
            rating = epInfo.num("rating"),
            image = epInfo.str("movie_image") ?: epInfo.str("cover_big"),
        )
    }

    private fun mapLiveStream(s: JsonObject, fallbackCategoryId: String?): LiveStream? {
        val streamId = s.long("stream_id") ?: return null
        return LiveStream(
            streamId = streamId,
            name = s.rawStr("name") ?: "",
            icon = s.str("stream_icon"),
            number = s.int("num"),
            epgChannelId = s.str("epg_channel_id"),
            categoryId = s.str("category_id") ?: fallbackCategoryId ?: "",
            hasArchive = s.int("tv_archive") == 1,
        )
    }

    private fun mapEpg(l: JsonObject): EpgEntry =
        EpgEntry(
            title = decodeBase64(l.rawStr("title")).ifEmpty { "(untitled)" },
            description = decodeBase64(l.rawStr("description")).trim().ifEmpty { null },
            startSecs = l.long("start_timestamp"),
            endSecs = l.long("stop_timestamp"),
            nowPlaying = l.int("now_playing") == 1,
            // ids are NOT stable: reminders key on (stream_id, start_secs, title).
            epgId = l.str("epg_id") ?: l.str("id"),
            hasArchive = l.int("has_archive") == 1,
            startText = l.str("start"),
        )

    companion object {
        /** Realistic User-Agent — some panels reject unknown clients. */
        const val USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) tv2026/0.1 Mobile Safari/537.36"
        private const val TIMESHIFT_MAX_MIN = 720
        private val TIMESHIFT_START = Regex("""(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})(?::\d{2})?""")
        private val JSON = Json { ignoreUnknownKeys = true; isLenient = true }

        fun defaultHttpClient(): OkHttpClient =
            OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .build()
    }
}

/** `tmdb` (lists) or `tmdb_id`; panels send "", "0" or a string number when unknown. */
private fun tmdbOf(o: JsonObject): Long? = (o.long("tmdb") ?: o.long("tmdb_id"))?.takeIf { it > 0 }

private fun categoryParam(categoryId: String?): Map<String, String> =
    if (categoryId.isNullOrEmpty()) emptyMap() else mapOf("category_id" to categoryId)

private fun cleanExt(ext: String, default: String): String = ext.trimStart('.').trim().ifEmpty { default }

private fun parseStatus(status: String?): AccountStatus =
    when (status?.lowercase()) {
        "active" -> AccountStatus.ACTIVE
        "expired" -> AccountStatus.EXPIRED
        "banned" -> AccountStatus.BANNED
        "disabled" -> AccountStatus.DISABLED
        else -> AccountStatus.UNKNOWN
    }

private val YEAR_IN_NAME = Regex("""\b(19|20)\d{2}\b""")
private val YEAR_PREFIX = Regex("""^(\d{4})""")

/** Best-effort year from a release date, else from a title like "Foo (2021)". */
internal fun extractYear(name: String?, releaseDate: String?): Int? {
    releaseDate?.trim()?.let { YEAR_PREFIX.find(it) }?.groupValues?.get(1)?.toInt()
        ?.takeIf { it in 1880..2100 }?.let { return it }
    return name?.let { YEAR_IN_NAME.find(it) }?.value?.toInt()?.takeIf { it in 1880..2100 }
}

private val CLOCK = Regex("""^\s*(?:(\d+):)?(\d{1,3}):(\d{2})\s*$""")

/** "HH:MM:SS" or "MM:SS" → seconds; null if unparseable or zero. Port of shared/quality.ts. */
internal fun parseClockDuration(value: String?): Long? {
    val m = CLOCK.matchEntire(value ?: return null) ?: return null
    val h = m.groupValues[1].ifEmpty { "0" }.toLong()
    val secs = h * 3600 + m.groupValues[2].toLong() * 60 + m.groupValues[3].toLong()
    return if (secs > 0) secs else null
}

/** EPG titles/descriptions are base64. Lenient like Node's Buffer.from(…, 'base64'). */
internal fun decodeBase64(v: String?): String {
    if (v.isNullOrEmpty()) return ""
    return try {
        String(Base64.getMimeDecoder().decode(v), Charsets.UTF_8)
    } catch (e: IllegalArgumentException) {
        ""
    }
}

/** JavaScript `encodeURIComponent` semantics (space → %20, keeps !'()*~). */
internal fun encodeUriComponent(s: String): String =
    URLEncoder.encode(s, "UTF-8")
        .replace("+", "%20")
        .replace("%21", "!")
        .replace("%27", "'")
        .replace("%28", "(")
        .replace("%29", ")")
        .replace("%7E", "~")

/** Redact username/password from a URL for safe logging. */
fun maskUrl(url: String): String =
    url.replace(Regex("""([?&]username=)[^&]*""", RegexOption.IGNORE_CASE), "$1***")
        .replace(Regex("""([?&]password=)[^&]*""", RegexOption.IGNORE_CASE), "$1***")
        .replace(Regex("""/(movie|series|live|timeshift)/[^/]+/[^/]+/""", RegexOption.IGNORE_CASE), "/$1/***/***/")
