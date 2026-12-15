package io.tv2026.android.core.connection

import io.tv2026.android.core.data.ProviderIds

/**
 * One [ConnectionLock] per provider: each provider limits its own connections, so a film
 * playing from one never stops a download from another. Locks are made on first use;
 * preemption listeners apply to all of them, present and future.
 */
class ConnectionLocks {
    private val locks = HashMap<Int, ConnectionLock>()
    private val listeners = ArrayList<(LockHolder) -> Unit>()

    /** The lock of [provider]. */
    fun of(provider: Int): ConnectionLock = synchronized(this) {
        locks.getOrPut(provider) { ConnectionLock().also { l -> listeners.forEach { l.onPreemptRequested(it) } } }
    }

    /** The lock of the provider a film, episode or channel (app-wide id) comes from. */
    fun forMedia(id: Long): ConnectionLock = of(ProviderIds.provider(id))

    fun onPreemptRequested(listener: (LockHolder) -> Unit): Unit = synchronized(this) {
        listeners += listener
        locks.values.forEach { it.onPreemptRequested(listener) }
    }
}
