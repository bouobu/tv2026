package io.tv2026.android.core.sync

import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.WatchedEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** In-memory sync_records. */
internal class FakeSyncDao : SyncDao() {
    val rows = linkedMapOf<Pair<String, String>, SyncRecordEntity>()
    val progress = linkedMapOf<Pair<MediaKind, Long>, ProgressEntity>()
    val watched = linkedMapOf<Pair<MediaKind, Long>, WatchedEntity>()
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
    override suspend fun allProgress() = progress.values.toList()
    override suspend fun allWatched() = watched.values.toList()
    override suspend fun deleteWatched(kind: MediaKind, id: Long) { watched.remove(kind to id) }
}

/** A key/value store standing for one kind of local data. */
private class MapSource(override val type: String) : SyncSource {
    val data = linkedMapOf<String, String>()
    /** Keys that can't be applied yet (their provider is missing). */
    val blocked = mutableSetOf<String>()
    override suspend fun snapshot() = data.mapValues { SyncSource.Local(it.value) }
    override suspend fun apply(key: String, value: String?): Boolean {
        if (key in blocked) return false
        if (value == null) data.remove(key) else data[key] = value
        return true
    }
}

private class Device(val name: String, var clock: Long = 1000) {
    val dao = FakeSyncDao()
    val providers = MapSource(SyncTypes.PROVIDER)
    val progress = MapSource(SyncTypes.PROGRESS)
    val box = object : SyncEngine.ValueBox {
        override fun seal(plain: String) = "sealed:" + plain.reversed()
        override fun open(sealed: String) = sealed.removePrefix("sealed:").reversed()
    }
    val engine = SyncEngine(dao, listOf(providers, progress), { name }, { clock++ }, box)
    val store = MemStore(DeviceInfo(name, name))
}

private class MemStore(override val device: DeviceInfo) : NodeStore {
    var h: Household? = null
    val cursors = mutableMapOf<String, Long>()
    val seenPeers = mutableMapOf<String, Pair<String, Int>>()
    override fun household() = h
    override fun join(h: Household) { this.h = h }
    override fun epoch() = "e-" + device.id
    override fun cursor(peer: String, epoch: String) = cursors["$peer/$epoch"] ?: 0
    override fun setCursor(peer: String, epoch: String, seq: Long) { cursors["$peer/$epoch"] = seq }
    override fun seen(peer: DeviceInfo, host: String, port: Int) { seenPeers[peer.id] = host to port }
}

class SyncTest {
    private suspend fun exchange(a: Device, b: Device) {
        // What a node does on the wire, without it: b pulls a's records.
        b.engine.merge(a.engine.since(0).first)
    }

    @Test fun scan_thenMerge_copiesAndRemoves() = runBlocking {
        val a = Device("a"); val b = Device("b")
        a.progress.data["M|p|1"] = "10"
        assertTrue(a.engine.scan())
        assertFalse("nothing new", a.engine.scan())
        exchange(a, b)
        assertEquals("10", b.progress.data["M|p|1"])
        assertFalse("applied values aren't sent back as changes", b.engine.scan())

        a.progress.data.remove("M|p|1")
        assertTrue(a.engine.scan())
        exchange(a, b)
        assertNull(b.progress.data["M|p|1"])
    }

    @Test fun latestChangeWins_bothWays() = runBlocking {
        val a = Device("a", clock = 1000); val b = Device("b", clock = 5000)
        a.progress.data["k"] = "from a"
        a.engine.scan()
        b.progress.data["k"] = "from b"
        b.engine.scan()
        exchange(a, b); exchange(b, a)
        assertEquals("from b", a.progress.data["k"])
        assertEquals("from b", b.progress.data["k"])
    }

    @Test fun missingProvider_waits_thenApplied_andNotRemovedMeanwhile() = runBlocking {
        val a = Device("a"); val b = Device("b")
        a.progress.data["M|p|1"] = "10"
        a.engine.scan()
        b.progress.blocked += "M|p|1"
        exchange(a, b)
        assertNull(b.progress.data["M|p|1"])
        assertFalse("a waiting record isn't taken as removed here", b.engine.scan())
        b.progress.blocked.clear()
        b.engine.retryPending()
        assertEquals("10", b.progress.data["M|p|1"])
    }

    @Test fun passwordsAreStoredSealed() = runBlocking {
        val a = Device("a")
        a.providers.data["id1"] = "secret"
        a.engine.scan()
        assertEquals("sealed:terces", a.dao.rows[SyncTypes.PROVIDER to "id1"]!!.value)
        assertEquals("secret", a.engine.since(0).first.single().value)
        assertFalse(a.engine.scan())
    }

    @Test fun progressSource_roundTrip_isStable() = runBlocking {
        val ids = object : Identities {
            override fun identity(provider: Int) = if (provider == 0) "acc0" else null
            override fun idOf(identity: String) = if (identity == "acc0") 0 else null
        }
        val dao = FakeSyncDao()
        val written = mutableListOf<ProgressEntity>()
        val row = ProgressEntity(MediaKind.EPISODE, 42, 1000, 2000, "Série", 77, "mkv", "S1 É2", 7, "img", false)
        dao.progress[row.kind to row.mediaId] = row
        val source = ProgressSource(dao, FakeProgressDao(written), ids)
        val snap = source.snapshot()
        assertEquals(setOf("E|acc0|42"), snap.keys)
        assertTrue(source.apply("E|acc0|42", snap.values.single().value))
        assertEquals(row, written.single())
        assertFalse("unknown provider", source.apply("E|other|42", snap.values.single().value))
    }

    @Test fun pake_sameCode_agrees_otherCode_doesNot() {
        val s = Pake.Session("123456", client = false)
        val c = Pake.Session("123456", client = true)
        val ks = s.keys(c.message)!!; val kc = c.keys(s.message)!!
        assertTrue(ks.clientConfirm().contentEquals(kc.clientConfirm()))
        assertTrue(ks.enc.contentEquals(kc.enc))
        val wrong = Pake.Session("654321", client = true)
        assertFalse(s.keys(wrong.message)!!.clientConfirm().contentEquals(wrong.keys(s.message)!!.clientConfirm()))
        assertNull("not a group element", s.keys(ByteArray(256)))
    }

    @Test fun nodes_pairThenSyncBothWays_overSockets() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val a = Device("box"); val b = Device("phone")
        var paired: DeviceInfo? = null
        val nodeA = SyncNode(a.store, a.engine, onPaired = { paired = it }, allowLoopback = true)
        val nodeB = SyncNode(b.store, b.engine, allowLoopback = true)
        try {
            val port = nodeA.serve(scope, 0)
            nodeA.startPairing("111111", 60_000)
            try { nodeB.pair("127.0.0.1", port, "222222"); fail() } catch (e: SyncException) { assertEquals("Code incorrect", e.message) }
            assertNull(b.store.h)
            assertEquals("box", nodeB.pair("127.0.0.1", port, "111111").id)
            assertEquals("phone", paired?.id)
            assertNotNull(a.store.h)
            assertTrue(a.store.h!!.key.contentEquals(b.store.h!!.key))

            a.providers.data["acc"] = "password"
            a.progress.data["M|acc|1"] = "a's film"
            a.engine.scan()
            b.progress.data["M|acc|2"] = "b's film"
            b.engine.scan()
            nodeB.syncWith("127.0.0.1", port)
            assertEquals("password", b.providers.data["acc"])
            assertEquals("a's film", b.progress.data["M|acc|1"])
            assertEquals("b's film", a.progress.data["M|acc|2"])

            // Again: nothing to move; a device of another household is refused.
            assertFalse(b.engine.scan())
            nodeB.syncWith("127.0.0.1", port)
            val c = Device("other")
            c.store.h = Household.create()
            try { SyncNode(c.store, c.engine, allowLoopback = true).syncWith("127.0.0.1", port); fail() } catch (_: SyncException) { }
            // Loopback is for tests: a release build refuses it both ways.
            try { SyncNode(b.store, b.engine).syncWith("127.0.0.1", port); fail() } catch (e: SyncException) { assertEquals("Adresse hors du réseau local", e.message) }
        } finally {
            nodeA.stop(); scope.cancel()
        }
    }

    @Test fun pairing_fiveWrongCodes_lockTheCode_evenInParallel() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val a = Device("box"); val b = Device("phone")
        val closed = java.util.concurrent.atomic.AtomicInteger(0)
        val nodeA = SyncNode(a.store, a.engine, onPairingClosed = { closed.incrementAndGet() }, allowLoopback = true)
        val nodeB = SyncNode(b.store, b.engine, allowLoopback = true)
        try {
            val port = nodeA.serve(scope, 0)
            // A second serve() keeps the same server.
            assertEquals(port, nodeA.serve(scope, 0))
            nodeA.startPairing("111111", 60_000)
            // Two waves of 4 at once (the server takes 4 connections at a time, and frees a
            // place just after its answer: the next wave would be dropped without a try).
            val wrong = (0 until 2).flatMap { wave ->
                nodeA.awaitFreePlaces()
                (0 until 4).map { i ->
                    scope.async { runCatching { nodeB.pair("127.0.0.1", port, "2222%d%d".format(wave, i)) }.exceptionOrNull() }
                }.awaitAll()
            }
            assertTrue(wrong.all { it is SyncException })
            assertEquals(1, closed.get())
            // Even the right code is refused now.
            nodeA.awaitFreePlaces()
            val e = runCatching { nodeB.pair("127.0.0.1", port, "111111") }.exceptionOrNull()
            assertTrue(e is PairException && !e.guessed)
            assertNull(b.store.h)
        } finally {
            nodeA.stop(); scope.cancel()
        }
    }

    /** Waits until the server has all its places free. */
    private suspend fun SyncNode.awaitFreePlaces() {
        val slots = SyncNode::class.java.getDeclaredField("slots").apply { isAccessible = true }.get(this) as Semaphore
        withTimeout(10_000) { while (slots.availablePermits < 4) delay(5) }
    }

    /**
     * Connections arriving together once the tries are used up each close the code: the closing
     * is said once. Many rounds, because only the right interleaving of two of them shows it.
     */
    @Test fun pairing_closedByManyConnectionsAtOnce_isSignalledOnce() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val a = Device("box"); val b = Device("phone")
        val closed = java.util.concurrent.atomic.AtomicInteger(0)
        val nodeA = SyncNode(a.store, a.engine, onPairingClosed = { closed.incrementAndGet() }, allowLoopback = true)
        val nodeB = SyncNode(b.store, b.engine, allowLoopback = true)
        try {
            val port = nodeA.serve(scope, 0)
            var signalled = 0
            repeat(400) { round ->
                closed.set(0)
                // The five tries already taken: every connection from here closes the code.
                nodeA.startPairing("111111", 60_000).attempts.set(5)
                val refused = (0 until 4).map {
                    scope.async { runCatching { nodeB.pair("127.0.0.1", port, "222222") }.exceptionOrNull() }
                }.awaitAll()
                assertTrue(refused.none { it == null })
                // The server gives a connection's place back after answering it: one of this round
                // may find none left and be dropped unanswered. So not "exactly once" each round;
                // never twice, and (below) signalled in nearly every round.
                assertTrue("round $round: signalled ${closed.get()} times", closed.get() <= 1)
                signalled += closed.get()
            }
            assertTrue("signalled in $signalled rounds of 400", signalled >= 300)
        } finally {
            nodeA.stop(); scope.cancel()
        }
    }

    @Test fun lanAddresses() {
        fun lan(s: String, loopback: Boolean = false) = isLanAddress(java.net.InetAddress.getByName(s), loopback)
        assertTrue(lan("192.168.1.20")); assertTrue(lan("10.0.2.2")); assertTrue(lan("172.20.0.5"))
        assertTrue(lan("169.254.3.4")); assertTrue(lan("fe80::1")); assertTrue(lan("fd12:3456::1"))
        assertTrue(lan("::ffff:192.168.1.20"))
        assertFalse(lan("8.8.8.8")); assertFalse(lan("100.64.0.1")); assertFalse(lan("2a01:cb00::1"))
        assertFalse(lan("::ffff:8.8.8.8")); assertFalse(lan("172.32.0.1"))
        assertFalse(lan("127.0.0.1")); assertTrue(lan("127.0.0.1", loopback = true))
    }

    @Test fun gcm_emptyMessage_opens() {
        val key = ByteArray(32) { it.toByte() }
        assertEquals(0, Gcm.open(key, Gcm.seal(key, ByteArray(0))).size)
    }

    @Test fun unreadableSealedValue_isNeverSentAsARemoval() = runBlocking {
        val a = Device("a")
        a.providers.data["acc"] = "password"
        a.engine.scan()
        // The key of the sealed values is lost: the row can't be opened any more.
        val broken = object : SyncEngine.ValueBox {
            override fun seal(plain: String) = "new:$plain"
            override fun open(sealed: String) = if (sealed.startsWith("new:")) sealed.removePrefix("new:") else null
        }
        val engine = SyncEngine(a.dao, listOf(a.providers, a.progress), { "a" }, { a.clock++ }, broken)
        assertTrue(engine.since(0).first.none { it.type == SyncTypes.PROVIDER && it.value == null })
        // The next scan records the local value again, readable.
        assertTrue(engine.scan())
        assertEquals("password", engine.since(0).first.single { it.type == SyncTypes.PROVIDER }.value)
    }
    @Test fun titleChoice_waitsForItsProvider_thenApplied() = runBlocking {
        val kind = io.tv2026.android.core.db.CatalogKind.SERIES
        val row = io.tv2026.android.core.data.TitleChoiceEntity(kind, io.tv2026.android.core.data.ProviderIds.global(3, 712), "fr|Français", null, 50, 40, 0)
        var tvHasIt = false
        val phoneIds = object : Identities {
            override fun identity(provider: Int) = if (provider == 3) "acc" else null
            override fun idOf(identity: String) = if (identity == "acc") 3 else null
        }
        val tvIds = object : Identities {
            override fun identity(provider: Int) = if (tvHasIt && provider == 1) "acc" else null
            override fun idOf(identity: String) = if (tvHasIt && identity == "acc") 1 else null
        }
        val got = mutableListOf<io.tv2026.android.core.data.TitleChoiceEntity>()
        var clock = 1000L
        val box = object : SyncEngine.ValueBox { override fun seal(plain: String) = plain; override fun open(sealed: String) = sealed }
        val phone = SyncEngine(FakeSyncDao(), listOf(TitleChoiceSource({ listOf(row) }, { }, { _, _ -> }, phoneIds)), { "phone" }, { clock++ }, box)
        val tv = SyncEngine(FakeSyncDao(), listOf(TitleChoiceSource({ got.toList() }, { got += it }, { _, _ -> }, tvIds)), { "tv" }, { clock++ }, box)

        phone.scan()
        tv.merge(phone.since(0).first)
        assertTrue("its provider isn't set up on the TV yet", got.isEmpty())
        assertFalse("a waiting choice isn't sent back as removed", tv.scan())
        tvHasIt = true
        tv.retryPending()
        assertEquals(listOf(row.copy(copyId = io.tv2026.android.core.data.ProviderIds.global(1, 712))), got)
    }

    @Test fun unreadableRecord_ignored_notKeptWaiting() = runBlocking {
        val tvIds = object : Identities {
            override fun identity(provider: Int) = if (provider == 1) "acc" else null
            override fun idOf(identity: String) = if (identity == "acc") 1 else null
        }
        val got = mutableListOf<io.tv2026.android.core.data.TitleChoiceEntity>()
        var clock = 1000L
        val box = object : SyncEngine.ValueBox { override fun seal(plain: String) = plain; override fun open(sealed: String) = sealed }
        val dao = FakeSyncDao()
        val tv = SyncEngine(dao, listOf(TitleChoiceSource({ got.toList() }, { got += it }, { _, _ -> }, tvIds)), { "tv" }, { clock++ }, box)
        tv.merge(listOf(SyncRecord(SyncTypes.TITLE_CHOICE, "S|acc|712", "{\"sub\":", 50, "phone")))
        assertTrue(got.isEmpty())
        assertEquals("nothing kept to retry for ever", emptyList<SyncRecordEntity>(), dao.rows.values.toList())
        // A readable one for the same key still goes in afterwards.
        tv.merge(listOf(SyncRecord(SyncTypes.TITLE_CHOICE, "S|acc|712", "{\"sub\":\"fr\",\"at\":60}", 60, "phone")))
        assertEquals(listOf("fr"), got.map { it.subtitle })
    }

    @Test fun waitingRecord_isNotOverwrittenByTheOlderLocalValue() = runBlocking {
        val a = Device("a"); val b = Device("b")
        a.progress.data["k"] = "10 min"
        a.engine.scan(); exchange(a, b)
        // A moves on; B can't apply it for now.
        a.progress.data["k"] = "50 min"
        a.engine.scan()
        b.progress.blocked += "k"
        exchange(a, b)
        assertEquals("10 min", b.progress.data["k"])
        assertTrue(b.dao.rows[SyncTypes.PROGRESS to "k"]!!.pending)

        // B's scans leave the waiting record alone, and A keeps its change.
        assertFalse(b.engine.scan())
        assertFalse(b.engine.scan())
        exchange(b, a)
        assertEquals("50 min", a.progress.data["k"])
        assertEquals("a", b.dao.rows[SyncTypes.PROGRESS to "k"]!!.origin)

        // Once B can apply it, it does.
        b.progress.blocked -= "k"
        b.engine.retryPending()
        assertEquals("50 min", b.progress.data["k"])
        assertFalse(b.engine.scan())
    }

    @Test fun waitingRemoval_doesNotBringTheValueBack() = runBlocking {
        val a = Device("a"); val b = Device("b")
        a.progress.data["k"] = "10 min"
        a.engine.scan(); exchange(a, b)
        a.progress.data.remove("k")
        a.engine.scan()
        b.progress.blocked += "k"
        exchange(a, b)
        assertEquals("not removed yet", "10 min", b.progress.data["k"])

        assertFalse(b.engine.scan())
        exchange(b, a)
        assertFalse("stays removed", "k" in a.progress.data)
        assertNull(b.dao.rows[SyncTypes.PROGRESS to "k"]!!.value)
    }

    @Test fun changesMadeHereWhileARecordWaits_areStillRecorded() = runBlocking {
        val a = Device("a"); val b = Device("b")
        a.progress.data["changed"] = "10 min"; a.progress.data["removed"] = "10 min"
        a.engine.scan(); exchange(a, b)
        a.progress.data["changed"] = "50 min"; a.progress.data["removed"] = "50 min"; a.progress.data["new"] = "50 min"
        a.engine.scan()
        b.progress.blocked += listOf("changed", "removed", "new")
        exchange(a, b)
        assertFalse("nothing of its own yet", b.engine.scan())

        // The person goes on using B.
        b.progress.data["changed"] = "70 min"
        b.progress.data.remove("removed")
        b.progress.data["new"] = "5 min"
        assertTrue(b.engine.scan())
        val row = { k: String -> b.dao.rows[SyncTypes.PROGRESS to k]!! }
        assertEquals("70 min" to "b", row("changed").let { it.value to it.origin })
        assertEquals(null to "b", row("removed").let { it.value to it.origin })
        assertEquals("5 min" to "b", row("new").let { it.value to it.origin })
        assertFalse(row("changed").pending)
        // Later than what waited, so they win on A too.
        exchange(b, a)
        assertEquals("70 min", a.progress.data["changed"])
        assertFalse("removed" in a.progress.data)
        assertEquals("5 min", a.progress.data["new"])
        assertFalse(b.engine.scan())
    }

    @Test fun startingPoint_isTakenWhenTheRecordArrives_notAtTheNextLook() = runBlocking {
        val a = Device("a"); val b = Device("b")
        a.progress.data["changed"] = "10 min"; a.progress.data["removed"] = "10 min"
        a.engine.scan(); exchange(a, b)
        a.progress.data["changed"] = "50 min"; a.progress.data["removed"] = "50 min"; a.progress.data["new"] = "50 min"
        a.engine.scan()
        b.progress.blocked += listOf("changed", "removed", "new")
        exchange(a, b)

        // The person changes B right away, before B has looked at its own data again.
        b.progress.data["changed"] = "70 min"
        b.progress.data.remove("removed")
        b.progress.data["new"] = "5 min"
        assertTrue(b.engine.scan())
        val row = { k: String -> b.dao.rows[SyncTypes.PROGRESS to k]!! }
        assertEquals("70 min" to "b", row("changed").let { it.value to it.origin })
        assertEquals(null to "b", row("removed").let { it.value to it.origin })
        assertEquals("5 min" to "b", row("new").let { it.value to it.origin })
        exchange(b, a)
        assertEquals("70 min", a.progress.data["changed"])
        assertFalse("removed" in a.progress.data)
        assertEquals("5 min", a.progress.data["new"])
    }

    @Test fun providerSetUpHere_isSentOnlyInAFormEveryDeviceKeeps() = runBlocking {
        val account = { url: String -> ProviderSource.Account("Maison", url, "u", "p") }
        val saved = mutableMapOf(
            "typed-with-capitals" to account("Http://Panel.example:8080"),
            "secure" to account("HTTPS://panel.example"),
            "plain" to account("http://panel.example"),
            // Works on this device; no other could keep it.
            "underscore" to account("http://my_panel.example"),
            "no-scheme" to account("panel.example"),
        )
        val source = ProviderSource(list = { saved.map { it.value.copy(identity = it.key) } }, save = { _, _ -> }, remove = { })
        val sent = source.snapshot()
        assertEquals(setOf("typed-with-capitals", "secure", "plain"), sent.keys)
        assertEquals("""{"name":"Maison","baseUrl":"http://Panel.example:8080","username":"u","password":"p"}""", sent.getValue("typed-with-capitals").value)
        assertEquals("""{"name":"Maison","baseUrl":"https://panel.example","username":"u","password":"p"}""", sent.getValue("secure").value)
        // Everything sent is something the check on arrival accepts.
        for (v in sent.values) assertTrue(ProviderSource.validUrl(SyncJson.decodeFromString(ProviderSource.Account.serializer(), v.value).baseUrl))
        assertEquals("http://x", ProviderSource.lowerScheme("HTTP://x"))
        assertEquals("https://X/Path", ProviderSource.lowerScheme("hTTps://X/Path"))
        assertEquals("ftp://x", ProviderSource.lowerScheme("ftp://x"))
    }

    @Test fun providerTheHouseholdHas_changedToAnAddressOthersRefuse_isNeverSentAsARemoval() = runBlocking {
        val account = { url: String -> ProviderSource.Account("Maison", url, "u", "p") }
        val saved = mutableMapOf("shared" to account("http://panel.example:8080"), "other" to account("http://two.example"))
        val dao = FakeSyncDao()
        var clock = 1000L
        lateinit var engine: SyncEngine
        val source = ProviderSource(
            list = { saved.map { it.value.copy(identity = it.key) } },
            save = { identity, a -> saved[identity] = a },
            remove = { saved.remove(it) },
            held = { engine.heldValue(SyncTypes.PROVIDER, it) },
        )
        engine = SyncEngine(dao, listOf(source), { "box" }, { clock++ })
        assertTrue(engine.scan())
        val before = engine.since(0).first.single { it.key == "shared" }

        // Changed here to a host no other device reads: it still works on this one.
        saved["shared"] = account("http://my_panel.example:8080")
        assertFalse("neither a change nor a removal", engine.scan())
        assertEquals(before, engine.since(0).first.single { it.key == "shared" })
        // Never shared and unreadable: still left out, as before.
        saved["new"] = account("http://my_other.example")
        assertFalse(engine.scan())
        assertTrue(engine.since(0).first.none { it.key == "new" })

        // Corrected: the change travels. A newer value from the household still applies.
        saved["shared"] = account("http://panel.example:9090")
        assertTrue(engine.scan())
        assertTrue(engine.since(0).first.single { it.key == "shared" }.value!!.contains(":9090"))
        saved["shared"] = account("http://my_panel.example")
        engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, "shared", """{"name":"Maison","baseUrl":"http://panel.example","username":"u","password":"q"}""", clock + 50, "tv")))
        assertEquals("q", saved.getValue("shared").password)

        // Really removed here: that one does travel.
        saved.remove("other")
        assertTrue(engine.scan())
        assertNull(engine.since(0).first.single { it.key == "other" }.value)
        assertTrue(engine.since(0).first.filter { it.key != "other" }.none { it.value == null })
    }

    @Test fun providerTypedOnTwoDevices_withAHostOthersCannotRead_staysOnBoth() = runBlocking {
        // An earlier version sent every provider: each device where the person typed this one
        // by hand has held its own record of it ever since.
        val text = """{"name":"Maison","baseUrl":"http://my_panel.example","username":"u","password":"p"}"""
        class Dev(val id: String, at: Long) {
            val saved = mutableMapOf("same" to ProviderSource.Account("Maison", "http://my_panel.example", "u", "p"))
            val dao = FakeSyncDao()
            lateinit var engine: SyncEngine
            val source = ProviderSource(
                list = { saved.map { it.value.copy(identity = it.key) } },
                save = { identity, a -> saved[identity] = a },
                remove = { saved.remove(it) },
                held = { engine.heldValue(SyncTypes.PROVIDER, it) },
            )
            var clock = 1000L
            init {
                engine = SyncEngine(dao, listOf(source), { id }, { clock++ })
                runBlocking { dao.put(SyncRecord(SyncTypes.PROVIDER, "same", text, at, id), false) }
            }
        }
        val box = Dev("box", 10)
        val phone = Dev("phone", 20)
        assertFalse("no removal recorded on the first", box.engine.scan())
        assertFalse("nor on the second", phone.engine.scan())
        phone.engine.merge(box.engine.since(0).first)
        box.engine.merge(phone.engine.since(0).first)
        assertFalse(box.engine.scan())
        assertFalse(phone.engine.scan())
        for (d in listOf(box, phone)) {
            assertEquals("still set up on ${d.id}", setOf("same"), d.saved.keys)
            assertTrue(d.engine.since(0).first.none { it.value == null })
        }
    }

    @Test fun providerWithARefusedAddress_isNotKept_andNeverSentBackAsARemoval() = runBlocking {
        val saved = mutableMapOf<String, ProviderSource.Account>()
        val source = ProviderSource(
            list = { saved.map { it.value.copy(identity = it.key) } },
            save = { identity, a -> saved[identity] = a },
            remove = { saved.remove(it) },
        )
        val dao = FakeSyncDao()
        var clock = 1000L
        val engine = SyncEngine(dao, listOf(source), { "box" }, { clock++ })
        val account = { url: String -> """{"name":"Maison","baseUrl":"$url","username":"u","password":"p"}""" }
        engine.merge(listOf(
            SyncRecord(SyncTypes.PROVIDER, "refused", account("ftp://panel.example"), 50, "pc"),
            SyncRecord(SyncTypes.PROVIDER, "kept", account("http://panel.example:8080"), 50, "pc"),
        ))
        assertEquals(setOf("kept"), saved.keys)
        assertEquals("the refused one is not held at all", listOf("kept"), dao.rows.values.map { it.key })
        assertFalse("and nothing is sent back about it", engine.scan())
        assertTrue(engine.since(0).first.none { it.value == null })
    }

    @Test fun settingThisVersionDoesNotKnow_waits_andIsNeverSentBackAsARemoval() = runBlocking {
        // What SyncManager.writeSetting answers for a key it has no name for: false.
        val known = mutableMapOf<String, String>()
        val source = SettingSource(read = { known.toMap() }, write = { key, value ->
            if (key != "frenchOnly") false else { if (value == null) known.remove(key) else known[key] = value; true }
        })
        val dao = FakeSyncDao()
        var clock = 1000L
        val engine = SyncEngine(dao, listOf(source), { "box" }, { clock++ })
        engine.merge(listOf(
            SyncRecord(SyncTypes.SETTING, "someFutureSetting", "on", 50, "pc"),
            SyncRecord(SyncTypes.SETTING, "frenchOnly", "1", 50, "pc"),
        ))
        assertTrue(dao.rows[SyncTypes.SETTING to "someFutureSetting"]!!.pending)
        assertFalse(engine.scan())
        assertEquals("still as the PC sent it", "on" to "pc", dao.rows[SyncTypes.SETTING to "someFutureSetting"]!!.let { it.value to it.origin })
    }
}

private class FakeProgressDao(val written: MutableList<ProgressEntity>) : io.tv2026.android.core.db.ProgressDao() {
    override suspend fun get(kind: MediaKind, id: Long) = null
    override fun observe(kind: MediaKind, id: Long) = throw UnsupportedOperationException()
    override fun observeAll(kind: MediaKind) = throw UnsupportedOperationException()
    override fun observeRecent(limit: Int) = throw UnsupportedOperationException()
    override suspend fun upsert(row: ProgressEntity) { written += row }
    override suspend fun delete(kind: MediaKind, id: Long) {}
    override suspend fun upsertWatched(row: WatchedEntity) {}
    override fun observeWatchedEpisodes(seriesId: Long) = throw UnsupportedOperationException()
    override suspend fun deleteSeriesEpisodes(seriesId: Long) {}
    override suspend fun deleteOlderEpisodes(seriesId: Long, before: Long) {}

}
