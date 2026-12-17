package io.tv2026.android.core.sync

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

@Serializable
data class DeviceInfo(val id: String, val name: String, val tv: Boolean = false)

/** The devices sharing one [key] (32 random bytes, made by the first device, given when pairing). */
class Household(val id: String, val key: ByteArray) {
    /** Shown on the network to find the household's devices; says nothing about the key. */
    val tag: String get() = tagOf(id)

    companion object {
        fun tagOf(id: String) = sha256("tv2026-household|$id".toByteArray()).take(8).joinToString("") { "%02x".format(it) }

        fun create(random: SecureRandom = SecureRandom()): Household {
            val id = ByteArray(16).also(random::nextBytes).joinToString("") { "%02x".format(it) }
            return Household(id, ByteArray(32).also(random::nextBytes))
        }
    }
}

/** What the node keeps on the device (preferences on Android, memory in tests). */
interface NodeStore {
    val device: DeviceInfo
    fun household(): Household?
    fun join(h: Household)
    /** Random id of this device's records; new when they are cleared (peers then start over). */
    fun epoch(): String
    /** Last of [peer]'s records ([epoch]) taken in. */
    fun cursor(peer: String, epoch: String): Long
    fun setCursor(peer: String, epoch: String, seq: Long)
    /** [peer] answered; [host]/[port] where it can be reached (port 0: unknown). */
    fun seen(peer: DeviceInfo, host: String, port: Int)
}

class SyncException(message: String) : IOException(message)

/** A device showing a code for another to join with. */
class PairingHost(val code: String, val household: Household, val expiresAt: Long) {
    @Volatile var failures = 0
    @Volatile var done = false
}

@Serializable
internal data class Msg(
    val t: String,
    val h: String? = null,
    val n: String? = null,
    val x: String? = null,
    val c: String? = null,
    val box: String? = null,
    val dev: DeviceInfo? = null,
    val port: Int? = null,
    val epoch: String? = null,
    val since: Long? = null,
    val cursor: Long? = null,
    val records: List<SyncRecord>? = null,
    val next: Long? = null,
    val more: Boolean? = null,
    /** A command's content (Sur la TV), JSON. */
    val body: String? = null,
    val error: String? = null,
)

@Serializable
private data class Invitation(val h: String, val key: String, val dev: DeviceInfo)

/**
 * One device on the home network: answers other devices ([serve]) and calls them ([syncWith],
 * [pair], [send]). Everything after pairing goes through a channel only household members can
 * open (keys from the household key and fresh random numbers from both sides; AES-GCM).
 */
class SyncNode(
    private val store: NodeStore,
    private val engine: SyncEngine,
    private val now: () -> Long = System::currentTimeMillis,
    /** Records from another device changed something here. */
    private val onMerged: () -> Unit = {},
    /** A device just joined through this one. */
    private val onPaired: (DeviceInfo) -> Unit = {},
    /** A command from a household device (Sur la TV); returns an error to show there, or null. */
    private val onCommand: suspend (from: DeviceInfo, body: String) -> String? = { _, _ -> "Non pris en charge" },
) {
    private val random = SecureRandom()
    @Volatile var pairing: PairingHost? = null
    /** Port this device listens on, told to the others. */
    @Volatile var port: Int = 0

    // ------------------------------------------------------------------ server

    private var server: ServerSocket? = null
    private var acceptJob: Job? = null
    private val slots = Semaphore(MAX_CONNECTIONS)

    fun serve(scope: CoroutineScope, preferredPort: Int): Int {
        val s = runCatching { ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(preferredPort)) } }
            .getOrElse { ServerSocket(0) }
        server = s
        port = s.localPort
        acceptJob = scope.launch(Dispatchers.IO) {
            while (isActive) {
                val socket = runCatching { s.accept() }.getOrNull() ?: break
                if (!slots.tryAcquire()) { runCatching { socket.close() }; continue }
                launch {
                    try { socket.use { handle(it) } } catch (_: Exception) { } finally { slots.release() }
                }
            }
        }
        return port
    }

    fun stop() {
        runCatching { server?.close() }
        acceptJob?.cancel()
        server = null
    }

    private suspend fun handle(socket: Socket) {
        socket.soTimeout = TIMEOUT_MS
        val io = Io(socket)
        val first = io.readPlain()
        when (first.t) {
            "pair" -> hostPairing(io, first, socket.inetAddress.hostAddress.orEmpty())
            "hello" -> {
                val h = store.household()
                if (h == null || first.h != h.tag) { io.writePlain(Msg("error", error = "Pas de la même maison")); return }
                val nc = decode(first.n) ?: return
                val ns = ByteArray(16).also(random::nextBytes)
                io.writePlain(Msg("hello", n = encode(ns)))
                val ch = Secure(io, h.key, nc, ns, client = false)
                val who = ch.read()
                val peer = who.dev ?: return
                val peerEpoch = who.epoch ?: return
                store.seen(peer, socket.inetAddress.hostAddress.orEmpty(), who.port ?: 0)
                ch.write(Msg("who", dev = store.device, port = port, epoch = store.epoch(), cursor = store.cursor(peer.id, peerEpoch)))
                while (true) {
                    val m = try { ch.read() } catch (_: IOException) { return }
                    when (m.t) {
                        "pull" -> {
                            val (records, next) = engine.since(m.since ?: 0)
                            ch.write(Msg("records", records = records, next = next, more = records.size >= SyncEngine.PAGE))
                        }
                        "push" -> {
                            if (engine.merge(m.records.orEmpty())) onMerged()
                            m.next?.let { store.setCursor(peer.id, peerEpoch, it) }
                            ch.write(Msg("ok"))
                        }
                        "command" -> ch.write(Msg("ok", error = onCommand(peer, m.body.orEmpty())))
                        "bye" -> return
                        else -> ch.write(Msg("error", error = "?"))
                    }
                }
            }
        }
    }

    private suspend fun hostPairing(io: Io, first: Msg, host: String) {
        val p = pairing?.takeIf { !it.done && now() < it.expiresAt }
        if (p == null) { io.writePlain(Msg("error", error = "Aucun ajout d'appareil en cours sur cet appareil")); return }
        val session = Pake.Session(p.code, client = false, random = random)
        val keys = decode(first.x)?.let(session::keys)
        if (keys == null) { io.writePlain(Msg("error", error = "Échange invalide")); return }
        io.writePlain(Msg("pair", x = encode(session.message)))
        val confirm = io.readPlain()
        if (!constantEquals(decode(confirm.c) ?: ByteArray(0), keys.clientConfirm())) {
            p.failures++
            if (p.failures >= MAX_FAILURES) pairing = null
            io.writePlain(Msg("error", error = if (pairing == null) "Code incorrect. Trop d'essais : demandez un nouveau code." else "Code incorrect"))
            return
        }
        val dev = first.dev ?: return
        // Its data recorded before the other device asks for it (right after this answer).
        runCatching { engine.scan() }
        val invitation = Invitation(p.household.id, encode(p.household.key), store.device)
        val box = Gcm.seal(keys.enc, SyncJson.encodeToString(Invitation.serializer(), invitation).toByteArray())
        io.writePlain(Msg("pair", c = encode(keys.serverConfirm()), box = encode(box)))
        p.done = true
        pairing = null
        if (store.household()?.id != p.household.id) store.join(p.household)
        store.seen(dev, host, first.port ?: 0)
        onPaired(dev)
    }

    /** Shows [code] for [ms]: a device typing it joins this one's household (made now if none). */
    fun startPairing(code: String, ms: Long): PairingHost =
        PairingHost(code, store.household() ?: Household.create(random), now() + ms).also { pairing = it }

    // ------------------------------------------------------------------ client

    /** Joins the household of the device at [host] showing [code]. Returns that device. */
    suspend fun pair(host: String, port: Int, code: String): DeviceInfo = withContext(Dispatchers.IO) {
        connect(host, port).use { socket ->
            val io = Io(socket)
            val session = Pake.Session(code, client = true, random = random)
            io.writePlain(Msg("pair", x = encode(session.message), dev = store.device, port = this@SyncNode.port))
            val reply = io.readPlain()
            reply.error?.let { throw SyncException(it) }
            val keys = decode(reply.x)?.let(session::keys) ?: throw SyncException("Échange invalide")
            io.writePlain(Msg("confirm", c = encode(keys.clientConfirm())))
            val done = io.readPlain()
            done.error?.let { throw SyncException(it) }
            if (!constantEquals(decode(done.c) ?: ByteArray(0), keys.serverConfirm())) throw SyncException("Code incorrect")
            val inv = SyncJson.decodeFromString(Invitation.serializer(), String(Gcm.open(keys.enc, decode(done.box) ?: ByteArray(0))))
            val key = decode(inv.key)?.takeIf { it.size == 32 } ?: throw SyncException("Échange invalide")
            store.join(Household(inv.h, key))
            store.seen(inv.dev, host, port)
            inv.dev
        }
    }

    /** Both ways with the device at [host]: its new records here, then this device's there. */
    suspend fun syncWith(host: String, port: Int): DeviceInfo = session(host, port) { ch, peer, peerEpoch, theirCursor ->
        var since = store.cursor(peer.id, peerEpoch)
        var changed = false
        do {
            ch.write(Msg("pull", since = since))
            val page = ch.read()
            if (engine.merge(page.records.orEmpty())) changed = true
            since = page.next ?: since
            store.setCursor(peer.id, peerEpoch, since)
        } while (page.more == true)
        var mine = theirCursor
        do {
            val (records, next) = engine.since(mine)
            if (records.isEmpty()) break
            ch.write(Msg("push", records = records, next = next))
            if (ch.read().t != "ok") throw SyncException("Refusé")
            mine = next
        } while (records.size >= SyncEngine.PAGE)
        if (changed) onMerged()
        peer
    }

    /** Sends a command (Sur la TV); throws with the other device's message if it refuses. */
    suspend fun send(host: String, port: Int, body: String) {
        session(host, port) { ch, _, _, _ ->
            ch.write(Msg("command", body = body))
            ch.read().error?.let { throw SyncException(it) }
        }
    }

    private suspend fun <T> session(host: String, port: Int, block: suspend (Secure, DeviceInfo, String, Long) -> T): T = withContext(Dispatchers.IO) {
        val h = store.household() ?: throw SyncException("Aucun appareil associé")
        connect(host, port).use { socket ->
            val io = Io(socket)
            val nc = ByteArray(16).also(random::nextBytes)
            io.writePlain(Msg("hello", h = h.tag, n = encode(nc)))
            val hello = io.readPlain()
            hello.error?.let { throw SyncException(it) }
            val ch = Secure(io, h.key, nc, decode(hello.n) ?: throw SyncException("Échange invalide"), client = true)
            ch.write(Msg("who", dev = store.device, port = this@SyncNode.port, epoch = store.epoch()))
            val who = ch.read()
            val peer = who.dev ?: throw SyncException("Échange invalide")
            store.seen(peer, host, port)
            val result = block(ch, peer, who.epoch.orEmpty(), who.cursor ?: 0)
            runCatching { ch.write(Msg("bye")) }
            result
        }
    }

    private fun connect(host: String, port: Int) = Socket().apply {
        connect(InetSocketAddress(host, port), CONNECT_MS)
        soTimeout = TIMEOUT_MS
    }

    // ------------------------------------------------------------------ framing

    private class Io(socket: Socket) {
        val input = DataInputStream(socket.getInputStream().buffered())
        val output = DataOutputStream(socket.getOutputStream().buffered())

        fun writeFrame(b: ByteArray) { output.writeInt(b.size); output.write(b); output.flush() }

        fun readFrame(max: Int): ByteArray {
            val n = input.readInt()
            if (n < 0 || n > max) throw SyncException("Message trop long")
            return ByteArray(n).also { input.readFully(it) }
        }

        fun writePlain(m: Msg) = writeFrame(SyncJson.encodeToString(Msg.serializer(), m).toByteArray())
        fun readPlain(): Msg = SyncJson.decodeFromString(Msg.serializer(), String(readFrame(MAX_PLAIN)))
    }

    /** Session keys from the household key and both sides' random numbers; a counter per direction. */
    private class Secure(private val io: Io, householdKey: ByteArray, nc: ByteArray, ns: ByteArray, client: Boolean) {
        private val base = hmac(householdKey, "tv2026-session-v1".toByteArray() + nc + ns)
        private val sendKey = SecretKeySpec(hmac(base, if (client) "c2s" else "s2c"), "AES")
        private val recvKey = SecretKeySpec(hmac(base, if (client) "s2c" else "c2s"), "AES")
        private var sent = 0L
        private var received = 0L

        private fun nonce(counter: Long) = ByteBuffer.allocate(12).putInt(0).putLong(counter).array()

        fun write(m: Msg) {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE, sendKey, GCMParameterSpec(128, nonce(sent++)))
            io.writeFrame(c.doFinal(SyncJson.encodeToString(Msg.serializer(), m).toByteArray()))
        }

        fun read(): Msg {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, recvKey, GCMParameterSpec(128, nonce(received++)))
            val plain = try { c.doFinal(io.readFrame(MAX_FRAME)) } catch (e: java.security.GeneralSecurityException) {
                throw SyncException("Pas de la même maison")
            }
            return SyncJson.decodeFromString(Msg.serializer(), String(plain))
        }
    }

    companion object {
        const val DEFAULT_PORT = 47820
        private const val MAX_CONNECTIONS = 4
        private const val MAX_FAILURES = 5
        private const val TIMEOUT_MS = 15_000
        private const val CONNECT_MS = 4_000
        private const val MAX_PLAIN = 16 * 1024
        private const val MAX_FRAME = 16 * 1024 * 1024

        private fun encode(b: ByteArray): String = Base64.getEncoder().encodeToString(b)
        private fun decode(s: String?): ByteArray? = s?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }
    }
}

