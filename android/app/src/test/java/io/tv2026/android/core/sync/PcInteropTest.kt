package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressDao
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.WatchedEntity
import io.tv2026.android.core.security.ProviderStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * A live exchange between this app's real [SyncNode] and the PC app's implementation of the
 * same protocol (`src/main/household/`), over sockets on this machine: pairing in both
 * directions, sync in both directions, a removal made on each side, the same key changed on
 * both (the later wins, then the greater device id), more than one page each way, awkward
 * text, a command, a wrong code — then providers through the real [ProviderSource] of each
 * app: same identity, same text, the password to the character, a change and a removal — then
 * resume points and "Vu" marks through the real [ProgressSource] and [WatchedSource]: read by
 * the other app, carried on there, finished, removed.
 *
 * This is the only check of the encrypted channel between the two implementations (session
 * keys, nonces, sealed frames, messages): the shared vector file pins none of that.
 *
 * Skipped unless asked for, because it needs the PC project's dependencies installed (Node
 * and `pnpm install` at the repository root). From `android/`:
 *
 *     HOUSEHOLD_PC_PEER=1 ./gradlew cleanTestDebugUnitTest testDebugUnitTest --tests "*PcInteropTest"
 *
 * The PC half is `test/main/household/interopPeer.test.ts`; the two take turns by leaving
 * small files in a temporary folder.
 */
class PcInteropTest {
    private open class Records : SyncDao() {
        val rows = linkedMapOf<Pair<String, String>, SyncRecordEntity>()
        override suspend fun all(type: String) = rows.values.filter { it.type == type }
        override suspend fun get(type: String, key: String) = rows[type to key]
        override suspend fun since(since: Long, limit: Int) = rows.values.filter { it.seq > since }.sortedBy { it.seq }.take(limit)
        override suspend fun pending() = rows.values.filter { it.pending }
        override suspend fun maxSeq() = rows.values.maxOfOrNull { it.seq } ?: 0
        override suspend fun upsert(row: SyncRecordEntity) { rows[row.type to row.key] = row }
        override suspend fun put(r: SyncRecord, pending: Boolean) {
            upsert(SyncRecordEntity(r.type, r.key, r.value, r.updatedAt, r.origin, maxSeq() + 1, pending))
        }
        override suspend fun applied(type: String, key: String) { rows[type to key]?.let { rows[type to key] = it.copy(pending = false) } }
        override suspend fun clear() = rows.clear()
        override suspend fun clearTypes(types: List<String>) { rows.keys.removeAll { it.first in types } }
        override suspend fun allProgress() = emptyList<ProgressEntity>()
        override suspend fun allWatched() = emptyList<WatchedEntity>()
        override suspend fun deleteWatched(kind: MediaKind, id: Long) {}
    }

    /** This app's two tables of films and episodes, in memory. */
    private class Media : ProgressDao() {
        val progress = java.util.concurrent.ConcurrentHashMap<Pair<MediaKind, Long>, ProgressEntity>()
        val watched = java.util.concurrent.ConcurrentHashMap<Pair<MediaKind, Long>, WatchedEntity>()
        val records = object : Records() {
            override suspend fun allProgress() = progress.values.toList()
            override suspend fun allWatched() = watched.values.toList()
            override suspend fun deleteWatched(kind: MediaKind, id: Long) { watched.remove(kind to id) }
        }
        override suspend fun get(kind: MediaKind, id: Long) = progress[kind to id]
        override fun observe(kind: MediaKind, id: Long) = emptyFlow<ProgressEntity?>()
        override fun observeAll(kind: MediaKind) = emptyFlow<List<ProgressEntity>>()
        override fun observeRecent(limit: Int) = emptyFlow<List<ProgressEntity>>()
        override suspend fun upsert(row: ProgressEntity) { progress[row.kind to row.mediaId] = row }
        override suspend fun delete(kind: MediaKind, id: Long) { progress.remove(kind to id) }
        override suspend fun upsertWatched(row: WatchedEntity) { watched[row.kind to row.mediaId] = row }
        override fun observeWatchedEpisodes(seriesId: Long) = emptyFlow<List<WatchedEntity>>()
        override suspend fun deleteSeriesEpisodes(seriesId: Long) = throw UnsupportedOperationException()
        override suspend fun deleteOlderEpisodes(seriesId: Long, before: Long) = throw UnsupportedOperationException()
    }

    private class Values(override val type: String) : SyncSource {
        val data = java.util.concurrent.ConcurrentHashMap<String, String>()
        /** When a value changed, where the test decides it (a conflict, a tie). */
        val times = java.util.concurrent.ConcurrentHashMap<String, Long>()
        override suspend fun snapshot() = data.mapValues { SyncSource.Local(it.value, times[it.key]) }
        override suspend fun apply(key: String, value: String?): Boolean {
            if (value == null) data.remove(key) else data[key] = value
            return true
        }
    }

    private class Store(override val device: DeviceInfo) : NodeStore {
        @Volatile var h: Household? = null
        val cursors = java.util.concurrent.ConcurrentHashMap<String, Long>()
        val seenPeers = java.util.concurrent.ConcurrentHashMap<String, Pair<String, Int>>()
        override fun household() = h
        override fun join(h: Household) { this.h = h }
        override fun epoch() = "e-" + device.id
        override fun cursor(peer: String, epoch: String) = cursors["$peer/$epoch"] ?: 0
        override fun setCursor(peer: String, epoch: String, seq: Long) { cursors["$peer/$epoch"] = seq }
        override fun seen(peer: DeviceInfo, host: String, port: Int) { seenPeers[peer.id] = host to port }
    }

    private class Device(info: DeviceInfo) {
        val providers = Values(SyncTypes.PROVIDER)
        val progress = Values(SyncTypes.PROGRESS)
        val engine = SyncEngine(Records(), listOf(providers, progress), { info.id })
        val store = Store(info)
    }

    private companion object {
        /** A date both sides give to the values they disagree on (the same in interopPeer.test.ts). */
        const val CONFLICT_AT = 2_000_000_000_000L
        const val AWKWARD_KEY = "A|\"k\\\u2028\uD83D\uDE00|"
        const val AWKWARD = "\"guillemets\" \\ barre \u2028 ligne \uD83D\uDE00 é€ "

        /** The two providers of step 4 (the same in interopPeer.test.ts). No real name or address. */
        val PC_ACCOUNT = ProviderSource.Account("Salon \"PC\"", "http://panel.example:8080", "user pc", " p\"\\ é€ \uD83D\uDE00 ")
        val TABLET_ACCOUNT = ProviderSource.Account("Tablette", "http://Box.example/portail", "user-tab", "\tmot de passe\u2028 ")
    }

    private lateinit var dir: File
    private lateinit var pc: Process

    private fun log() = File(dir, "pc.log").takeIf { it.exists() }?.readText().orEmpty()

    /** What the PC side wrote under [name]; fails with its output if it stopped first. */
    private fun waitFor(name: String): JsonObject {
        val file = File(dir, name)
        repeat(900) {
            if (file.exists()) return Json.parseToJsonElement(file.readText()).jsonObject
            if (!pc.isAlive) fail("the PC side stopped before writing $name:\n${log()}")
            Thread.sleep(100)
        }
        fail("the PC side never wrote $name:\n${log()}")
        throw IllegalStateException()
    }

    private fun say(name: String, json: String) {
        val tmp = File(dir, "$name.tmp")
        tmp.writeText(json)
        assertTrue(tmp.renameTo(File(dir, name)))
    }

    @Test fun realNode_pairsAndSyncsWithThePcImplementation_bothWays() = runBlocking {
        assumeTrue("set HOUSEHOLD_PC_PEER=1 to run the live exchange with the PC app", System.getenv("HOUSEHOLD_PC_PEER") == "1")
        // Unit tests run from android/app.
        val root = File("../..").canonicalFile
        assertTrue("PC dependencies missing: run pnpm install at the repository root", File(root, "node_modules").isDirectory)
        dir = java.nio.file.Files.createTempDirectory("household-interop").toFile()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val box = Device(DeviceInfo("box", "Box du salon", tv = true))
        var paired: DeviceInfo? = null
        val nodeBox = SyncNode(box.store, box.engine, onPaired = { paired = it }, allowLoopback = true)
        pc = ProcessBuilder("npx", "vitest", "run", "test/main/household/interopPeer.test.ts")
            .directory(root)
            .redirectErrorStream(true)
            .redirectOutput(File(dir, "pc.log"))
            .apply { environment()["HOUSEHOLD_PEER_DIR"] = dir.path }
            .start()
        try {
            // 1. The PC types this node's code, then syncs with it.
            box.providers.data["acc"] = "mot de passe é€"
            box.progress.data["M|acc|1"] = "film de la box"
            val port = nodeBox.serve(scope, 0)
            nodeBox.startPairing("314159", 60_000)
            say("android-ready.json", """{"port":$port,"code":"314159"}""")

            val pcPort = waitFor("pc-paired.json").getValue("port").jsonPrimitive.int
            assertEquals(DeviceInfo("pc", "pc"), paired)
            assertNotNull(box.store.h)
            assertEquals("127.0.0.1" to pcPort, box.store.seenPeers["pc"])
            assertEquals("film du PC", box.progress.data["M|acc|2"])

            // 2. This node calls the PC's server: a change, a removal, then commands.
            box.progress.data["M|acc|3"] = "plus tard, sur la box"
            box.progress.data.remove("M|acc|1")
            // The same keys changed on both sides before they meet (the PC did its half before
            // writing pc-paired.json): the later one wins, whichever side it is on, and at the
            // same millisecond the greater device id ("pc" > "box").
            fun both(key: String, at: Long) { box.progress.data[key] = "de la box"; box.progress.times[key] = at }
            both("C|pc-later", CONFLICT_AT + 5)
            both("C|box-later", CONFLICT_AT + 10)
            both("C|tie", CONFLICT_AT + 7)
            // More than one page each way (a page is 500 records), and text that is awkward to
            // carry: quotes, a backslash, a line separator, a character outside the basic plane.
            repeat(600) { box.progress.data["P|box|$it"] = "box $it" }
            box.progress.data[AWKWARD_KEY + "box"] = AWKWARD + "box"
            assertTrue(box.engine.scan())
            assertEquals("pc", nodeBox.syncWith("127.0.0.1", pcPort).id)
            assertEquals("plus tard, sur le PC", box.progress.data["M|acc|4"])
            assertFalse("removed on the PC, so removed here", box.progress.data.containsKey("M|acc|2"))
            assertEquals("du PC", box.progress.data["C|pc-later"])
            assertEquals("de la box", box.progress.data["C|box-later"])
            assertEquals("du PC", box.progress.data["C|tie"])
            assertEquals(1100, box.progress.data.keys.count { it.startsWith("P|pc|") })
            assertEquals("pc 1099", box.progress.data["P|pc|1099"])
            assertEquals(AWKWARD + "pc", box.progress.data[AWKWARD_KEY + "pc"])
            assertFalse("what came from the PC isn't sent back as a change", box.engine.scan())
            nodeBox.send("127.0.0.1", pcPort, "lecture")
            try { nodeBox.send("127.0.0.1", pcPort, "refuse"); fail() } catch (e: SyncException) { assertEquals("Refus du PC", e.message) }
            say("android-synced.json", "{}")

            // 3. A PC shows a code: a wrong one is refused, the right one joins its household.
            val hosting = waitFor("pc-hosting.json")
            val hostPort = hosting.getValue("port").jsonPrimitive.int
            val code = hosting.getValue("code").jsonPrimitive.content
            val phone = Device(DeviceInfo("phone", "Téléphone"))
            phone.progress.data["M|acc2|9"] = "film du téléphone"
            phone.engine.scan()
            val nodePhone = SyncNode(phone.store, phone.engine, allowLoopback = true)
            try { nodePhone.pair("127.0.0.1", hostPort, "000000"); fail() } catch (e: PairException) {
                assertEquals("Code incorrect", e.message)
                assertTrue(e.guessed)
            }
            assertEquals(null, phone.store.h)
            assertEquals(DeviceInfo("pc2", "pc2"), nodePhone.pair("127.0.0.1", hostPort, code))
            assertEquals(32, phone.store.h!!.key.size)
            assertEquals("pc2", nodePhone.syncWith("127.0.0.1", hostPort).id)
            assertEquals("secret du PC", phone.providers.data["acc2"])
            assertEquals("épisode du PC", phone.progress.data["E|acc2|7"])
            say("android-joined.json", "{}")

            // 4. Providers, through the real source of each app: one set up on each side, the
            //    password kept to the character, a change and a removal made on the PC.
            val third = waitFor("pc-providers.json")
            val thirdPort = third.getValue("port").jsonPrimitive.int
            val pcIdentity = third.getValue("identity").jsonPrimitive.content
            assertEquals("both apps give a provider the same identity", ProviderStore.identityOf(PC_ACCOUNT.baseUrl, PC_ACCOUNT.username), pcIdentity)
            val saved = java.util.concurrent.ConcurrentHashMap<String, ProviderSource.Account>()
            val tabletInfo = DeviceInfo("tablet", "Tablette")
            lateinit var tabletEngine: SyncEngine
            val source = ProviderSource(
                list = { saved.map { it.value.copy(identity = it.key) } },
                save = { identity, a -> saved[identity] = a },
                remove = { saved.remove(it) },
                held = { tabletEngine.heldValue(SyncTypes.PROVIDER, it) },
            )
            tabletEngine = SyncEngine(Records(), listOf(source), { tabletInfo.id })
            val tabletStore = Store(tabletInfo)
            val nodeTablet = SyncNode(tabletStore, tabletEngine, allowLoopback = true)
            // Typed with a capital in the scheme, as a person might.
            val mine = ProviderStore.identityOf(TABLET_ACCOUNT.baseUrl, TABLET_ACCOUNT.username)
            saved[mine] = TABLET_ACCOUNT.copy(baseUrl = "Http://Box.example/portail")
            assertTrue(tabletEngine.scan())
            assertEquals(DeviceInfo("pc3", "pc3"), nodeTablet.pair("127.0.0.1", thirdPort, third.getValue("code").jsonPrimitive.content))
            assertEquals("pc3", nodeTablet.syncWith("127.0.0.1", thirdPort).id)
            assertEquals("the PC's provider, to the character", PC_ACCOUNT, saved[pcIdentity])
            assertFalse("and it is written back as the PC wrote it", tabletEngine.scan())
            say("android-providers.json", """{"identity":"$mine"}""")

            waitFor("pc-providers-changed.json")
            assertEquals("pc3", nodeTablet.syncWith("127.0.0.1", thirdPort).id)
            assertEquals("renamed on the PC", TABLET_ACCOUNT.copy(name = "Renommé sur le PC"), saved[mine])
            assertFalse("removed on the PC, so removed here", saved.containsKey(pcIdentity))
            assertFalse(tabletEngine.scan())
            say("android-providers-done.json", "{}")

            // 5. Resume points and "Vu" marks, through the real sources of each app.
            val fourth = waitFor("pc-watching.json")
            val fourthPort = fourth.getValue("port").jsonPrimitive.int
            val account = fourth.getValue("identity").jsonPrimitive.content
            val at = fourth.getValue("at").jsonPrimitive.long
            fun minutes(n: Int) = at + n * 60_000L
            val ids = object : Identities {
                override fun identity(provider: Int) = account.takeIf { provider == 3 }
                override fun idOf(identity: String) = 3.takeIf { identity == account }
            }
            fun id(remote: Long) = ProviderIds.global(3, remote)
            val media = Media()
            fun film(remote: Long) = media.progress[MediaKind.MOVIE to id(remote)]
            fun episode(remote: Long) = media.progress[MediaKind.EPISODE to id(remote)]
            fun isWatched(kind: MediaKind, remote: Long) = media.watched.containsKey(kind to id(remote))
            val ofTv = ProgressEntity(MediaKind.MOVIE, id(9), 90_500, 6_000_000, "Film de la TV", at, "mp4")
            val episodeOfTv = ProgressEntity(
                MediaKind.EPISODE, id(41), 300_000, 1_500_000, "Série é€", at, "mkv",
                "S2 É5 · Le titre", id(5), "http://img.example/41.jpg",
            )
            media.upsert(ofTv)
            media.upsert(episodeOfTv)
            media.upsertWatched(WatchedEntity(MediaKind.EPISODE, id(42), id(5), at))
            // Started on both sides before they meet: the last one watched stands.
            media.upsert(ProgressEntity(MediaKind.MOVIE, id(11), 100_000, 5_400_000, "Film 11", at, "mkv"))
            media.upsert(ProgressEntity(MediaKind.MOVIE, id(12), 2_000_000, 5_400_000, "Film 12", minutes(10), "mkv"))
            val tvInfo = DeviceInfo("tv", "TV", tv = true)
            val tvEngine = SyncEngine(
                media.records,
                listOf(ProgressSource(media.records, media, ids), WatchedSource(media.records, media, ids)),
                { tvInfo.id },
            )
            val nodeTv = SyncNode(Store(tvInfo), tvEngine, allowLoopback = true)
            assertTrue(tvEngine.scan())
            assertEquals(DeviceInfo("pc4", "pc4"), nodeTv.pair("127.0.0.1", fourthPort, fourth.getValue("code").jsonPrimitive.content))
            nodeTv.syncWith("127.0.0.1", fourthPort)
            assertEquals(
                ProgressEntity(MediaKind.MOVIE, id(7), 1_200_000, 5_400_000, "Film \"du PC\"", at, "mkv", image = "http://img.example/7.jpg"),
                film(7),
            )
            assertEquals(
                ProgressEntity(MediaKind.EPISODE, id(31), 600_500, 2_400_000, "Série du PC", at, "mkv", "S1 É3", id(4)),
                episode(31),
            )
            assertTrue(isWatched(MediaKind.MOVIE, 8))
            assertEquals(3_000_000L, film(11)!!.positionMs)
            assertEquals(2_000_000L, film(12)!!.positionMs)
            assertFalse("nothing is sent back as a change", tvEngine.scan())
            say("android-watching.json", "{}")

            waitFor("pc-watching-changed.json")
            nodeTv.syncWith("127.0.0.1", fourthPort)
            assertEquals("carried on on the PC, its line kept", episodeOfTv.copy(positionMs = 420_000, updatedAt = minutes(20)), episode(41))
            assertEquals("finished on the PC: no longer resumed", null, film(9))
            assertTrue(isWatched(MediaKind.MOVIE, 9))
            assertFalse("un-marked on the PC", isWatched(MediaKind.EPISODE, 42))
            // Removed, finished and carried on here.
            media.delete(MediaKind.MOVIE, id(7))
            media.upsert(episode(31)!!.copy(positionMs = 2_400_000, updatedAt = minutes(30), finished = true))
            media.upsertWatched(WatchedEntity(MediaKind.EPISODE, id(31), id(4), minutes(30)))
            media.upsert(film(11)!!.copy(positionMs = 3_300_000, updatedAt = minutes(30)))
            assertTrue(tvEngine.scan())
            nodeTv.syncWith("127.0.0.1", fourthPort)
            assertFalse(tvEngine.scan())
            say("android-watching-done.json", "{}")

            waitFor("pc-watching-again.json")
            // "Vu" marks: started again on either side, un-marked, a resume point removed under one.
            assertEquals(id(4), media.watched[MediaKind.EPISODE to id(32)]!!.parentId)
            media.upsert(film(12)!!.copy(positionMs = 2_500_000, updatedAt = minutes(50)))
            media.upsert(ProgressEntity(MediaKind.MOVIE, id(10), 700_000, 5_400_000, "Film 10", minutes(40), "mkv"))
            assertTrue(tvEngine.scan())
            nodeTv.syncWith("127.0.0.1", fourthPort)
            media.delete(MediaKind.MOVIE, id(10))
            media.upsert(ProgressEntity(MediaKind.MOVIE, id(8), 500_000, 5_400_000, "Film 8", minutes(40), "mkv"))
            media.watched.remove(MediaKind.MOVIE to id(9))
            media.upsert(ProgressEntity(MediaKind.EPISODE, id(43), 0, 0, "Série é€", minutes(40), "mkv", "S2 É7", id(5)))
            assertTrue(tvEngine.scan())
            nodeTv.syncWith("127.0.0.1", fourthPort)
            assertEquals("further on the PC", 2_700_000L, film(12)!!.positionMs)
            assertEquals("removed on the PC", null, film(11))
            assertEquals("started again on the PC", 60_000L, episode(31)!!.positionMs)
            assertFalse(episode(31)!!.finished)
            assertTrue("started again is not un-marked", isWatched(MediaKind.EPISODE, 31))
            assertTrue(isWatched(MediaKind.MOVIE, 8))
            assertEquals(500_000L, film(8)!!.positionMs)
            assertFalse(tvEngine.scan())
            say("android-watching-again.json", "{}")

            waitFor("pc-done.json")
            assertTrue("the PC side did not finish:\n${log()}", pc.waitFor(60, TimeUnit.SECONDS))
            assertEquals("the PC side failed:\n${log()}", 0, pc.exitValue())
        } finally {
            pc.destroy()
            nodeBox.stop()
            scope.cancel()
            dir.deleteRecursively()
        }
    }
}
