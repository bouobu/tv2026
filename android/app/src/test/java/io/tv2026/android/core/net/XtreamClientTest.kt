package io.tv2026.android.core.net

import io.tv2026.android.core.model.AccountStatus
import io.tv2026.android.core.model.XtreamCredentials
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.util.Base64

/** Port of the desktop `test/main/xtream.test.ts`, against a local MockWebServer. */
class XtreamClientTest {
    private lateinit var server: MockWebServer
    private lateinit var client: XtreamClient

    @Before
    fun setUp() {
        server = MockWebServer().apply { start() }
        client = XtreamClient(XtreamCredentials(server.url("/").toString(), "user", "pass"))
    }

    @After
    fun tearDown() = server.shutdown()

    private fun enqueue(code: Int, body: String) = server.enqueue(MockResponse().setResponseCode(code).setBody(body))

    private suspend fun expectKind(kind: XtreamErrorKind, block: suspend () -> Unit) {
        try {
            block(); fail("expected $kind")
        } catch (e: XtreamException) {
            assertEquals(kind, e.kind)
        }
    }

    // ---------------------------------------------------------------- maskUrl

    @Test
    fun maskUrl_redactsQueryCredentials() {
        val m = maskUrl("http://x/player_api.php?username=alice&password=secret&action=get_vod_streams")
        assertFalse(m.contains("alice")); assertFalse(m.contains("secret"))
        assertTrue(m.contains("username=***")); assertTrue(m.contains("password=***"))
        assertTrue(m.contains("action=get_vod_streams"))
    }

    @Test
    fun maskUrl_redactsMoviePath() {
        assertEquals("http://x:8080/movie/***/***/123.mkv", maskUrl("http://x:8080/movie/alice/secret/123.mkv"))
    }

    // ---------------------------------------------------------------- ctor & URLs

    @Test
    fun ctor_missingFields_isNoCredentials() {
        try {
            XtreamClient(XtreamCredentials("", "", "")); fail()
        } catch (e: XtreamException) {
            assertEquals(XtreamErrorKind.NO_CREDENTIALS, e.kind)
        }
    }

    @Test
    fun buildMovieUrl_canonicalAndDefaults() {
        val c = XtreamClient(XtreamCredentials("http://provider.test:8080/", "user", "pass"))
        assertEquals("http://provider.test:8080/movie/user/pass/123.mkv", c.buildMovieUrl(123, "mkv"))
        assertEquals("http://provider.test:8080/movie/user/pass/7.ts", c.buildMovieUrl(7, ".ts"))
        assertEquals("http://provider.test:8080/movie/user/pass/7.mkv", c.buildMovieUrl(7, ""))
        assertEquals("http://provider.test:8080/live/user/pass/9.ts", c.buildLiveUrl(9))
        assertEquals("http://provider.test:8080/series/user/pass/5.mp4", c.buildEpisodeUrl(5, "mp4"))
    }

    @Test
    fun buildMovieUrl_encodesLikeEncodeURIComponent() {
        val c = XtreamClient(XtreamCredentials("http://x:8080", "a b", "p/?&"))
        val url = c.buildMovieUrl(1, "mp4")
        assertTrue(url, url.contains("/movie/a%20b/p%2F%3F%26/1.mp4"))
    }

    @Test
    fun buildTimeshiftUrl_formatsStartAndClampsMinutes() {
        val c = XtreamClient(XtreamCredentials("http://x", "u", "p"))
        assertEquals("http://x/timeshift/u/p/90/2026-12-10:20-30/42.ts", c.buildTimeshiftUrl(42, "2026-12-10 20:30:00", 90.0))
        assertEquals("http://x/timeshift/u/p/720/2026-12-10:20-30/42.ts", c.buildTimeshiftUrl(42, "2026-12-10 20:30", 5000.0))
    }

    // ---------------------------------------------------------------- account

    @Test
    fun account_normalizesActive() = runTest {
        enqueue(200, """{"user_info":{"username":"user","auth":1,"status":"Active","exp_date":"1800000000",
            "max_connections":"1","active_cons":"0","is_trial":"0"},
            "server_info":{"url":"provider.test","timezone":"UTC","timestamp_now":"1700000000"}}""")
        val info = client.getAccountInfo()
        assertEquals(1, info.auth)
        assertEquals(AccountStatus.ACTIVE, info.status)
        assertEquals(1800000000L, info.expiresAt)
        assertEquals(1, info.maxConnections)
        assertEquals(0, info.activeConnections)
        assertEquals(false, info.isTrial)
        assertEquals("UTC", info.serverTimezone)
        val req = server.takeRequest()
        assertEquals("/player_api.php", req.requestUrl!!.encodedPath)
        assertEquals("user", req.requestUrl!!.queryParameter("username"))
    }

    @Test
    fun account_nullExpiry_isUnlimited() = runTest {
        enqueue(200, """{"user_info":{"auth":1,"status":"Active","exp_date":null}}""")
        assertNull(client.getAccountInfo().expiresAt)
    }

    @Test fun account_auth0_isAuthFailed() = runTest {
        enqueue(200, """{"user_info":{"auth":0}}""")
        expectKind(XtreamErrorKind.AUTH_FAILED) { client.getAccountInfo() }
    }

    @Test fun http512_isAuthFailed() = runTest {
        enqueue(512, "")
        expectKind(XtreamErrorKind.AUTH_FAILED) { client.getAccountInfo() }
    }

    @Test fun http401and403_areAuthFailed() = runTest {
        enqueue(401, ""); enqueue(403, "")
        expectKind(XtreamErrorKind.AUTH_FAILED) { client.getAccountInfo() }
        expectKind(XtreamErrorKind.AUTH_FAILED) { client.getAccountInfo() }
    }

    @Test fun http500_isNetworkError() = runTest {
        enqueue(500, "")
        expectKind(XtreamErrorKind.NETWORK_ERROR) { client.getAccountInfo() }
    }

    @Test fun falseBody_isMalformed() = runTest {
        enqueue(200, "false")
        expectKind(XtreamErrorKind.MALFORMED) { client.getAccountInfo() }
    }

    @Test fun html_isMalformed() = runTest {
        enqueue(200, "<html>nope</html>")
        expectKind(XtreamErrorKind.MALFORMED) { client.getAccountInfo() }
    }

    @Test fun droppedConnection_isNetworkError() = runTest {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        expectKind(XtreamErrorKind.NETWORK_ERROR) { client.getAccountInfo() }
    }

    // ---------------------------------------------------------------- catalogue

    @Test
    fun vodCategories_coerceIds() = runTest {
        enqueue(200, """[{"category_id":12,"category_name":"Action","parent_id":"0"},
            {"category_id":"34","category_name":"Comédie","parent_id":5}]""")
        val cats = client.getVodCategories()
        assertEquals(listOf("12", "34"), cats.map { it.categoryId })
        assertEquals(listOf(0, 5), cats.map { it.parentId })
        assertEquals("Comédie", cats[1].categoryName)
        assertEquals("get_vod_categories", server.takeRequest().requestUrl!!.queryParameter("action"))
    }

    @Test
    fun vodStreams_coerceAndSkipInvalid() = runTest {
        enqueue(200, """[
            {"stream_id":"101","name":"Film A (2021)","rating":"7.4","container_extension":"mp4","category_id":2397,"added":"1700000000","stream_icon":"","tmdb":"329865"},
            {"name":"no id"},
            {"stream_id":102,"name":"Film B","rating":"","container_extension":null,"tmdb":""}
        ]""")
        val list = client.getVodStreams()
        assertEquals(2, list.size)
        val a = list[0]
        assertEquals(101L, a.streamId); assertEquals(7.4, a.rating!!, 0.0001)
        assertEquals("mp4", a.containerExtension); assertEquals("2397", a.categoryId)
        assertEquals(2021, a.year); assertEquals(1700000000L, a.addedAt); assertNull(a.streamIcon)
        assertNull(list[1].rating); assertEquals("mkv", list[1].containerExtension)
        assertEquals(329865L, a.tmdbId); assertNull("empty tmdb is unknown", list[1].tmdbId)
    }

    @Test
    fun vodStreams_nonArray_isMalformed() = runTest {
        enqueue(200, """{"error":"x"}""")
        expectKind(XtreamErrorKind.MALFORMED) { client.getVodStreams() }
    }

    @Test
    fun vodInfo_mapsAndPrefersClockDuration() = runTest {
        enqueue(200, """{"info":{"name":"Film","o_name":"Original","releasedate":"2019-05-01","duration":"02:10:00",
            "duration_secs":"130","plot":"Story","backdrop_path":["a.jpg",""],"youtube_trailer":"abc","tmdb_id":"42",
            "rating":"6.5"},"movie_data":{"stream_id":5,"name":"Film FR","container_extension":"mkv"}}""")
        val info = client.getVodInfo(5)
        assertEquals("Film FR", info.name)
        assertEquals("Original", info.title)
        assertEquals(2019, info.year)
        assertEquals(7800L, info.durationSecs)
        assertEquals(listOf("a.jpg"), info.backdropUrls)
        assertEquals("https://www.youtube.com/watch?v=abc", info.trailer)
        assertEquals(42L, info.tmdbId)
    }

    @Test
    fun vodInfo_unknownId_isNotFound() = runTest {
        enqueue(200, """{"info":[],"movie_data":null}""")
        expectKind(XtreamErrorKind.NOT_FOUND) { client.getVodInfo(1) }
    }

    @Test
    fun seriesInfo_groupsAndSortsEpisodes() = runTest {
        enqueue(200, """{"info":{"name":"Show","cover_big":"c.jpg"},
            "episodes":{"2":[{"id":"21","episode_num":"1","title":"S2E1","container_extension":"mkv"}],
                        "1":[{"id":"12","episode_num":"2","title":"S1E2"},{"id":"11","episode_num":1,"title":"S1E1","info":{"duration_secs":"1500"}}]}}""")
        val info = client.getSeriesInfo(9)
        assertEquals(listOf(1, 2), info.seasons.map { it.seasonNumber })
        assertEquals(listOf(11L, 12L), info.seasons[0].episodes.map { it.episodeId })
        assertEquals(1500L, info.seasons[0].episodes[0].durationSecs)
        assertEquals("c.jpg", info.cover)
    }

    @Test
    fun liveStreams_mapArchiveFlag() = runTest {
        enqueue(200, """[{"stream_id":"7","name":"TF","num":"1","tv_archive":"1","epg_channel_id":"tf.fr","category_id":"3"}]""")
        val ch = client.getLiveStreams().single()
        assertEquals(7L, ch.streamId); assertEquals(1, ch.number); assertTrue(ch.hasArchive)
        assertEquals("tf.fr", ch.epgChannelId)
    }

    @Test
    fun shortEpg_decodesBase64() = runTest {
        val b64 = { s: String -> Base64.getEncoder().encodeToString(s.toByteArray()) }
        enqueue(200, """{"epg_listings":[{"id":"1","title":"${b64("Journal télévisé")}","description":"${b64("Infos")}",
            "start":"2026-12-10 20:00:00","start_timestamp":"1765396800","stop_timestamp":"1765398600","now_playing":1}]}""")
        val e = client.getShortEpg(7).single()
        assertEquals("Journal télévisé", e.title)
        assertEquals("Infos", e.description)
        assertTrue(e.nowPlaying)
        assertEquals(1765396800L, e.startSecs)
        assertEquals("2026-12-10 20:00:00", e.startText)
    }

    @Test
    fun shortEpg_missingListings_isEmpty() = runTest {
        enqueue(200, """{"epg_listings":null}""")
        assertTrue(client.getShortEpg(7).isEmpty())
    }

    // ---------------------------------------------------------------- helpers

    @Test
    fun parseClockDuration_cases() {
        assertEquals(7800L, parseClockDuration("02:10:00"))
        assertEquals(330L, parseClockDuration("5:30"))
        assertNull(parseClockDuration("00:00:00"))
        assertNull(parseClockDuration("abc"))
    }

    @Test
    fun extractYear_prefersReleaseDate() {
        assertEquals(2019, extractYear("Film (2021)", "2019-01-01"))
        assertEquals(2021, extractYear("Film (2021)", null))
        assertNull(extractYear("Film 1234", null))
    }

    // ---------------------------------------------------------------- xmltv

    @Test
    fun xmltv_isStreamed_withCredentialsInTheQuery() {
        enqueue(200, "<tv></tv>")
        val body = client.openXmltv().use { it.readBytes().decodeToString() }
        assertEquals("<tv></tv>", body)
        val req = server.takeRequest()
        assertEquals("/xmltv.php?username=user&password=pass", req.path)
    }

    @Test
    fun xmltv_authFailure_isReported() = runTest {
        enqueue(403, "")
        expectKind(XtreamErrorKind.AUTH_FAILED) { client.openXmltv().close() }
    }
}
