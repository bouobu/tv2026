package io.tv2026.android.core.net

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class TmdbClientTest {
    private val server = MockWebServer().apply { start() }
    private val base get() = server.url("/3").toString().trimEnd('/')

    @After fun tearDown() = server.shutdown()

    private fun page(ids: List<Long>, page: Int, total: Int) = MockResponse().setBody(
        """{"page":$page,"total_pages":$total,"results":[${ids.joinToString(",") { """{"id":$it,"title":"x"}""" }}]}""",
    )

    @Test fun v3Key_inQuery_pagesInOrder_noDuplicates() = runTest {
        server.enqueue(page(listOf(10, 20), 1, 3))
        server.enqueue(page(listOf(20, 30), 2, 3))
        val ids = TmdbClient("abc123", base).trending(TmdbClient.Media.MOVIE, pages = 2)
        assertEquals(listOf(10L, 20L, 30L), ids)
        val r1 = server.takeRequest()
        assertEquals("/3/trending/movie/week", r1.requestUrl!!.encodedPath)
        assertEquals("abc123", r1.requestUrl!!.queryParameter("api_key"))
        assertEquals("1", r1.requestUrl!!.queryParameter("page"))
        assertNull(r1.getHeader("Authorization"))
        assertEquals("2", server.takeRequest().requestUrl!!.queryParameter("page"))
    }

    @Test fun v4Token_asBearer_andStopsAtLastPage() = runTest {
        server.enqueue(page(listOf(1), 1, 1))
        val ids = TmdbClient("eyJhbGciOi.token", base).trending(TmdbClient.Media.TV, pages = 5)
        assertEquals(listOf(1L), ids)
        val r = server.takeRequest()
        assertEquals("/3/trending/tv/week", r.requestUrl!!.encodedPath)
        assertEquals("Bearer eyJhbGciOi.token", r.getHeader("Authorization"))
        assertNull(r.requestUrl!!.queryParameter("api_key"))
        assertEquals(1, server.requestCount)
    }

    @Test fun rejectedKey_isAuthFailure_andNeverInTheMessage() = runTest {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"status_message":"Invalid API key"}"""))
        try {
            TmdbClient("secret-key-123", base).trending(TmdbClient.Media.MOVIE)
            fail("expected TmdbException")
        } catch (e: TmdbException) {
            assertTrue(e.authFailed)
            assertFalse(e.message!!.contains("secret-key-123"))
        }
    }

    @Test fun serverError_isNotAuth() = runTest {
        server.enqueue(MockResponse().setResponseCode(503))
        try {
            TmdbClient("k", base).trending(TmdbClient.Media.MOVIE)
            fail("expected TmdbException")
        } catch (e: TmdbException) {
            assertFalse(e.authFailed)
        }
    }

    @Test fun search_parsesHits_andSendsYearAndFrench() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"results":[{"id":438631,"title":"Dune","original_title":"Dune","release_date":"2021-09-15","genre_ids":[878,12]},
               {"id":841,"title":"Dune","original_title":"Dune","release_date":"","genre_ids":[]}]}""",
        ))
        val hits = TmdbClient("k", base).search(TmdbClient.Media.MOVIE, "Dune", 2021)
        assertEquals(TmdbClient.Hit(438631, "Dune", "Dune", 2021, listOf(878, 12)), hits[0])
        assertNull(hits[1].year)
        val r = server.takeRequest().requestUrl!!
        assertEquals("/3/search/movie", r.encodedPath)
        assertEquals("Dune", r.queryParameter("query"))
        assertEquals("2021", r.queryParameter("year"))
        assertEquals("fr-FR", r.queryParameter("language"))
    }

    @Test fun tvSearch_usesNameAndFirstAirDate() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"results":[{"id":1399,"name":"Game of Thrones","original_name":"Game of Thrones","first_air_date":"2011-04-17","genre_ids":[18]}]}""",
        ))
        val hits = TmdbClient("k", base).search(TmdbClient.Media.TV, "Game of Thrones", 2011)
        assertEquals(TmdbClient.Hit(1399, "Game of Thrones", "Game of Thrones", 2011, listOf(18)), hits.single())
        assertEquals("2011", server.takeRequest().requestUrl!!.queryParameter("first_air_date_year"))
    }

    @Test fun genresOf_unknownIdIsNull() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        assertNull(TmdbClient("k", base).genresOf(TmdbClient.Media.MOVIE, 1))
    }

    @Test fun genresOf_andGenreNames() = runTest {
        server.enqueue(MockResponse().setBody("""{"id":5,"genres":[{"id":28,"name":"Action"},{"id":35,"name":"Comédie"}]}"""))
        server.enqueue(MockResponse().setBody("""{"genres":[{"id":28,"name":"Action"},{"id":35,"name":"Comédie"}]}"""))
        val c = TmdbClient("k", base)
        assertEquals(listOf(28, 35), c.genresOf(TmdbClient.Media.MOVIE, 5))
        assertEquals(mapOf(28 to "Action", 35 to "Comédie"), c.genreNames(TmdbClient.Media.MOVIE))
        assertEquals("/3/movie/5", server.takeRequest().requestUrl!!.encodedPath)
        assertEquals("/3/genre/movie/list", server.takeRequest().requestUrl!!.encodedPath)
    }

    @Test fun tooManyRequests_waitsAndRetries() = runTest {
        server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "1"))
        server.enqueue(MockResponse().setBody("""{"genres":[{"id":18}]}"""))
        assertEquals(listOf(18), TmdbClient("k", base).genresOf(TmdbClient.Media.TV, 7))
        assertEquals(2, server.requestCount)
    }

    @Test fun movieCast_withPhotos_inOrder_noDuplicates() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"cast":[{"id":1,"name":"Amy Adams","character":"Louise","profile_path":"/a.jpg"},
               {"id":2,"name":"Jeremy Renner","character":"","profile_path":null},
               {"id":1,"name":"Amy Adams","character":"Louise (voix)"}]}""",
        ))
        val cast = TmdbClient("k", base).cast(TmdbClient.Media.MOVIE, 329865)!!
        assertEquals(listOf("Amy Adams", "Jeremy Renner"), cast.map { it.name })
        assertEquals("https://image.tmdb.org/t/p/w185/a.jpg", cast[0].photo)
        assertEquals("Louise", cast[0].character)
        assertNull(cast[1].photo)
        assertNull(cast[1].character)
        assertEquals("/3/movie/329865/credits", server.takeRequest().requestUrl!!.encodedPath)
    }

    @Test fun seriesCast_usesAllSeasons_roleFromRoles() = runTest {
        server.enqueue(MockResponse().setBody("""{"cast":[{"id":5,"name":"Bob","roles":[{"character":"Chef"}]}]}"""))
        val cast = TmdbClient("k", base).cast(TmdbClient.Media.TV, 42)!!
        assertEquals("Chef", cast.single().character)
        assertEquals("/3/tv/42/aggregate_credits", server.takeRequest().requestUrl!!.encodedPath)
    }

    @Test fun unknownTitle_castIsNull() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        assertNull(TmdbClient("k", base).cast(TmdbClient.Media.MOVIE, 1))
    }

    @Test fun findPerson_firstResult_byName() = runTest {
        server.enqueue(MockResponse().setBody("""{"results":[{"id":9,"name":"Amy Adams","profile_path":"/p.jpg"},{"id":10,"name":"Other"}]}"""))
        val p = TmdbClient("k", base).findPerson("Amy Adams")!!
        assertEquals(9L, p.id)
        val r = server.takeRequest()
        assertEquals("/3/search/person", r.requestUrl!!.encodedPath)
        assertEquals("Amy Adams", r.requestUrl!!.queryParameter("query"))
    }

    @Test fun filmography_splitsMoviesAndSeries() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"cast":[{"id":1,"media_type":"movie"},{"id":2,"media_type":"tv"},{"id":1,"media_type":"movie"},{"id":3,"media_type":"movie"}]}""",
        ))
        val f = TmdbClient("k", base).filmography(9)!!
        assertEquals(listOf(1L, 3L), f.movies)
        assertEquals(listOf(2L), f.shows)
        assertEquals("/3/person/9/combined_credits", server.takeRequest().requestUrl!!.encodedPath)
    }

    @Test fun related_recommendationsThenSimilar_inOrder() = runTest {
        server.enqueue(MockResponse().setBody("""{"results":[{"id":5},{"id":3},{"title":"sans id"}]}"""))
        server.enqueue(MockResponse().setResponseCode(404))
        val c = TmdbClient("k", base)
        assertEquals(listOf(5L, 3L), c.related(TmdbClient.Media.MOVIE, 10, page = 2))
        val r = server.takeRequest()
        assertEquals("/3/movie/10/recommendations", r.requestUrl!!.encodedPath)
        assertEquals("2", r.requestUrl!!.queryParameter("page"))
        assertEquals(emptyList<Long>(), c.related(TmdbClient.Media.TV, 7, similar = true))
        assertEquals("/3/tv/7/similar", server.takeRequest().requestUrl!!.encodedPath)
    }

    @Test fun seasonOverviews_byEpisodeNumber_skipsEmpty() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"episodes":[{"episode_number":1,"overview":" Le début. "},{"episode_number":2,"overview":""},{"episode_number":3}]}""",
        ))
        val plots = TmdbClient("k", base).seasonOverviews(42, 2)
        assertEquals(mapOf(1 to "Le début."), plots)
        val r = server.takeRequest()
        assertEquals("/3/tv/42/season/2", r.requestUrl!!.encodedPath)
        assertEquals("fr-FR", r.requestUrl!!.queryParameter("language"))
    }

    @Test fun searchPeople_actorsOnly() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"results":[{"id":1,"name":"Amy Adams","known_for_department":"Acting","profile_path":"/a.jpg"},
               {"id":2,"name":"Amy Director","known_for_department":"Directing"},
               {"id":3,"name":"Amy Unknown"}]}""",
        ))
        val people = TmdbClient("k", base).searchPeople("amy")
        assertEquals(listOf(1L, 3L), people.map { it.id })
        assertEquals("https://image.tmdb.org/t/p/w185/a.jpg", people[0].photo)
    }
}
