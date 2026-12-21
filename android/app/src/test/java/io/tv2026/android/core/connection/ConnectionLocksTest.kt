package io.tv2026.android.core.connection

import io.tv2026.android.core.data.ProviderIds
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionLocksTest {
    @Test fun eachProviderHasItsOwnLock(): Unit = runBlocking {
        val locks = ConnectionLocks()
        val a = locks.forMedia(42)
        val b = locks.forMedia(ProviderIds.global(1, 42))
        assertSame(a, locks.of(0))
        assertSame(b, locks.of(1))
        // Playing from provider 1 leaves provider 0 free (no wait, no preemption).
        val t = b.acquire(LockHolder.PLAYBACK)
        assertFalse(a.isBusy())
        val d = a.acquire(LockHolder.DOWNLOAD)
        assertTrue(a.isBusy() && b.isBusy())
        a.release(d); b.release(t)
    }

    @Test fun preemptListenerReachesLocksMadeLater(): Unit = runBlocking {
        val locks = ConnectionLocks()
        val seen = mutableListOf<LockHolder>()
        locks.onPreemptRequested { provider, h -> assertEquals(3, provider); seen += h }
        val lock = locks.of(3) // made after the listener
        val d = lock.acquire(LockHolder.DOWNLOAD)
        val waiting = launch { lock.release(lock.acquire(LockHolder.PLAYBACK)) }
        kotlinx.coroutines.yield()
        assertEquals(listOf(LockHolder.DOWNLOAD), seen)
        lock.release(d)
        waiting.join()
    }
}
