package io.tv2026.android.core.sync

import android.content.Context
import android.util.Log
import androidx.room.InvalidationTracker
import io.tv2026.android.core.data.CatalogRepository
import io.tv2026.android.core.data.CatalogUpdater
import io.tv2026.android.core.db.AppDatabase
import io.tv2026.android.core.security.ProviderStore
import io.tv2026.android.core.security.TmdbKeyStore
import io.tv2026.android.core.settings.AppSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import java.security.SecureRandom

/** The code this device shows, until [expiresAt]. */
data class PairingUi(val code: String, val expiresAt: Long)

/**
 * The household's devices kept in step over the home Wi-Fi, while the app is open
 * ([foreground]): providers, progress, "Vu", settings (see the sources). No server outside the
 * home, no account.
 *
 * Light by design: nothing is polled. A change here (a position saved, a "Vu", a provider…) is
 * sent a few seconds later — at most once a minute for positions, saved often during playback;
 * a device that appears is synced with at once; and every [CHECK_MS] a check with each device
 * catches what a missed message left behind. Only what changed goes over the network; work is
 * off the main thread.
 */
class SyncManager(
    context: Context,
    private val scope: CoroutineScope,
    database: AppDatabase,
    val prefs: SyncPrefs,
    private val catalog: CatalogRepository,
    private val providerStore: ProviderStore,
    private val settings: AppSettings,
    private val tmdbKey: TmdbKeyStore,
    private val updater: () -> CatalogUpdater,
    private val myList: () -> io.tv2026.android.core.data.MyList,
    private val titleChoices: () -> io.tv2026.android.core.data.TitleChoices,
    /** A Wi-Fi or Ethernet network is up: sync never runs over mobile data. */
    private val localNetwork: StateFlow<Boolean>,
) {
    private val dao = database.syncDao()
    private val ids = object : Identities {
        override fun identity(provider: Int) = providerStore.identity(provider)
        override fun idOf(identity: String) = providerStore.idOf(identity)
    }
    private var newProvider: Job? = null

    val engine = SyncEngine(
        dao,
        listOf(
            ProviderSource(
                list = {
                    providerStore.list().mapNotNull { p ->
                        val c = providerStore.credentials(p.id) ?: return@mapNotNull null
                        val identity = providerStore.identity(p.id) ?: return@mapNotNull null
                        ProviderSource.Account(p.name, c.baseUrl, c.username, c.password, identity)
                    }
                },
                save = { identity, a ->
                    if (catalog.applySyncedProvider(identity, a.name, a.baseUrl, a.username, a.password)) {
                        // Its catalogue: once, after all the records of this exchange.
                        newProvider?.cancel()
                        newProvider = scope.launch { delay(2_000); runCatching { updater().updateAll() } }
                    }
                },
                remove = { catalog.removeSyncedProvider(it) },
                held = { heldProvider(it) },
                present = { providerStore.identities() },
            ),
            SettingSource(
                read = ::readSettings, write = ::writeSetting,
                present = { if (tmdbKey.stored) listOf("tmdbKey") else emptyList() },
                held = { heldSetting(it) },
            ),
            ProgressSource(dao, database.progressDao(), ids),
            WatchedSource(dao, database.progressDao(), ids),
            MyListSource(
                all = { database.myListDao().all() },
                put = { kind, id, title, image, at -> myList().put(kind, id, title, image, at) },
                delete = { kind, id -> database.myListDao().delete(kind, id) },
                ids = ids,
            ),
            io.tv2026.android.core.reminder.ReminderSource(database.reminderDao(), ids),
            TitleChoiceSource(
                all = { database.titleChoiceDao().all() },
                // Through the repository: one change at a time with the player's own.
                put = { titleChoices().synced(it) },
                delete = { kind, id -> titleChoices().removed(kind, id) },
                ids = ids,
            ),
            LiveFavSource(
                all = { database.liveDao().favorites() },
                put = { id, pos, at -> database.liveDao().upsertFavorites(listOf(io.tv2026.android.core.data.LiveFavoriteEntity(id, pos, at))) },
                delete = { database.liveDao().deleteFavorite(it) },
                ids = ids,
            ),
        ),
        deviceId = { prefs.device.id },
        box = prefs.valueBox(),
    )

    private suspend fun heldProvider(identity: String): String? = engine.heldValue(SyncTypes.PROVIDER, identity)

    private suspend fun heldSetting(key: String): String? = engine.heldValue(SyncTypes.SETTING, key)

    /** True when the household has this provider: its other devices keep it whatever is edited here. */
    suspend fun holdsProvider(id: Int): Boolean = providerStore.identity(id)?.let { heldProvider(it) } != null

    val node = SyncNode(
        prefs, engine,
        onMerged = { scope.launch { delay(DEBOUNCE_MS); syncAll() } },
        onPaired = { dev ->
            _pairing.value = null
            _messages.tryEmit("${dev.name} ajouté")
            announce()
        },
        // null from the handler: done (not "no handler").
        onCommand = { from, body -> onCommand.let { h -> if (h == null) "Non pris en charge" else h(from, body) } },
        // Too many wrong codes: the code shown goes away (and the announcement with it).
        onPairingClosed = { scope.launch { cancelPairing(); _messages.tryEmit("Trop d'essais : demandez un nouveau code") } },
        allowLoopback = prefs.debuggable,
    )

    /** Set by the UI layer: plays what another device sends (Sur la TV). */
    @Volatile var onCommand: (suspend (DeviceInfo, String) -> String?)? = null

    private val discovery = Discovery(context, scope, ::found, onLost = { name -> pairingHosts.update { m -> m - name } })
    private val random = SecureRandom()

    private val _pairing = MutableStateFlow<PairingUi?>(null)
    val pairing: StateFlow<PairingUi?> = _pairing.asStateFlow()
    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages: SharedFlow<String> = _messages.asSharedFlow()
    private val _lastSync = MutableStateFlow<Long?>(null)
    val lastSync: StateFlow<Long?> = _lastSync.asStateFlow()
    /** Devices showing a code, to join with, by service name (gone when the service is lost). */
    private val pairingHosts = MutableStateFlow<Map<String, Found>>(emptyMap())
    /** Devices of the household seen on the network since the app opened. */
    private val _online = MutableStateFlow<Set<String>>(emptySet())
    val online: StateFlow<Set<String>> = _online.asStateFlow()

    private val syncLock = Mutex()
    @Volatile private var foreground = false
    @Volatile private var serving = false
    private var loop: Job? = null
    private val wake = Channel<Unit>(Channel.CONFLATED)
    @Volatile private var dueAt = Long.MAX_VALUE
    @Volatile private var lastScanAt = 0L

    init {
        // Local changes: positions, "Vu", "Ma liste", favourite channels, reminders (Room);
        // providers and settings (their flows).
        database.invalidationTracker.addObserver(object : InvalidationTracker.Observer(CHANGE_TABLES) {
            override fun onInvalidated(tables: Set<String>) = requestScan(slow = true)
        })
        scope.launch {
            merge(catalog.providers.drop(1), settings.frenchOnly.drop(1), tmdbKey.changes.drop(1)).collect { requestScan(slow = false) }
        }
        // Wi-Fi / Ethernet coming or going: the server and announcement follow.
        scope.launch(Dispatchers.IO) { localNetwork.drop(1).collect { announce(); if (it) syncAll() } }
        // The key of the sealed values was lost (Keystore reset): what this device held of
        // passwords and settings can't be read any more. Dropped, and the others start over
        // with this device, so they never take an unreadable value for a removal.
        if (prefs.boxReset) scope.launch(Dispatchers.IO) {
            runCatching { dao.clearTypes(SyncEngine.SENSITIVE.toList()) }
            prefs.newEpoch()
        }
    }

    private fun readSettings(): Map<String, String> = buildMap {
        if (settings.frenchOnly.value) put("frenchOnly", "1")
        tmdbKey.get()?.let { put("tmdbKey", it) }
        providerStore.chosenMain()?.let { providerStore.identity(it) }?.let { put("main", it) }
    }

    private suspend fun writeSetting(key: String, value: String?): Boolean = when (key) {
        "frenchOnly" -> { settings.setFrenchOnly(value == "1") }
        // Written even when it looks the same: after a refused write (storage full) the memory has
        // the new value and the disk the old one. The same for "main" ([CatalogRepository.applySyncedMain]).
        "tmdbKey" -> { if (value == null) tmdbKey.clear() else tmdbKey.set(value); true }
        "main" -> catalog.applySyncedMain(value)
        // A setting this version doesn't know (a newer app, another kind of device): kept
        // waiting, never "applied". Answering true without keeping it would make the next
        // scan read it as removed here, and remove it on every device.
        else -> false
    }

    /** A video plays on this device: its position, saved every few seconds, is sent once a minute. */
    @Volatile var playing = false
        set(value) {
            field = value
            // Stopped: the last position goes now.
            if (!value) requestScan(slow = false)
        }

    /**
     * A local change: sent half a second later (several changes at once go together);
     * during playback ([slow]: progress table), at most once a minute.
     */
    private fun requestScan(slow: Boolean) {
        if (prefs.household() == null) return
        val now = System.currentTimeMillis()
        val at = maxOf(now + DEBOUNCE_MS, if (slow && playing) lastScanAt + SLOW_MS else 0)
        if (at < dueAt) { dueAt = at; wake.trySend(Unit) }
    }

    /** The app is on screen (true) or left (false): sync runs only meanwhile. */
    fun foreground(on: Boolean) {
        if (on == foreground) return
        foreground = on
        if (on) {
            scope.launch(Dispatchers.IO) {
                announce()
                if (prefs.household() != null) { retryWaiting(); scanAndSend(); syncAll() }
            }
            loop = scope.launch(Dispatchers.IO) {
                var nextCheck = System.currentTimeMillis() + CHECK_MS
                while (isActive) {
                    val now = System.currentTimeMillis()
                    withTimeoutOrNull(minOf(dueAt, nextCheck) - now) { wake.receive() }
                    val t = System.currentTimeMillis()
                    if (t >= dueAt) { dueAt = Long.MAX_VALUE; scanAndSend() }
                    if (t >= nextCheck) { nextCheck = t + CHECK_MS; retryWaiting(); syncAll() }
                }
            }
        } else {
            loop?.cancel()
            scope.launch(Dispatchers.IO) {
                // What is not sent yet goes now.
                if (prefs.household() != null) scanAndSend()
                if (!foreground) quiet()
            }
        }
    }

    /**
     * Server and announcement while the app is open on a Wi-Fi / Ethernet network and there's a
     * household (or a code shown).
     */
    @Synchronized
    private fun announce() {
        val h = prefs.household()
        val pairing = _pairing.value != null
        if (!foreground || !localNetwork.value || (h == null && !pairing)) { quiet(); return }
        serve()
        discovery.advertise(prefs.device.id, node.port, h?.tag.orEmpty(), pairing)
        if (h != null) discovery.startSearch()
    }

    @Synchronized
    private fun serve() {
        if (!serving) { node.serve(scope, SyncNode.DEFAULT_PORT); serving = true }
    }

    @Synchronized
    private fun quiet() {
        discovery.unadvertise()
        discovery.stopSearch()
        if (serving) { node.stop(); serving = false }
        _online.value = emptySet()
    }

    private fun found(f: Found) {
        if (f.deviceId == prefs.device.id) return
        if (f.pairing) pairingHosts.update { m ->
            // Bounded: a crowded (or hostile) network can't grow it without end.
            if (m.size >= MAX_PAIRING_HOSTS && f.name !in m) m else m + (f.name to f)
        } else pairingHosts.update { m -> m - f.name }
        val h = prefs.household() ?: return
        if (f.tag == h.tag) scope.launch(Dispatchers.IO) { syncWithPeer(f.host, f.port) }
    }

    /**
     * What arrived and could not be applied then (a failed write, a setting an older version
     * didn't know) is tried again: when the app comes back on screen and at each check.
     * Without this it would stay behind on this device with nothing said.
     */
    private suspend fun retryWaiting() {
        if (prefs.household() == null) return
        runCatching { engine.retryPending() }.onFailure { Log.w(TAG, "retry: ${it::class.simpleName}") }
    }

    private suspend fun scanAndSend() {
        lastScanAt = System.currentTimeMillis()
        val changed = runCatching { engine.scan() }.onFailure { Log.w(TAG, "scan: ${it::class.simpleName}") }.getOrDefault(false)
        if (changed) syncAll()
    }

    /** Both ways with every known device; true if at least one answered. */
    suspend fun syncAll(): Boolean = syncLock.withLock {
        if (prefs.household() == null || !localNetwork.value) return false
        // All at once: a device that's off (connection timing out) doesn't hold up the others.
        val peers = prefs.peers.value.filter { it.host.isNotEmpty() && it.port > 0 }
        kotlinx.coroutines.coroutineScope {
            peers.map { p -> async { syncWithPeerLocked(p.host, p.port) } }.awaitAll()
        }.any { it }
    }

    private suspend fun syncWithPeer(host: String, port: Int) = syncLock.withLock { syncWithPeerLocked(host, port) }

    private suspend fun syncWithPeerLocked(host: String, port: Int): Boolean =
        runCatching { node.syncWith(host, port) }
            .onSuccess { dev -> _online.update { it + dev.id }; _lastSync.value = System.currentTimeMillis() }
            .onFailure { e ->
                Log.i(TAG, "sync with a device failed: ${e::class.simpleName}")
                prefs.peers.value.firstOrNull { it.host == host && it.port == port }?.let { p -> _online.update { it - p.id } }
            }
            .isSuccess

    /** "Synchroniser maintenant": changes here first, then every device. */
    suspend fun syncNow(): Boolean {
        lastScanAt = System.currentTimeMillis()
        runCatching { engine.scan() }
        return syncAll()
    }

    /** Shows a code for 5 minutes: a device typing it joins this one's household. */
    fun startPairing(): PairingUi {
        val code = "%06d".format(random.nextInt(1_000_000))
        val host = node.startPairing(code, PAIRING_MS)
        return PairingUi(code, host.expiresAt).also {
            _pairing.value = it
            scope.launch(Dispatchers.IO) {
                announce()
                delay(PAIRING_MS)
                if (_pairing.value == it) cancelPairing()
            }
        }
    }

    fun cancelPairing() {
        node.pairing = null
        _pairing.value = null
        scope.launch(Dispatchers.IO) { announce() }
    }

    /**
     * Joins the household of the device showing [code]. Returns its name; throws with a
     * message for the user.
     */
    suspend fun join(code: String): String {
        if (!foreground) throw SyncException("Ouvrez l'application pour associer un appareil")
        if (!localNetwork.value) throw SyncException("Connectez cet appareil au Wi-Fi de la maison")
        discovery.startSearch()
        if (pairingHosts.value.isEmpty()) withTimeoutOrNull(6_000) { while (pairingHosts.value.isEmpty()) delay(250) }
        // Each address once (a device announcing itself several times, or many fake ones, gets
        // one try), and a few at most.
        val hosts = (pairingHosts.value.values.filter { it.pairing }.map { it.host to it.port } + listOfNotNull(prefs.debugPeer()))
            .distinctBy { it.first }.take(MAX_PAIR_TRIES)
        if (hosts.isEmpty()) throw SyncException("Aucun appareil trouvé. Sur l'autre appareil : Réglages › Appareils de la maison › Ajouter un appareil (même Wi-Fi).")
        var error: Exception? = null
        for ((host, port) in hosts) {
            try {
                // Its own server first: the other device tells it where to reach it back.
                serve()
                val dev = node.pair(host, port, code.trim())
                pairingHosts.value = emptyMap()
                announce()
                scope.launch(Dispatchers.IO) { scanAndSend(); syncAll() }
                return dev.name
            } catch (e: PairException) {
                // The code was checked there: the answer stands (a wrong code isn't tried
                // elsewhere — a device lying on the network gets one guess, not one per host).
                if (e.guessed) throw e
                error = e
            } catch (e: Exception) {
                error = e
            }
        }
        throw (error as? SyncException) ?: SyncException("Appareil injoignable")
    }

    /** Leaves the household; this device keeps its data, the others forget nothing either. */
    suspend fun leave() {
        prefs.leave()
        runCatching { dao.clear() }
        quiet()
        announce()
    }

    fun forget(peerId: String) = prefs.forget(peerId)

    // ---------------------------------------------------------------- Sur la TV

    /** The household's TVs (Sur la TV). */
    fun tvs(): List<Peer> = prefs.peers.value.filter { it.tv && it.host.isNotEmpty() && it.port > 0 }

    /**
     * Plays [req] on [tv]: this device's changes first (the TV resumes where this one is), then
     * the request. Throws with a message for the user.
     */
    suspend fun playOn(tv: Peer, req: io.tv2026.android.core.player.PlayRequest) {
        val body = RemotePlay.of(req, ids)?.let(RemotePlay::encode) ?: throw SyncException("Fournisseur introuvable")
        lastScanAt = System.currentTimeMillis()
        runCatching { engine.scan() }
        try {
            syncWithPeer(tv.host, tv.port).let { ok -> if (!ok) throw java.io.IOException() }
            node.send(tv.host, tv.port, body)
        } catch (e: SyncException) {
            throw e
        } catch (e: Exception) {
            throw SyncException("« ${tv.name} » ne répond pas. Ouvrez Zapp sur la TV (même Wi-Fi).")
        }
    }

    /** A request from another device, to play here; null when it can't. */
    fun requestFrom(body: String) = RemotePlay.request(body, ids)

    private companion object {
        const val TAG = "tv2026.sync"
        const val DEBOUNCE_MS = 500L
        const val SLOW_MS = 60_000L
        const val CHECK_MS = 5 * 60_000L
        const val PAIRING_MS = 5 * 60_000L
        const val MAX_PAIRING_HOSTS = 8
        const val MAX_PAIR_TRIES = 3
    }
}

/** Room tables whose changes are sent at once (the others: their own flows, or the 5-minute check). */
internal val CHANGE_TABLES = arrayOf("progress", "watched", "my_list", "live_favorites", "reminders", "title_choices")
