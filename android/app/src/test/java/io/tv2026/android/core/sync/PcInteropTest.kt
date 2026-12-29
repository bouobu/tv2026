package io.tv2026.android.core.sync

import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.WatchedEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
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
 * directions, sync in both directions, a removal, a command, a wrong code.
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
    private class Records : SyncDao() {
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

    private class Values(override val type: String) : SyncSource {
        val data = java.util.concurrent.ConcurrentHashMap<String, String>()
        override suspend fun snapshot() = data.mapValues { SyncSource.Local(it.value) }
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
            assertTrue(box.engine.scan())
            assertEquals("pc", nodeBox.syncWith("127.0.0.1", pcPort).id)
            assertEquals("plus tard, sur le PC", box.progress.data["M|acc|4"])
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
