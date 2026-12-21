package io.tv2026.android.core.download

import io.tv2026.android.core.connection.ConnectionLock
import io.tv2026.android.core.connection.ConnectionLocks
import io.tv2026.android.core.connection.LockHolder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class DownloadManagerTest {
    @get:Rule val tmp = TemporaryFolder()
    private val data = testBytes(200_000)
    private lateinit var srv: RangeServer
    private lateinit var scope: CoroutineScope
    private val dao = MemDownloadDao()
    private val locks = ConnectionLocks()
    private val lock = locks.of(0)
    private val network = MutableStateFlow(true)
    private lateinit var mgr: DownloadManager

    @Before fun setUp() {
        srv = RangeServer(data)
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        mgr = DownloadManager(
            dao = dao, locks = locks, downloader = BlockDownloader(OkHttpClient(), blockBytes = 16_000),
            urlFor = { srv.url() }, root = { tmp.root }, networkAllowed = network, scope = scope,
        )
        mgr.start()
    }

    @After fun tearDown() { scope.cancel(); srv.close() }

    private fun movie(id: Long = 1, name: String = "Dune") = DownloadRequest(DownloadKind.MOVIE, id, name, "mkv")

    private suspend fun awaitStatus(id: Long, s: DownloadStatus, ms: Long = 10_000): DownloadEntity =
        withTimeout(ms) { while (true) { dao.get(id)?.takeIf { it.status == s }?.let { return@withTimeout it }; delay(10) }; error("") }

    @Test fun `downloads to the final path and frees the connection`() = runBlocking {
        val id = mgr.enqueue(movie())
        val row = awaitStatus(id, DownloadStatus.COMPLETED)
        val f = File(tmp.root, "Films/Dune.mkv")
        assertEquals(f.path, row.destPath)
        assertArrayEquals(data, f.readBytes())
        assertFalse(FileNames.partFile(f).exists())
        assertEquals(200_000L, row.receivedBytes); assertEquals(200_000L, row.totalBytes)
        withTimeout(2_000) { while (lock.isBusy()) delay(5) }
        assertEquals(f, mgr.localFile(DownloadKind.MOVIE, 1))
    }

    @Test fun `queue is sequential and names do not collide`() = runBlocking {
        val a = mgr.enqueue(movie(1, "Dune")); val b = mgr.enqueue(movie(2, "Dune"))
        awaitStatus(a, DownloadStatus.COMPLETED); awaitStatus(b, DownloadStatus.COMPLETED)
        assertEquals("Dune (2).mkv", dao.get(b)!!.fileName)
        assertEquals(a, mgr.enqueue(movie(1, "Dune"))) // same title: same item
    }

    @Test fun `playback preempts and the download resumes where it stopped`() = runBlocking {
        srv.throttleBytesPer10ms = 2_000 // ~200 KB/s: about one second for the file
        val id = mgr.enqueue(movie())
        awaitStatus(id, DownloadStatus.DOWNLOADING)
        withTimeout(5_000) { while ((File(tmp.root, "Films/Dune.mkv.part").takeIf { it.exists() }?.length() ?: 0) < 20_000) delay(5) }
        val token = withTimeout(5_000) { lock.acquire(LockHolder.PLAYBACK) } // the player arrives
        val queued = awaitStatus(id, DownloadStatus.QUEUED)
        assertTrue(queued.receivedBytes > 0)
        val requestsBefore = srv.ranges.size
        delay(300)
        assertEquals("no request while playing", requestsBefore, srv.ranges.size)
        srv.throttleBytesPer10ms = 0
        lock.release(token)
        awaitStatus(id, DownloadStatus.COMPLETED)
        assertArrayEquals(data, File(tmp.root, "Films/Dune.mkv").readBytes())
        val resumeRange = srv.ranges[requestsBefore]!!
        assertFalse("resumed, not restarted: $resumeRange", resumeRange.startsWith("bytes=0-"))
    }

    @Test fun `a provider playing does not hold up another provider's download`(): Unit = runBlocking {
        // Provider 0 plays; its item waits. An item of provider 1 added afterwards starts.
        val playing = lock.acquire(LockHolder.PLAYBACK)
        val a = mgr.enqueue(movie(1, "Dune"))
        delay(200)
        assertEquals(DownloadStatus.QUEUED, dao.get(a)!!.status)
        val other = io.tv2026.android.core.data.ProviderIds.global(1, 7)
        val b = mgr.enqueue(movie(other, "Arrival"))
        awaitStatus(b, DownloadStatus.COMPLETED)
        assertEquals(DownloadStatus.QUEUED, dao.get(a)!!.status)
        // Provider 1's lock asking to yield doesn't touch a transfer of provider 0.
        lock.release(playing)
        awaitStatus(a, DownloadStatus.COMPLETED)
    }

    @Test fun `a preemption from another provider is ignored`(): Unit = runBlocking {
        srv.throttleBytesPer10ms = 2_000
        val id = mgr.enqueue(movie())
        awaitStatus(id, DownloadStatus.DOWNLOADING)
        // Provider 1: a download holds it (none here, so take it as one) and the player queues.
        val l1 = locks.of(1)
        val d = l1.acquire(LockHolder.DOWNLOAD)
        val waiting = launch { l1.release(l1.acquire(LockHolder.PLAYBACK)) }
        delay(200)
        assertEquals(DownloadStatus.DOWNLOADING, dao.get(id)!!.status)
        l1.release(d); waiting.join()
        srv.throttleBytesPer10ms = 0
        awaitStatus(id, DownloadStatus.COMPLETED)
    }

    @Test fun `pause keeps the part and resume completes it`() = runBlocking {
        srv.throttleBytesPer10ms = 2_000
        val id = mgr.enqueue(movie())
        awaitStatus(id, DownloadStatus.DOWNLOADING); delay(150)
        mgr.pause(id)
        val paused = awaitStatus(id, DownloadStatus.PAUSED)
        delay(200)
        assertEquals(DownloadStatus.PAUSED, dao.get(id)!!.status)
        assertTrue(File(tmp.root, "Films/Dune.mkv.part").length() >= paused.receivedBytes)
        srv.throttleBytesPer10ms = 0
        mgr.resume(id)
        awaitStatus(id, DownloadStatus.COMPLETED)
        assertArrayEquals(data, File(tmp.root, "Films/Dune.mkv").readBytes())
    }

    @Test fun `integrity failure is final and keeps the bytes for inspection`() = runBlocking {
        srv.override = { i, _ -> if (i == 1) MockResponse().setResponseCode(206).setHeader("Content-Range", "bytes 0-9/200000").setBody("0123456789") else null }
        val id = mgr.enqueue(movie())
        val row = awaitStatus(id, DownloadStatus.FAILED)
        assertNotNull(row.error)
        assertFalse(lock.isBusy())
    }

    @Test fun `transient provider error is retried automatically`(): Unit = runBlocking {
        srv.override = { i, _ -> if (i == 0) MockResponse().setResponseCode(503) else null }
        val id = mgr.enqueue(movie())
        val r = awaitStatus(id, DownloadStatus.RETRYING)
        assertTrue(r.error!!.contains("503"))
        withTimeout(1_000) { while (mgr.status.value.retryNotes[id] == null) delay(5) }
        assertEquals("Nouvel essai dans 3 s", mgr.status.value.retryNotes[id])
        awaitStatus(id, DownloadStatus.COMPLETED, ms = 10_000) // first backoff is 3 s
    }

    @Test fun `waits for the network rule`(): Unit = runBlocking {
        network.value = false
        val id = mgr.enqueue(movie())
        withTimeout(2_000) { while (mgr.status.value.waiting != Waiting.NETWORK) delay(5) }
        assertEquals(0, srv.ranges.size)
        network.value = true
        awaitStatus(id, DownloadStatus.COMPLETED)
    }

    @Test fun `not enough space fails before downloading`() = runBlocking {
        scope.cancel()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        mgr = DownloadManager(dao, locks, BlockDownloader(OkHttpClient(), 16_000), { srv.url() }, { tmp.root }, network, scope, freeSpace = { 1_000 })
        mgr.start()
        val id = mgr.enqueue(movie())
        val row = awaitStatus(id, DownloadStatus.FAILED)
        assertTrue(row.error!!.startsWith("Espace insuffisant"))
        assertEquals(1, srv.ranges.size)
    }

    @Test fun `delete removes the item and its files`() = runBlocking {
        val id = mgr.enqueue(movie())
        awaitStatus(id, DownloadStatus.COMPLETED)
        mgr.delete(id)
        assertNull(dao.get(id))
        assertFalse(File(tmp.root, "Films/Dune.mkv").exists())
    }
}

/** In-memory [DownloadDao]. */
class MemDownloadDao : DownloadDao() {
    private val rows = MutableStateFlow<Map<Long, DownloadEntity>>(emptyMap())
    private var next = 1L
    private fun put(r: DownloadEntity) = synchronized(this) { rows.value = rows.value + (r.id to r) }
    private fun all() = rows.value.values.sortedBy { it.queuePosition }

    override fun observeAll(): Flow<List<DownloadEntity>> = rows.map { all() }
    override fun observe(kind: DownloadKind, streamId: Long) = rows.map { m -> m.values.firstOrNull { it.kind == kind && it.streamId == streamId } }
    override fun observeKind(kind: DownloadKind) = rows.map { m -> m.values.filter { it.kind == kind } }
    override suspend fun get(id: Long) = rows.value[id]
    override suspend fun find(kind: DownloadKind, streamId: Long) = all().firstOrNull { it.kind == kind && it.streamId == streamId }
    override suspend fun runnable() = all().filter { it.status == DownloadStatus.QUEUED || it.status == DownloadStatus.RETRYING }
    override suspend fun pendingCount() = all().count { it.status in setOf(DownloadStatus.QUEUED, DownloadStatus.RETRYING, DownloadStatus.DOWNLOADING) }
    override suspend fun countWithPath(path: String) = all().count { it.destPath == path }
    override suspend fun maxPosition() = all().maxOfOrNull { it.queuePosition } ?: 0L
    override suspend fun insert(row: DownloadEntity): Long = synchronized(this) {
        if (find0(row.kind, row.streamId) != null) return -1
        val id = next++; put(row.copy(id = id)); id
    }
    private fun find0(k: DownloadKind, s: Long) = rows.value.values.firstOrNull { it.kind == k && it.streamId == s }
    override suspend fun update(row: DownloadEntity) = put(row)
    private fun mod(id: Long, f: (DownloadEntity) -> DownloadEntity) = synchronized(this) { rows.value[id]?.let { put(f(it)) } }
    override suspend fun updateProgress(id: Long, received: Long, total: Long?, now: Long) { mod(id) { it.copy(receivedBytes = received, totalBytes = total, updatedAt = now) } }
    override suspend fun updateStatus(id: Long, status: DownloadStatus, error: String?, now: Long) { mod(id) { it.copy(status = status, error = error, updatedAt = now) } }
    override suspend fun updatePosition(id: Long, position: Long) { mod(id) { it.copy(queuePosition = position) } }
    override suspend fun resetInterrupted() { all().filter { it.status == DownloadStatus.DOWNLOADING || it.status == DownloadStatus.RETRYING }.forEach { r -> mod(r.id) { it.copy(status = DownloadStatus.QUEUED) } } }
    override suspend fun delete(id: Long) = synchronized(this) { rows.value = rows.value - id }
    override suspend fun deleteFailed() = synchronized(this) { rows.value = rows.value.filterValues { it.status != DownloadStatus.FAILED } }
}
