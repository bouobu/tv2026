package io.tv2026.android.core.sync

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/** A device seen on the network: its id, household tag, and whether it shows a pairing code. */
data class Found(val deviceId: String, val tag: String, val pairing: Boolean, val host: String, val port: Int, val name: String = "")

/**
 * The app's devices on the home network (DNS-SD "_tv2026._tcp", what Chromecast and printers
 * use). Advertises this one, and reports the others as they're resolved.
 */
class Discovery(
    context: Context,
    private val scope: CoroutineScope,
    private val onFound: (Found) -> Unit,
    /** A service gone from the network (its name). */
    private val onLost: (String) -> Unit = {},
) {
    private val nsd = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private var registration: NsdManager.RegistrationListener? = null
    private var discovery: NsdManager.DiscoveryListener? = null
    private val toResolve = Channel<NsdServiceInfo>(Channel.UNLIMITED)
    private var resolver: Job? = null
    private var ownName: String? = null

    /** (Re)announces this device. */
    fun advertise(deviceId: String, port: Int, tag: String, pairing: Boolean) {
        unadvertise()
        val info = NsdServiceInfo().apply {
            serviceName = "tv2026-" + deviceId.take(8)
            serviceType = TYPE
            setPort(port)
            setAttribute("d", deviceId)
            setAttribute("h", tag)
            setAttribute("p", if (pairing) "1" else "0")
        }
        ownName = info.serviceName
        val l = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(i: NsdServiceInfo) { ownName = i.serviceName }
            override fun onRegistrationFailed(i: NsdServiceInfo, code: Int) {}
            override fun onServiceUnregistered(i: NsdServiceInfo) {}
            override fun onUnregistrationFailed(i: NsdServiceInfo, code: Int) {}
        }
        runCatching { nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, l); registration = l }
    }

    fun unadvertise() {
        registration?.let { runCatching { nsd.unregisterService(it) } }
        registration = null
    }

    fun startSearch() {
        if (discovery != null) return
        resolver = scope.launch { for (s in toResolve) resolve(s)?.let(onFound) }
        val l = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(s: NsdServiceInfo) { if (s.serviceName != ownName) toResolve.trySend(s) }
            override fun onServiceLost(s: NsdServiceInfo) { onLost(s.serviceName) }
            override fun onDiscoveryStarted(t: String) {}
            override fun onDiscoveryStopped(t: String) {}
            override fun onStartDiscoveryFailed(t: String, code: Int) {}
            override fun onStopDiscoveryFailed(t: String, code: Int) {}
        }
        runCatching { nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, l); discovery = l }
    }

    fun stopSearch() {
        discovery?.let { runCatching { nsd.stopServiceDiscovery(it) } }
        discovery = null
        resolver?.cancel()
        resolver = null
    }

    /** One at a time (older Android refuses a second resolve while one runs). */
    @Suppress("DEPRECATION")
    private suspend fun resolve(s: NsdServiceInfo): Found? = withTimeoutOrNull(8_000) {
        suspendCancellableCoroutine { cont ->
            val l = object : NsdManager.ResolveListener {
                override fun onResolveFailed(i: NsdServiceInfo, code: Int) { if (cont.isActive) cont.resume(null) }
                override fun onServiceResolved(i: NsdServiceInfo) {
                    val a = i.attributes
                    fun attr(k: String) = a[k]?.let { String(it) }.orEmpty()
                    val host = i.host?.hostAddress
                    val found = if (host != null && attr("d").isNotEmpty()) Found(attr("d"), attr("h"), attr("p") == "1", host, i.port, s.serviceName) else null
                    if (cont.isActive) cont.resume(found)
                }
            }
            runCatching { nsd.resolveService(s, l) }.onFailure { if (cont.isActive) cont.resume(null) }
        }
    }

    private companion object { const val TYPE = "_tv2026._tcp" }
}
