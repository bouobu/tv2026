package io.tv2026.android.core.update

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.MessageDigest

class AppUpdateTest {
    @get:Rule val tmp = TemporaryFolder()
    private val server = MockWebServer().apply { start() }

    @After fun tearDown() = server.shutdown()

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun asset(name: String, size: Int = 1) =
        """{"name":"$name","size":$size,"browser_download_url":"${server.url("/dl/$name")}"}"""

    private fun release(tag: String, vararg assets: String, draft: Boolean = false, pre: Boolean = false) =
        """{"tag_name":"$tag","draft":$draft,"prerelease":$pre,"html_url":"https://example.test/$tag","assets":[${assets.joinToString(",")}]}"""

    /** Serves the release list at /releases and [files] under /dl/. */
    private fun serve(releases: String, files: Map<String, ByteArray> = emptyMap()) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                if (path == "/releases") return MockResponse().setBody("[$releases]")
                val body = files[path.removePrefix("/dl/")] ?: return MockResponse().setResponseCode(404)
                return MockResponse().setBody(Buffer().write(body))
            }
        }
    }

    private fun checker() = UpdateChecker(server.url("/releases").toString(), trusted = { true })

    // --- versions ---------------------------------------------------------------------------

    @Test fun versions_compareByNumber_notByText() {
        assertTrue(isNewerVersion("0.40.0", "0.39.9"))
        assertTrue(isNewerVersion("v0.10.0", "0.9.0"))
        assertTrue(isNewerVersion("1.0.0", "0.99.99"))
        assertTrue(isNewerVersion("0.40.1", "0.40"))
        assertFalse(isNewerVersion("0.40.0", "0.40.0"))
        assertFalse(isNewerVersion("0.40", "0.40.0"))
        assertFalse(isNewerVersion("0.39.0", "0.40.0"))
    }

    @Test fun versions_unreadable_areNeverNewer() {
        assertNull(parseVersion("nightly"))
        assertNull(parseVersion("1..2"))
        assertNull(parseVersion(""))
        assertNull(parseVersion("1.-2.0"))
        assertFalse(isNewerVersion("nightly", "0.1.0"))
        assertFalse(isNewerVersion("9.9.9", "dev"))
        assertEquals(listOf(1, 4, 0), parseVersion("v1.4.0-beta.2+7"))
    }

    // --- choosing the APK -------------------------------------------------------------------

    private val apks = listOf("arm64-v8a", "armeabi-v7a", "universal").map { ReleaseAsset("Zapp-Android-0.40.0-$it.apk", "u/$it", 1) }

    @Test fun apk_recentPhone_gets64bit() {
        assertEquals("u/arm64-v8a", pickApk(listOf("arm64-v8a", "armeabi-v7a", "armeabi"), apks)!!.url)
    }

    @Test fun apk_32bitBoxOn64bitChip_gets32bit() {
        assertEquals("u/armeabi-v7a", pickApk(listOf("armeabi-v7a", "armeabi"), apks)!!.url)
    }

    @Test fun apk_otherCpu_getsUniversal_andNoneWhenAbsent() {
        assertEquals("u/universal", pickApk(listOf("x86_64", "x86"), apks)!!.url)
        assertNull(pickApk(listOf("x86_64"), apks.filter { "universal" !in it.name }))
    }

    @Test fun apk_x86DeviceThatAlsoRunsArmCode_getsUniversal_notTheArmOne() {
        assertEquals("u/universal", pickApk(listOf("x86_64", "x86", "arm64-v8a", "armeabi-v7a"), apks)!!.url)
        // Without a universal APK, one it can run is better than none.
        assertEquals("u/arm64-v8a", pickApk(listOf("x86_64", "arm64-v8a"), apks.filter { "universal" !in it.name })!!.url)
        assertNull(pickApk(emptyList(), apks.filter { "universal" !in it.name }))
    }

    @Test fun apk_otherFilesOfARelease_areNotApks() {
        assertNull(apkAbi("TV2026-Setup-0.40.0-x64.exe"))
        assertNull(apkAbi("tv2026_0.40.0_amd64.deb"))
        assertNull(apkAbi("Zapp-Android-0.40.0-arm64-v8a.apk.sha256"))
        assertEquals("x86", apkAbi("Zapp-Android-0.40.0-x86.apk"))
        assertEquals("x86_64", apkAbi("Zapp-Android-0.40.0-x86_64.apk"))
    }

    @Test fun sums_readSha256sumOutput() {
        val a = "a".repeat(64)
        val b = "B".repeat(64)
        val sums = parseSha256Sums("$a  one.apk\n$b *dir/two.apk\n\nnot a line\nshort  x.apk\n")
        assertEquals(mapOf("one.apk" to a, "two.apk" to b.lowercase()), sums)
    }

    // --- finding an update ------------------------------------------------------------------

    @Test fun find_latestVersionWithApk_andItsChecksum() = runTest {
        val name = "Zapp-Android-0.41.0-arm64-v8a.apk"
        val hash = "c".repeat(64)
        serve(
            release("v0.40.0", asset("Zapp-Android-0.40.0-arm64-v8a.apk"), asset("SHA256SUMS.txt")) + "," +
                release("v0.41.0", asset(name, 123), asset("SHA256SUMS.txt"), asset("TV2026-Setup-0.41.0-x64.exe")),
            mapOf("SHA256SUMS.txt" to "$hash  $name\n".toByteArray()),
        )
        val u = checker().find("0.39.0", listOf("arm64-v8a"))!!
        assertEquals("0.41.0", u.version)
        assertEquals(name, u.apk.name)
        assertEquals(123L, u.apk.size)
        assertEquals(hash, u.sha256)
        assertEquals("https://example.test/v0.41.0", u.page)
    }

    @Test fun find_upToDate_isNull() = runTest {
        serve(release("v0.40.0", asset("Zapp-Android-0.40.0-universal.apk"), asset("SHA256SUMS.txt")))
        assertNull(checker().find("0.40.0", listOf("arm64-v8a")))
        assertNull(checker().find("0.41.0", listOf("arm64-v8a")))
    }

    @Test fun find_releaseStillWithoutApk_fallsBackToTheOneBefore() = runTest {
        val name = "Zapp-Android-0.40.0-universal.apk"
        serve(
            release("v0.41.0", asset("TV2026-Setup-0.41.0-x64.exe")) + "," +
                release("v0.40.0", asset(name), asset("SHA256SUMS.txt")),
            mapOf("SHA256SUMS.txt" to "${"d".repeat(64)}  $name\n".toByteArray()),
        )
        assertEquals("0.40.0", checker().find("0.39.0", listOf("arm64-v8a"))!!.version)
        // Already on 0.40.0: the release without an APK is no update.
        assertNull(checker().find("0.40.0", listOf("arm64-v8a")))
    }

    @Test fun find_skipsDraftsPrereleases_andApksWithoutChecksum() = runTest {
        val name = "Zapp-Android-0.42.0-universal.apk"
        serve(
            release("v0.44.0", asset("Zapp-Android-0.44.0-universal.apk"), asset("SHA256SUMS.txt"), draft = true) + "," +
                release("v0.43.0", asset("Zapp-Android-0.43.0-universal.apk"), asset("SHA256SUMS.txt"), pre = true) + "," +
                release("v0.42.0", asset(name), asset("SHA256SUMS.txt")),
            // The sums file doesn't list this APK.
            mapOf("SHA256SUMS.txt" to "${"e".repeat(64)}  other.apk\n".toByteArray()),
        )
        assertNull(checker().find("0.1.0", listOf("arm64-v8a")))
    }

    @Test fun find_checksumsMissingOnTheServer_fallsBackToTheOneBefore() = runTest {
        val name = "Zapp-Android-0.40.0-universal.apk"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.requestUrl!!.encodedPath) {
                "/releases" -> MockResponse().setBody(
                    "[" + release("v0.41.0", asset("Zapp-Android-0.41.0-universal.apk"), """{"name":"SHA256SUMS.txt","size":1,"browser_download_url":"${server.url("/gone")}"}""") +
                        "," + release("v0.40.0", asset(name), asset("SHA256SUMS.txt")) + "]",
                )
                "/dl/SHA256SUMS.txt" -> MockResponse().setBody("${"a".repeat(64)}  $name\n")
                else -> MockResponse().setResponseCode(404)
            }
        }
        assertEquals("0.40.0", checker().find("0.39.0", listOf("arm64-v8a"))!!.version)
    }

    @Test fun find_versionIsRebuiltFromTheTagsNumbers() = runTest {
        val name = "Zapp-Android-0.41.0-universal.apk"
        serve(release("v0.41.0-a/../b", asset(name), asset("SHA256SUMS.txt")), mapOf("SHA256SUMS.txt" to "${"b".repeat(64)}  $name\n".toByteArray()))
        assertEquals("0.41.0", checker().find("0.1.0", listOf("x86"))!!.version)
    }

    @Test fun find_untrustedAddress_isNotOffered() = runTest {
        val name = "Zapp-Android-0.41.0-universal.apk"
        serve(release("v0.41.0", asset(name), asset("SHA256SUMS.txt")), mapOf("SHA256SUMS.txt" to "${"f".repeat(64)}  $name\n".toByteArray()))
        // The default rule: https on github.com only; the test server is neither.
        assertNull(UpdateChecker(server.url("/releases").toString()).find("0.1.0", listOf("arm64-v8a")))
    }

    @Test fun find_githubRefusal_andGarbage_areUserMessages() = runTest {
        server.enqueue(MockResponse().setResponseCode(403))
        try { checker().find("0.1.0", listOf("x86")); fail("expected a failure") } catch (e: UpdateException) { assertTrue(e.message!!.contains("limite")) }
        server.enqueue(MockResponse().setBody("<html>"))
        try { checker().find("0.1.0", listOf("x86")); fail("expected a failure") } catch (e: UpdateException) { assertTrue(e.message!!.contains("illisible")) }
    }

    // --- downloading ------------------------------------------------------------------------

    private fun update(name: String, bytes: ByteArray, sha: String = sha(bytes)) =
        AppUpdate("0.41.0", ReleaseAsset(name, server.url("/dl/$name").toString(), bytes.size.toLong()), sha, "page")

    @Test fun download_matchingFile_isKept_withProgress() = runTest {
        val bytes = ByteArray(300_000) { (it % 251).toByte() }
        serve("", mapOf("a.apk" to bytes))
        val dest = File(tmp.root, "updates/zapp-0.41.0.apk")
        var last = 0L to 0L
        checker().download(update("a.apk", bytes), dest) { done, total -> last = done to total }
        assertTrue(dest.readBytes().contentEquals(bytes))
        assertEquals(bytes.size.toLong() to bytes.size.toLong(), last)
        assertEquals(listOf("zapp-0.41.0.apk"), dest.parentFile!!.list()!!.toList())
    }

    @Test fun download_wrongChecksum_isDeleted() = runTest {
        val bytes = "not the published file".toByteArray()
        serve("", mapOf("a.apk" to bytes))
        val dest = File(tmp.root, "updates/zapp-0.41.0.apk")
        try {
            checker().download(update("a.apk", bytes, sha = "0".repeat(64)), dest)
            fail("expected a failure")
        } catch (e: UpdateException) {
            assertTrue(e.message!!.contains("empreinte"))
        }
        assertFalse(dest.exists())
        assertEquals(emptyList<String>(), dest.parentFile!!.list()!!.toList())
    }

    @Test fun download_serverError_leavesNothing() = runTest {
        serve("")
        val dest = File(tmp.root, "updates/zapp-0.41.0.apk")
        try { checker().download(update("gone.apk", ByteArray(1)), dest); fail("expected a failure") } catch (e: UpdateException) { assertTrue(e.message!!.contains("404")) }
        assertFalse(dest.exists())
    }
}
