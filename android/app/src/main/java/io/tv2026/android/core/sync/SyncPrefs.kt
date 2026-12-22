package io.tv2026.android.core.sync

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Base64
import io.tv2026.android.core.security.KeystoreCrypto
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.security.SecureRandom
import java.util.UUID

/** A device of the household, as last heard from. */
@Serializable
data class Peer(val id: String, val name: String, val tv: Boolean, val host: String = "", val port: Int = 0, val seenAt: Long = 0)

/**
 * This device's side of the household, in private preferences: its id, the household key
 * (encrypted with a Keystore key, like the provider passwords), the other devices, and how far
 * their records were taken in.
 */
class SyncPrefs(private val context: Context) : NodeStore {
    private val prefs = context.getSharedPreferences("sync", Context.MODE_PRIVATE)
    private val crypto = KeystoreCrypto("tv2026.sync")
    private val random = SecureRandom()

    override val device: DeviceInfo = DeviceInfo(
        prefs.getString(K_ID, null) ?: UUID.randomUUID().toString().also { prefs.edit().putString(K_ID, it).apply() },
        deviceName(),
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK),
    )

    init {
        // A version that syncs something new: what the others sent before was partly skipped
        // here (unknown then) — ask them for everything again (merging it twice changes nothing).
        // (Follows the list of kinds itself: a number to raise by hand was forgotten once, and
        // favourite channels sent to a box still on the version before never came.)
        if (SyncTypes.resendNeeded(prefs.getString(K_TYPES, null))) {
            prefs.edit().apply { prefs.all.keys.filter { it.startsWith("cursor_") }.forEach { remove(it) } }
                .putString(K_TYPES, SyncTypes.signature()).remove(K_FORMAT).apply()
        }
    }

    @Volatile private var household: Household? = loadHousehold()
    private val _joined = MutableStateFlow(household != null)
    val joined: StateFlow<Boolean> = _joined.asStateFlow()

    private val _peers = MutableStateFlow(loadPeers())
    val peers: StateFlow<List<Peer>> = _peers.asStateFlow()

    private fun deviceName(): String {
        val set = runCatching { android.provider.Settings.Global.getString(context.contentResolver, "device_name") }.getOrNull()
        return set?.takeIf { it.isNotBlank() } ?: Build.MODEL.orEmpty().ifBlank { "Appareil" }
    }

    private fun loadHousehold(): Household? {
        val id = prefs.getString(K_HOUSEHOLD, null) ?: return null
        val key = prefs.getString(K_KEY, null)?.let { runCatching { crypto.decrypt(it) }.getOrNull() } ?: return null
        return Household(id, Base64.decode(key, Base64.NO_WRAP))
    }

    override fun household() = household

    override fun join(h: Household) {
        prefs.edit()
            .putString(K_HOUSEHOLD, h.id)
            .putString(K_KEY, crypto.encrypt(Base64.encodeToString(h.key, Base64.NO_WRAP)))
            .apply()
        household = h
        _joined.value = true
    }

    /** Leaves the household: forgets its key and devices (this device's data stays). */
    fun leave() {
        prefs.edit().remove(K_HOUSEHOLD).remove(K_KEY).remove(K_PEERS).remove(K_EPOCH)
            .apply { prefs.all.keys.filter { it.startsWith("cursor_") }.forEach { remove(it) } }
            .apply()
        household = null
        _joined.value = false
        _peers.value = emptyList()
    }

    override fun epoch(): String =
        prefs.getString(K_EPOCH, null) ?: UUID.randomUUID().toString().also { prefs.edit().putString(K_EPOCH, it).apply() }

    override fun cursor(peer: String, epoch: String) = prefs.getLong("cursor_${peer}_$epoch", 0)

    override fun setCursor(peer: String, epoch: String, seq: Long) { prefs.edit().putLong("cursor_${peer}_$epoch", seq).apply() }

    @Synchronized
    override fun seen(peer: DeviceInfo, host: String, port: Int) {
        if (peer.id == device.id || household == null) return
        val old = _peers.value.firstOrNull { it.id == peer.id }
        val p = Peer(peer.id, peer.name, peer.tv, host, if (port > 0) port else old?.port ?: 0, System.currentTimeMillis())
        _peers.value = _peers.value.filter { it.id != peer.id } + p
        prefs.edit().putString(K_PEERS, SyncJson.encodeToString(ListSerializer(Peer.serializer()), _peers.value)).apply()
    }

    @Synchronized
    fun forget(id: String) {
        _peers.value = _peers.value.filter { it.id != id }
        prefs.edit().putString(K_PEERS, SyncJson.encodeToString(ListSerializer(Peer.serializer()), _peers.value)).apply()
    }

    private fun loadPeers(): List<Peer> = prefs.getString(K_PEERS, null)
        ?.let { runCatching { SyncJson.decodeFromString(ListSerializer(Peer.serializer()), it) }.getOrNull() }.orEmpty()

    /** Debug build: loopback addresses allowed for sync (emulator tests). */
    val debuggable: Boolean get() = context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0

    /** [valueBox] had to make a new key though one was kept: the values sealed before are lost. */
    @Volatile var boxReset = false
        private set

    /** A new [epoch]: the other devices take this one's records again from the start. */
    fun newEpoch() { prefs.edit().remove(K_EPOCH).apply() }

    /** Encrypts what sync_records keeps of passwords and the TMDB key (an AES key wrapped by the Keystore). */
    fun valueBox(): SyncEngine.ValueBox {
        val kept = prefs.getString(K_BOX, null)
        val key = kept?.let { runCatching { Base64.decode(crypto.decrypt(it), Base64.NO_WRAP) }.getOrNull() }
            ?: ByteArray(32).also(random::nextBytes).also {
                if (kept != null) boxReset = true
                prefs.edit().putString(K_BOX, crypto.encrypt(Base64.encodeToString(it, Base64.NO_WRAP))).apply()
            }
        return object : SyncEngine.ValueBox {
            override fun seal(plain: String) = Base64.encodeToString(Gcm.seal(key, plain.toByteArray()), Base64.NO_WRAP)
            override fun open(sealed: String) = runCatching { String(Gcm.open(key, Base64.decode(sealed, Base64.NO_WRAP))) }.getOrNull()
        }
    }

    /** Debug builds: a device to pair with when none is found on the network (emulators). */
    fun debugPeer(): Pair<String, Int>? {
        if (!debuggable) return null
        val v = context.getSharedPreferences("dev", Context.MODE_PRIVATE).getString("syncPeer", null) ?: return null
        val host = v.substringBeforeLast(':'); val port = v.substringAfterLast(':').toIntOrNull() ?: return null
        return host to port
    }

    private companion object {
        const val K_ID = "deviceId"
        const val K_HOUSEHOLD = "household"
        const val K_KEY = "householdKeyEnc"
        const val K_PEERS = "peers"
        const val K_EPOCH = "epoch"
        const val K_BOX = "boxKeyEnc"
        /** Before [K_TYPES]: a number (2 = up to "Ma liste"). */
        const val K_FORMAT = "format"
        const val K_TYPES = "types"
        /** Raise when a new kind of record is synced (2: "Ma liste"). */
    }
}
