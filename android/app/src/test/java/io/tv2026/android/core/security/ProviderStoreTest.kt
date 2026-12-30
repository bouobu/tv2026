package io.tv2026.android.core.security

import android.content.SharedPreferences
import io.tv2026.android.core.model.XtreamCredentials
import io.tv2026.android.core.sync.FakeSyncDao
import io.tv2026.android.core.sync.ProviderSource
import io.tv2026.android.core.sync.SettingSource
import io.tv2026.android.core.sync.SyncEngine
import io.tv2026.android.core.sync.SyncRecord
import io.tv2026.android.core.sync.SyncTypes
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What is on the disk, and what only the running app has (`apply` not written yet). */
private class Disk {
    val files = HashMap<String, Map<String, Any>>()
    var full = false
}

private class DiskPrefs(private val disk: Disk, private val file: String) : SharedPreferences {
    private var now: Map<String, Any> = disk.files[file].orEmpty()

    override fun getAll(): Map<String, *> = now
    override fun getString(key: String, d: String?) = now[key] as String? ?: d
    override fun getStringSet(key: String, d: Set<String>?) = throw UnsupportedOperationException()
    override fun getInt(key: String, d: Int) = now[key] as Int? ?: d
    override fun getLong(key: String, d: Long) = now[key] as Long? ?: d
    override fun getFloat(key: String, d: Float) = throw UnsupportedOperationException()
    override fun getBoolean(key: String, d: Boolean) = throw UnsupportedOperationException()
    override fun contains(key: String) = key in now
    override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
    override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

    override fun edit() = object : SharedPreferences.Editor {
        private val next = now.toMutableMap()
        private fun put(key: String, v: Any?) = apply2 { if (v == null) next.remove(key) else next[key] = v }
        private fun apply2(change: () -> Unit): SharedPreferences.Editor { change(); return this }
        override fun putString(key: String, v: String?) = put(key, v)
        override fun putStringSet(key: String, v: Set<String>?) = throw UnsupportedOperationException()
        override fun putInt(key: String, v: Int) = put(key, v)
        override fun putLong(key: String, v: Long) = put(key, v)
        override fun putFloat(key: String, v: Float) = put(key, v)
        override fun putBoolean(key: String, v: Boolean) = put(key, v)
        override fun remove(key: String) = apply2 { next.remove(key) }
        override fun clear() = apply2 { next.clear() }
        override fun apply() { now = next.toMap() }
        override fun commit(): Boolean {
            now = next.toMap()
            if (disk.full) return false
            disk.files[file] = now
            return true
        }
    }
}

private class Keys(val lost: MutableSet<String> = mutableSetOf()) : Secrets {
    override fun encrypt(plain: String) = "sealed:$plain"
    override fun decrypt(blob: String): String {
        check(blob.removePrefix("sealed:") !in lost) { "Keystore" }
        return blob.removePrefix("sealed:")
    }
}

/** The app as it runs once: a new one on the same [Disk] is the app started again. */
private class App(val disk: Disk, val keys: Keys, val dao: FakeSyncDao) {
    private val open = HashMap<String, DiskPrefs>()
    val store = ProviderStore({ name -> open.getOrPut(name) { DiskPrefs(disk, name) } }, keys)
    val engine: SyncEngine

    init {
        lateinit var engine: SyncEngine
        // Wired as SyncManager and CatalogRepository do.
        val providers = ProviderSource(
            list = {
                store.list().mapNotNull { p ->
                    val c = store.credentials(p.id) ?: return@mapNotNull null
                    ProviderSource.Account(p.name, c.baseUrl, c.username, c.password, store.identity(p.id)!!)
                }
            },
            save = { identity, a ->
                store.save(store.idOf(identity) ?: store.newId(), a.name, XtreamCredentials(a.baseUrl, a.username, a.password), identity)
            },
            remove = { identity -> store.removeAll(identity) },
            held = { engine.heldValue(SyncTypes.PROVIDER, it) },
            present = { store.identities() },
        )
        val settings = SettingSource(
            read = { store.chosenMain()?.let { store.identity(it) }?.let { mapOf("main" to it) }.orEmpty() },
            write = { _, v -> v?.let { store.idOf(it) }?.let { store.setMain(it); true } ?: false },
        )
        engine = SyncEngine(dao, listOf(providers, settings), { "box" }, { clock++ })
        this.engine = engine
    }

    suspend fun removals() = engine.since(0).first.filter { it.value == null }.map { it.key }
    fun restarted() = App(disk, keys, dao)

    companion object { var clock = 1000L }
}

/** A provider this device still has must never be told to the household as removed. */
class ProviderStoreTest {
    private fun app() = App(Disk(), Keys(), FakeSyncDao())
    private fun account(pass: String) = XtreamCredentials("http://$pass.example", "user", pass)
    private fun text(pass: String) = """{"name":"Maison","baseUrl":"http://$pass.example","username":"user","password":"$pass"}"""

    @Test fun passwordThatCannotBeOpened_isNotARemoval() = runBlocking {
        val app = app()
        app.store.save(0, "Un", account("one"))
        app.store.save(1, "Deux", account("two"))
        app.store.setMain(1)
        assertTrue(app.engine.scan())

        app.keys.lost += "two"
        assertEquals("the screens no longer have it", listOf(0), app.store.list().map { it.id })
        assertFalse("nothing is told: neither the provider nor the choice of the main one", app.engine.scan())
        assertFalse("nor after a restart", app.restarted().engine.scan())
        assertEquals(emptyList<String>(), app.removals())

        app.keys.lost.clear()
        assertFalse("readable again: as before", app.engine.scan())
        // One the person removes still goes, on every device.
        val gone = app.store.identity(1)!!
        app.store.remove(1)
        assertTrue(app.engine.scan())
        assertEquals(setOf(gone, "main"), app.removals().toSet())
    }

    @Test fun receivedWhileItsPasswordCannotBeOpened_isSetRight_notAddedAgain() = runBlocking {
        val app = app()
        app.store.save(0, "Un", account("one"))
        app.engine.scan()
        val identity = app.store.identity(0)!!
        app.keys.lost += "one"
        app.engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, identity, text("one").replace("\"password\":\"one\"", "\"password\":\"new\""), 9_000, "tv")))
        assertEquals("new", app.store.credentials(0)?.password)
        assertEquals(listOf(0), app.store.list().map { it.id })
        assertEquals(1, app.store.newId())

        // Removed elsewhere while it can't be opened: it goes here too, and doesn't come back.
        app.keys.lost += "new"
        app.engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, identity, null, 9_500, "tv")))
        app.keys.lost.clear()
        assertEquals(emptyList<ProviderInfo>(), app.store.list())
        assertFalse(app.engine.scan())
    }

    @Test fun ofTwoWithTheSameAccount_theOneThatOpensIsUsed() {
        val app = app()
        app.store.save(0, "Un", account("one"))
        app.store.save(1, "Le même", XtreamCredentials("http://one.example", "user", "again"))
        app.keys.lost += "one"
        assertEquals(1, app.store.idOf(app.store.identity(0)!!))
    }

    /** What an earlier version left: the same account twice, the first one hidden. */
    private fun twins() = app().apply {
        store.save(0, "Un", account("one"))
        store.save(1, "Un", XtreamCredentials("http://one.example", "user", "again"))
        runBlocking { engine.scan() }
        keys.lost += "one"
        assertEquals(listOf(1), store.list().map { it.id })
    }

    @Test fun removingTheOneShown_takesItsHiddenCopy_andIsToldEverywhere() = runBlocking {
        val app = twins()
        val gone = app.store.identity(1)!!
        assertEquals(setOf(0, 1), app.store.remove(1).toSet())
        assertTrue(app.engine.scan())
        assertEquals(listOf(gone), app.removals())
        app.keys.lost.clear()
        assertFalse("readable again: it doesn't come back", app.restarted().engine.scan())
        assertEquals(emptyList<ProviderInfo>(), app.restarted().store.list())
    }

    @Test fun removedElsewhere_leavesNoHiddenCopyToComeBack() = runBlocking {
        val app = twins()
        app.engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, app.store.identity(1)!!, null, 99_000, "tv")))
        app.keys.lost.clear()
        assertEquals(emptyList<ProviderInfo>(), app.store.list())
        assertFalse(app.engine.scan())
    }

    @Test fun ofTwoShown_removingOneKeepsTheOther() = runBlocking {
        val app = twins()
        app.keys.lost.clear()
        assertEquals(listOf(0), app.store.remove(0))
        assertEquals(listOf(1), app.store.list().map { it.id })
        assertFalse(app.engine.scan())
    }

    @Test fun passwordThatCannotBeOpened_staysRegistered_soItsDownloadsStay() {
        val app = app()
        app.store.save(0, "Un", account("one"))
        app.store.save(1, "Deux", account("two"))
        app.keys.lost += "two"
        assertEquals(setOf(0, 1), app.store.registered())
        app.store.remove(1)
        assertEquals(setOf(0), app.store.registered())
    }

    @Test fun updateFromTheSingleProviderVersion_whileThePasswordCannotBeOpened_keepsIt() {
        val disk = Disk()
        disk.files["credentials"] = mapOf("baseUrl" to "http://one.example", "username" to "user", "passwordEnc" to "sealed:one")
        val keys = Keys(mutableSetOf("one"))
        val app = App(disk, keys, FakeSyncDao())
        assertEquals(emptyList<ProviderInfo>(), app.store.list())
        keys.lost.clear()
        assertEquals("it was not written down as absent", listOf(0), app.store.list().map { it.id })
    }

    @Test fun appStoppedRightAfterReceiving_keepsWhatItReceived() = runBlocking {
        val app = app()
        // An identity the address alone does not give: the provider moved since.
        app.engine.merge(listOf(
            SyncRecord(SyncTypes.PROVIDER, "kept-identity", text("one"), 50, "tv"),
            SyncRecord(SyncTypes.SETTING, "main", "kept-identity", 50, "tv"),
        ))
        val again = app.restarted()
        assertNotNull(again.store.idOf("kept-identity"))
        assertEquals(0, again.store.chosenMain())
        assertFalse(again.engine.scan())
        assertEquals(emptyList<String>(), again.removals())

        // And one removed stays removed.
        again.engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, "kept-identity", null, 60, "tv")))
        val third = again.restarted()
        assertEquals(emptyList<String>(), third.store.identities())
        // The main one it was goes with it; the provider itself is not sent back.
        third.engine.scan()
        assertNull(third.engine.since(0).first.single { it.type == SyncTypes.PROVIDER }.value)
    }

    @Test fun whatCannotBeWritten_waits() = runBlocking {
        val app = app()
        app.disk.full = true
        app.engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, "id", text("one"), 50, "tv")))
        assertTrue("not noted as applied", app.dao.rows.values.single().pending)
        app.disk.full = false
        val again = app.restarted()
        assertFalse(again.engine.scan())
        again.engine.retryPending()
        assertEquals("one", again.store.credentials(again.store.idOf("id")!!)?.password)
        assertFalse(again.engine.scan())
    }

    /** After a refused write the memory has the new value: the second try must still write. */
    @Test fun storageFull_thenASecondTryWithoutRestart_isOnTheDisk() = runBlocking {
        val app = app()
        app.store.save(0, "Un", account("one"))
        app.store.save(1, "Deux", account("two"))
        app.engine.scan()
        val gone = app.store.identity(1)!!
        app.disk.full = true
        app.engine.merge(listOf(SyncRecord(SyncTypes.PROVIDER, gone, null, 9_000_000, "tv")))
        app.engine.retryPending()
        assertTrue("still waiting", app.dao.rows.values.any { it.pending })
        app.disk.full = false
        app.engine.retryPending()
        assertFalse(app.dao.rows.values.any { it.pending })

        val again = app.restarted()
        assertEquals(listOf(0), again.store.registered().toList())
        assertFalse("nothing is sent back", again.engine.scan())
    }

    /** What leaves at the second try is still said: its titles go with it. */
    @Test fun removalRefusedByTheStorage_isSaidOnceDone() {
        val app = app()
        app.store.save(0, "Un", account("one"))
        app.store.save(1, "Deux", account("two"))
        val gone = app.store.identity(1)!!
        app.disk.full = true
        assertTrue(runCatching { app.store.removeAll(gone) }.isFailure)
        app.disk.full = false
        assertEquals(listOf(1), app.store.removeAll(gone))
        assertEquals(emptyList<Int>(), app.store.removeAll(gone))
    }

    private fun source(file: String): String {
        val path = "src/main/java/io/tv2026/android/$file"
        return listOf(path, "android/app/$path").map(::File).first { it.exists() }.readText()
    }

    /** SyncManager can't run here: what keeps an unreadable password or key from being told as a removal. */
    @Test fun protectionAgainstUnreadableSecrets_isWired() {
        val sync = source("core/sync/SyncManager.kt")
        assertTrue(sync.contains("present = { providerStore.identities() },"))
        assertTrue(sync.contains("present = { if (tmdbKey.stored) listOf(\"tmdbKey\") else emptyList() },"))
        val app = source("AppContainer.kt")
        assertTrue(app.contains("var known = catalog.registered.value"))
        assertTrue(app.contains("catalog.registered.collect { now ->"))
    }

    /** The same writes, of the other settings: without comparing with the memory. */
    @Test fun receivedSettings_areAlwaysWritten() {
        assertTrue(source("core/sync/SyncManager.kt").contains("if (value == null) tmdbKey.clear() else tmdbKey.set(value); true }"))
        val main = source("core/data/CatalogRepository.kt").substringAfter("suspend fun applySyncedMain(").substringBefore("suspend fun testConnection")
        assertFalse(main.contains("chosenMain()"))
        assertTrue(main.contains("providerStore.clearMain()"))
        assertTrue(main.contains("setMainProvider("))
    }

    /** SyncManager can't run here: only that it passes on whether « Seulement en français » was written. */
    @Test fun frenchOnlyThatCannotBeWritten_isNotSaidApplied() {
        val source = source("core/sync/SyncManager.kt")
        assertTrue(Regex(""""frenchOnly" -> \{ settings\.setFrenchOnly\(value == "1"\) \}""").containsMatchIn(source))
    }

    @Test fun keyThatCannotBeOpened_isNotARemovalOfTheSetting() = runBlocking {
        var key: String? = "abc"
        var stored = true
        var clock = 1000L
        lateinit var engine: SyncEngine
        val source = SettingSource(
            read = { key?.let { mapOf("tmdbKey" to it) }.orEmpty() },
            write = { _, _ -> true },
            present = { if (stored) listOf("tmdbKey") else emptyList() },
            held = { engine.heldValue(SyncTypes.SETTING, it) },
        )
        engine = SyncEngine(FakeSyncDao(), listOf(source), { "box" }, { clock++ })
        assertTrue(engine.scan())
        key = null
        assertFalse(engine.scan())
        stored = false
        assertTrue("cleared by the person", engine.scan())
        assertNull(engine.since(0).first.single().value)
    }
}
