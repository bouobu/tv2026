package io.tv2026.android.core.update

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** The updater's rules, off a device: when it looks, what it shows, which files it keeps. */
@OptIn(ExperimentalCoroutinesApi::class)
class AppUpdaterTest {
    @get:Rule val tmp = TemporaryFolder()
    private val dir by lazy { File(tmp.root, "updates") }

    private fun update(version: String, sha: String = "a".repeat(64)) =
        AppUpdate(version, ReleaseAsset("Zapp-Android-$version-universal.apk", "https://github.com/x/$version", 1000), sha, "page")

    private class Memory : UpdateMemory {
        override var lastCheck = 0L
        override var toldVersion: String? = null
    }

    /** The published versions, as the test sets them. */
    private class Source : UpdateSource {
        /** What `find` answers; an exception is thrown. */
        var published: Any? = null
        var finds = 0
        /** Each download waits for its gate when there is one. */
        val gates = ArrayDeque<CompletableDeferred<Unit>>()
        /** A download that fails with this. */
        var downloadFails: Exception? = null
        /** A download that goes on to its end though cancelled (a block being written). */
        var deaf = false
        val downloaded = mutableListOf<AppUpdate>()

        override suspend fun find(current: String, abis: List<String>): AppUpdate? {
            finds++
            return when (val p = published) {
                is Exception -> throw p
                else -> p as AppUpdate?
            }
        }

        override suspend fun download(update: AppUpdate, dest: File, onProgress: (Long, Long) -> Unit) {
            downloaded += update
            val gate = gates.removeFirstOrNull()
            if (gate != null) { if (deaf) withContext(NonCancellable) { gate.await() } else gate.await() }
            downloadFails?.let { throw it }
            dest.parentFile!!.mkdirs()
            dest.writeText(update.sha256)
            onProgress(1000, 1000)
        }
    }

    private val memory = Memory()
    private val source = Source()
    private var clock = 10 * DAY
    private var refuse: String? = null
    private val opened = mutableListOf<File>()
    private var installerAnswers = true

    private fun TestScope.updater(current: String = "0.40.0") = AppUpdater(
        scope = backgroundScope, dir = dir, currentVersion = current, official = true, abis = listOf("arm64-v8a"),
        memory = memory, source = source, refusal = { refuse },
        open = { opened += it; installerAnswers }, now = { clock },
    ).also { runCurrent() }

    // --- asked by the user --------------------------------------------------------------------

    @Test fun check_newVersion_isOffered_nothingNew_isSaid_failure_isSaid() = runTest {
        val u = updater()
        assertEquals(UpdateState.Idle, u.state.value)

        source.published = update("0.41.0")
        u.check()
        assertEquals(UpdateState.Checking, u.state.value)
        runCurrent()
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)
        assertEquals(clock, memory.lastCheck)

        source.published = null
        u.check(); runCurrent()
        assertEquals(UpdateState.UpToDate, u.state.value)

        source.published = UpdateException("GitHub injoignable. Vérifiez la connexion.")
        u.check(); runCurrent()
        assertEquals(UpdateState.Failed("GitHub injoignable. Vérifiez la connexion."), u.state.value)

        source.published = IllegalStateException("boom")
        u.check(); runCurrent()
        assertEquals(UpdateState.Failed("Vérification impossible."), u.state.value)
    }

    @Test fun check_whileOneIsRunning_asksOnce() = runTest {
        val u = updater()
        u.check(); u.check(); runCurrent()
        assertEquals(1, source.finds)
    }

    // --- on its own, once a day ---------------------------------------------------------------

    @Test fun daily_newVersion_isToldOnce_andAskedOnceADay() = runTest {
        val u = updater()
        source.published = update("0.41.0")
        assertEquals("0.41.0", u.checkIfDue())
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)

        // The same day: GitHub isn't asked again.
        clock += DAY - 1
        assertNull(u.checkIfDue())
        assertEquals(1, source.finds)

        // The day after: asked, the same version isn't told twice, and stays on offer.
        clock += 1
        assertNull(u.checkIfDue())
        assertEquals(2, source.finds)
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)

        // The next version, while the one before is still on offer.
        clock += DAY
        source.published = update("0.42.0")
        assertEquals("0.42.0", u.checkIfDue())
        assertEquals(UpdateState.Available(update("0.42.0")), u.state.value)
    }

    @Test fun daily_nothingNew_saysNothing() = runTest {
        val u = updater()
        assertNull(u.checkIfDue())
        assertEquals(UpdateState.UpToDate, u.state.value)
        assertNull(memory.toldVersion)
    }

    @Test fun daily_githubAway_isSilent_andTriedAgainTheNextTime() = runTest {
        val u = updater()
        source.published = UpdateException("GitHub injoignable.")
        assertNull(u.checkIfDue())
        assertEquals(UpdateState.Idle, u.state.value)
        assertEquals(0L, memory.lastCheck)

        source.published = update("0.41.0")
        assertEquals("0.41.0", u.checkIfDue())
    }

    @Test fun daily_afterTheUsersOwnCheck_waitsADay() = runTest {
        val u = updater()
        u.check(); runCurrent()
        assertNull(u.checkIfDue())
        assertEquals(1, source.finds)
    }

    @Test fun daily_clockSetBack_asksAgain() = runTest {
        val u = updater()
        memory.lastCheck = clock + 5 * DAY
        source.published = update("0.41.0")
        assertEquals("0.41.0", u.checkIfDue())
    }

    @Test fun daily_leavesADownloadAndAReadyFileAlone_andReplacesAFailure() = runTest {
        val u = updater()
        source.published = update("0.41.0")
        u.check(); runCurrent()
        val gate = CompletableDeferred<Unit>().also { source.gates += it }
        u.download(); runCurrent()
        clock += 2 * DAY
        assertNull(u.checkIfDue())
        assertTrue(u.state.value is UpdateState.Downloading)

        gate.complete(Unit); runCurrent()
        assertTrue(u.state.value is UpdateState.Ready)
        assertNull(u.checkIfDue())
        assertTrue(u.state.value is UpdateState.Ready)
        assertEquals(1, source.finds)

        // A failure on screen doesn't hide the next version for as long as the app stays open.
        val v = updater()
        source.published = UpdateException("GitHub injoignable.")
        v.check(); runCurrent()
        assertTrue(v.state.value is UpdateState.Failed)
        clock += 2 * DAY
        source.published = update("0.42.0")
        assertEquals("0.42.0", v.checkIfDue())
        assertEquals(UpdateState.Available(update("0.42.0")), v.state.value)
    }

    // --- downloading --------------------------------------------------------------------------

    private fun TestScope.offered(version: String = "0.41.0"): AppUpdater {
        source.published = update(version)
        return updater().also { it.check(); runCurrent() }
    }

    @Test fun download_endsReady_withTheFile_andNothingElseInTheFolder() = runTest {
        dir.mkdirs()
        File(dir, "zapp-0.41.0.apk.part").writeText("half")
        val u = offered()
        val gate = CompletableDeferred<Unit>().also { source.gates += it }
        u.download()
        assertEquals(UpdateState.Downloading(update("0.41.0"), 0, 1000), u.state.value)
        gate.complete(Unit); runCurrent()

        val file = File(dir, "zapp-0.41.0.apk")
        assertEquals(UpdateState.Ready(update("0.41.0"), file), u.state.value)
        assertEquals(listOf("zapp-0.41.0.apk"), dir.list()!!.toList())
    }

    @Test fun download_whenNothingIsOnOffer_doesNothing() = runTest {
        val u = updater()
        u.download(); runCurrent()
        assertEquals(UpdateState.Idle, u.state.value)
        assertTrue(source.downloaded.isEmpty())
    }

    @Test fun downloadFailed_isSaid_andRetryReadsThePublishedVersionAgain() = runTest {
        val u = offered()
        source.downloadFails = UpdateException("Le fichier téléchargé ne correspond pas à l'empreinte publiée. Il a été supprimé.")
        u.download(); runCurrent()
        assertEquals(
            UpdateState.Failed("Le fichier téléchargé ne correspond pas à l'empreinte publiée. Il a été supprimé.", update("0.41.0")),
            u.state.value,
        )

        // The release was published again meanwhile: other files, another checksum.
        val again = update("0.41.0", sha = "b".repeat(64))
        source.published = again
        source.downloadFails = null
        u.download(); runCurrent()
        assertEquals(UpdateState.Ready(again, File(dir, "zapp-0.41.0.apk")), u.state.value)
        assertEquals(again, source.downloaded.last())
    }

    @Test fun retry_githubAway_keepsTheRetry_versionGone_saysSo() = runTest {
        val u = offered()
        source.downloadFails = IllegalStateException("boom")
        u.download(); runCurrent()
        assertEquals(UpdateState.Failed("Téléchargement impossible.", update("0.41.0")), u.state.value)

        source.published = UpdateException("GitHub injoignable. Vérifiez la connexion.")
        u.download(); runCurrent()
        assertEquals(UpdateState.Failed("GitHub injoignable. Vérifiez la connexion.", update("0.41.0")), u.state.value)

        // No longer published (being replaced): nothing to retry, the user checks again.
        source.published = null
        u.download(); runCurrent()
        val s = u.state.value as UpdateState.Failed
        assertNull(s.update)
        assertTrue(s.message.contains("plus proposée"))
        assertEquals(1, source.downloaded.size)
    }

    @Test fun cancel_goesBackToTheOffer_andRemovesTheFile() = runTest {
        val u = offered()
        source.gates += CompletableDeferred()
        u.download(); runCurrent()
        dir.mkdirs()
        File(dir, "zapp-0.41.0.apk").writeText("partly there")
        u.cancel()
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)
        runCurrent()
        assertEquals(emptyList<String>(), dir.list()!!.toList())
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)
    }

    @Test fun cancelDuringARetry_goesBackToTheFailure_soTheNextTryReadsAgain() = runTest {
        val u = offered()
        source.downloadFails = UpdateException("Téléchargement interrompu. Vérifiez la connexion.")
        u.download(); runCurrent()
        val failed = UpdateState.Failed("Téléchargement interrompu. Vérifiez la connexion.", update("0.41.0"))
        assertEquals(failed, u.state.value)

        source.downloadFails = null
        source.gates += CompletableDeferred()
        u.download(); runCurrent()
        assertTrue(u.state.value is UpdateState.Downloading)
        u.cancel(); runCurrent()
        assertEquals(failed, u.state.value)

        // Published again since: the try after the cancelled one doesn't use what was read before the failure.
        val again = update("0.41.0", sha = "b".repeat(64))
        source.published = again
        u.download(); runCurrent()
        assertEquals(UpdateState.Ready(again, File(dir, "zapp-0.41.0.apk")), u.state.value)
        assertEquals(again, source.downloaded.last())
    }

    @Test fun cancel_whenNothingIsDownloading_doesNothing() = runTest {
        val u = offered()
        u.cancel()
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)
    }

    @Test fun cancelledDownloadThatStillEnds_showsNothing_andTheNextOneKeepsItsFile() = runTest {
        val u = offered()
        source.deaf = true
        val first = CompletableDeferred<Unit>().also { source.gates += it }
        u.download(); runCurrent()
        u.cancel()

        // Asked again at once: the second waits for the first to be gone before making its file.
        val second = CompletableDeferred<Unit>().also { source.gates += it }
        u.download(); runCurrent()
        assertEquals(1, source.downloaded.size)
        assertEquals(UpdateState.Downloading(update("0.41.0"), 0, 1000), u.state.value)

        // The first ends its block after all: it writes a file, shows nothing, and removes its file.
        first.complete(Unit); runCurrent()
        assertEquals(UpdateState.Downloading(update("0.41.0"), 0, 1000), u.state.value)
        assertEquals(2, source.downloaded.size)
        assertEquals(emptyList<String>(), dir.list().orEmpty().toList())

        second.complete(Unit); runCurrent()
        assertEquals(UpdateState.Ready(update("0.41.0"), File(dir, "zapp-0.41.0.apk")), u.state.value)
        assertTrue(File(dir, "zapp-0.41.0.apk").isFile)
    }

    // --- before the installer -----------------------------------------------------------------

    @Test fun downloadedFileRefused_isDeleted_said_andNeverReady() = runTest {
        val u = offered()
        refuse = "Le fichier téléchargé n'est pas Zapp mais une autre application (com.example). Il a été supprimé."
        u.download(); runCurrent()
        assertEquals(UpdateState.Failed(refuse!!), u.state.value)
        assertEquals(emptyList<String>(), dir.list()!!.toList())
        assertFalse(u.install())
        assertTrue(opened.isEmpty())
        // Not offered again as it is: the same file would come back.
        u.download(); runCurrent()
        assertEquals(1, source.downloaded.size)
    }

    @Test fun install_opensTheInstallerOnTheCheckedFile() = runTest {
        val u = offered()
        assertFalse(u.install())
        u.download(); runCurrent()
        assertTrue(u.install())
        assertEquals(listOf(File(dir, "zapp-0.41.0.apk")), opened)
        assertTrue(u.state.value is UpdateState.Ready)

        installerAnswers = false
        assertFalse(u.install())
    }

    @Test fun install_fileGoneSince_goesBackToTheOffer() = runTest {
        val u = offered()
        u.download(); runCurrent()
        File(dir, "zapp-0.41.0.apk").delete()
        assertFalse(u.install())
        assertTrue(opened.isEmpty())
        assertEquals(UpdateState.Available(update("0.41.0")), u.state.value)
    }

    // --- the folder at start ------------------------------------------------------------------

    @Test fun start_removesInstalledVersionsAndUnfinishedDownloads_keepsALaterVersion() = runTest {
        dir.mkdirs()
        listOf("zapp-0.39.0.apk", "zapp-0.40.0.apk", "zapp-0.41.0.apk", "zapp-0.41.0.apk.part", "zapp-0.42.0.apk.part", "other.txt")
            .forEach { File(dir, it).writeText("x") }
        val u = updater(current = "0.40.0")
        assertEquals(listOf("zapp-0.41.0.apk"), dir.list()!!.toList())
        // Kept for the installer that may be reading it, not offered again.
        assertEquals(UpdateState.Idle, u.state.value)
    }

    @Test fun start_withoutAFolder_isFine() = runTest {
        updater()
        assertFalse(dir.exists())
    }

    // --- what may go to the installer ---------------------------------------------------------

    private val installed = ApkIdentity("io.tv2026.android", 40000, setOf("key"))

    @Test fun apk_sameAppSameKeyLaterVersion_mayBeInstalled() {
        assertNull(apkRefusal(installed, ApkIdentity("io.tv2026.android", 41000, setOf("key"))))
    }

    @Test fun apk_unreadable_otherApp_notLater_otherKey_areRefused() {
        assertTrue(apkRefusal(installed, null)!!.contains("lisible"))
        assertTrue(apkRefusal(installed, ApkIdentity("com.example", 41000, setOf("key")))!!.contains("com.example"))
        assertTrue(apkRefusal(installed, ApkIdentity("io.tv2026.android", 40000, setOf("key")))!!.contains("plus récent"))
        assertTrue(apkRefusal(installed, ApkIdentity("io.tv2026.android", 39002, setOf("key")))!!.contains("plus récent"))
        assertTrue(apkRefusal(installed, ApkIdentity("io.tv2026.android", 41000, setOf("other")))!!.contains("même clé"))
        assertTrue(apkRefusal(installed, ApkIdentity("io.tv2026.android", 41000, setOf("key", "other")))!!.contains("même clé"))
    }

    @Test fun apk_deviceThatReadsNoFilesSigners_leavesTheKeyToAndroid_theRestStillCounts() {
        val blind = installed.copy(signers = null)
        assertNull(apkRefusal(blind, ApkIdentity("io.tv2026.android", 41000, null)))
        assertNull(apkRefusal(blind, ApkIdentity("io.tv2026.android", 41000, emptySet())))
        assertNull(apkRefusal(installed.copy(signers = emptySet()), ApkIdentity("io.tv2026.android", 41000, setOf("other"))))
        assertTrue(apkRefusal(blind, ApkIdentity("com.example", 41000, null))!!.contains("com.example"))
        assertTrue(apkRefusal(blind, ApkIdentity("io.tv2026.android", 1, null))!!.contains("plus récent"))
    }

    @Test fun apk_withoutASignature_onADeviceThatReadsThem_isRefused() {
        assertTrue(apkRefusal(installed, ApkIdentity("io.tv2026.android", 41000, emptySet()))!!.contains("signature lisible"))
    }

    // Each list: the signers by the current way, then by the older one.

    @Test fun signers_recentAndroid_readsBothByTheCurrentWay() {
        assertEquals(setOf("key") to setOf("key"), comparableSigners(listOf(setOf("key"), setOf("key")), listOf(setOf("key"), setOf("key"))))
        assertEquals(setOf("key") to setOf("other"), comparableSigners(listOf(setOf("key"), null), listOf(setOf("other"), null)))
    }

    @Test fun signers_whereTheCurrentWayGivesNothingForAFile_usesTheOlderWay() {
        val own = listOf(null, setOf("key"))
        assertEquals(setOf("key") to setOf("key"), comparableSigners(own, listOf(null, setOf("key"))))
        assertEquals(setOf("key") to setOf("other"), comparableSigners(own, listOf(null, setOf("other"))))
        assertEquals(setOf("key") to setOf("key"), comparableSigners(listOf(emptySet(), setOf("key")), listOf(emptySet(), setOf("key"))))
        // Before Android 9 there is only the older way.
        assertEquals(setOf("key") to setOf("other"), comparableSigners(listOf(null, setOf("key")), listOf(null, setOf("other"))))
    }

    @Test fun signers_downloadedFileReadByTheWayThatReadsTheAppsOwn_orNotAtAll() {
        // The app's own file is read, the downloaded one isn't: it has no signature, the device isn't blind.
        assertEquals(setOf("key") to emptySet<String>(), comparableSigners(listOf(setOf("key"), setOf("key")), listOf(null, null)))
        assertEquals(setOf("key") to emptySet<String>(), comparableSigners(listOf(null, setOf("key")), listOf(null, emptySet())))
        assertEquals(setOf("key") to emptySet<String>(), comparableSigners(listOf(null, setOf("key")), emptyList()))
        // Never one way for the app and another for the file.
        assertEquals(setOf("key") to emptySet<String>(), comparableSigners(listOf(setOf("key"), setOf("old")), listOf(null, setOf("old"))))
    }

    @Test fun signers_deviceThatCannotReadEvenItsOwnFile_comparesNothing() {
        assertEquals(null to null, comparableSigners(listOf(null, null), listOf(null, setOf("other"))))
        assertEquals(null to null, comparableSigners(listOf(emptySet(), null), listOf(setOf("other"), null)))
        assertEquals(null to null, comparableSigners(emptyList(), listOf(setOf("other"))))
    }

    @Test fun signers_andRefusal_together_otherKeyWhereOnlyTheOlderWayAnswers_isRefusedWithTheReason() {
        val (mine, theirs) = comparableSigners(listOf(null, setOf("key")), listOf(null, setOf("other")))
        val why = apkRefusal(installed.copy(signers = mine), ApkIdentity("io.tv2026.android", 41000, theirs))
        assertTrue(why!!.contains("même clé"))
    }

    private companion object {
        const val DAY = 24L * 3600 * 1000
    }
}
