package io.tv2026.android.core.connection

import io.tv2026.android.core.data.ProviderIds

/**
 * One [ConnectionLock] per provider: each provider limits its own connections, so a film
 * playing from one never stops a download from another. Locks are made on first use;
 * preemption listeners apply to all of them, present and future.
 */
class ConnectionLocks {
    private val locks = HashMap<Int, ConnectionLock>()
    private val listeners = ArrayList<(provider: Int, holder: LockHolder) -> Unit>()

    /** The lock of [provider]. */
    fun of(provider: Int): ConnectionLock = synchronized(this) {
        locks.getOrPut(provider) { ConnectionLock().also { l -> listeners.forEach { f -> l.onPreemptRequested { f(provider, it) } } } }
    }

    /** The lock of the provider a film, episode or channel (app-wide id) comes from. */
    fun forMedia(id: Long): ConnectionLock = of(ProviderIds.provider(id))

    /** [listener] gets the provider whose lock asks, and the holder that must yield. */
    fun onPreemptRequested(listener: (provider: Int, holder: LockHolder) -> Unit): Unit = synchronized(this) {
        listeners += listener
        locks.forEach { (provider, l) -> l.onPreemptRequested { listener(provider, it) } }
    }
}
