package io.tv2026.android.core.sync

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * What one kind of synced fact looks like on this device. [snapshot]: everything there is,
 * by key, its value in a stable form (the same value gives the same text) and, when known,
 * when it last changed. [apply]: makes the device match a record from elsewhere (null value:
 * remove); false when it can't yet (its provider isn't set up).
 */
interface SyncSource {
    val type: String
    suspend fun snapshot(): Map<String, Local>
    suspend fun apply(key: String, value: String?): Boolean

    data class Local(val value: String, val updatedAt: Long? = null)
}

/**
 * Turns local changes into records ([scan]) and records from other devices into local
 * changes ([merge]). The device's tables stay the truth: a scan compares them with the
 * records held, so no write anywhere in the app has to know about sync.
 */
class SyncEngine(
    private val dao: SyncDao,
    private val sources: List<SyncSource>,
    private val deviceId: () -> String,
    private val now: () -> Long = System::currentTimeMillis,
    /** Encrypts the values kept of [SENSITIVE] types (passwords, TMDB key) in the database. */
    private val box: ValueBox = ValueBox.NONE,
) {
    private val lock = Mutex()

    /**
     * For each record that waits (it came from another device and couldn't be applied yet):
     * what this device had for that key when it arrived, null for nothing. A scan tells by it
     * the value that simply hasn't caught up — left alone — from one the person changed since,
     * which is a change like any other. Kept in memory (used under [lock]): after a restart it
     * is taken again at the first scan, so a change made across a restart waits with the record.
     */
    private val bases = HashMap<Pair<String, String>, String?>()

    /** How values are kept in sync_records. */
    interface ValueBox {
        fun seal(plain: String): String
        fun open(sealed: String): String?

        companion object {
            val NONE = object : ValueBox {
                override fun seal(plain: String) = plain
                override fun open(sealed: String) = sealed
            }
        }
    }

    private fun stored(r: SyncRecord) = if (r.type in SENSITIVE && r.value != null) r.copy(value = box.seal(r.value)) else r

    /**
     * The record as sent and compared; null when its sealed value can't be opened (key lost):
     * such a row is skipped, never read as a removal (null value) — that would remove the
     * provider or setting on every device of the household.
     */
    private fun SyncRecordEntity.plain(): SyncRecord? {
        val r = record()
        if (type !in SENSITIVE || value == null) return r
        return box.open(value)?.let { r.copy(value = it) }
    }

    private suspend fun put(r: SyncRecord, pending: Boolean = false) = dao.put(stored(r), pending)

    /**
     * The value the household has under this key; null when none, removed or unreadable.
     * For a source's own snapshot (called during a scan: takes no lock).
     */
    suspend fun heldValue(type: String, key: String): String? = dao.get(type, key)?.plain()?.value

    /** Records for what changed here since the last scan. True if there were any. */
    suspend fun scan(): Boolean = lock.withLock {
        var changed = false
        for (s in sources) {
            val local = s.snapshot()
            // An unreadable row counts as not held: the local value is recorded again, sealed anew.
            val held = dao.all(s.type).mapNotNull { row -> row.plain()?.let { r -> row.key to HeldRow(r.value, r.updatedAt, row.pending) } }.toMap()
            // Only what still waits has a base.
            bases.keys.removeAll { it.first == s.type && held[it.second]?.pending != true }
            /** True when the local state of a waiting key is the one it arrived on. */
            fun untouched(key: String, now: String?): Boolean {
                val k = s.type to key
                if (!bases.containsKey(k)) bases[k] = now
                return bases[k] == now
            }
            for ((key, l) in local) {
                val h = held[key]
                if (h != null && h.value == l.value) continue
                // A record that waits is newer than what this device still shows: recording the
                // old local value over it would undo that change here and on every device.
                if (h?.pending == true && untouched(key, l.value)) continue
                // After what is held, even if the clock says otherwise: this change is newer.
                val at = maxOf(l.updatedAt ?: now(), (h?.updatedAt ?: 0) + 1)
                put(SyncRecord(s.type, key, l.value, at, deviceId()))
                bases.remove(s.type to key)
                changed = true
            }
            for ((key, h) in held) {
                if (h.value == null || key in local) continue
                // Waiting and absent here: nothing to remove, unless the person removed since
                // what was here when the record arrived.
                if (h.pending && untouched(key, null)) continue
                bases.remove(s.type to key)
                put(SyncRecord(s.type, key, null, maxOf(now(), h.updatedAt + 1), deviceId()))
                changed = true
            }
        }
        changed
    }

    /** Takes records from another device: the newer ones are applied here. */
    suspend fun merge(records: List<SyncRecord>): Boolean = lock.withLock {
        val byType = sources.associateBy { it.type }
        var changed = false
        var providers = false
        val locals = HashMap<String, Map<String, SyncSource.Local>?>()
        // Providers first: progress refers to them.
        for (r in records.sortedBy { ORDER.indexOf(it.type).let { i -> if (i < 0) ORDER.size else i } }) {
            val source = byType[r.type] ?: continue
            val held = dao.get(r.type, r.key)
            if (held != null && !r.newerThan(held.record())) continue
            val applied = runCatching { source.apply(r.key, r.value) }
            // Unreadable (cut JSON, impossible values): never applicable, so not kept waiting.
            if (applied.exceptionOrNull() is IllegalArgumentException) continue
            val waits = !applied.getOrDefault(false)
            val k = r.type to r.key
            bases.remove(k)
            if (waits) {
                // What this device has now, read once per kind and only if a record has to wait.
                if (r.type !in locals) locals[r.type] = runCatching { source.snapshot() }.getOrNull()
                // Not readable now: taken at the next scan instead.
                locals[r.type]?.let { bases[k] = it[r.key]?.value }
            } else {
                // What was read of this kind is out of date now.
                locals.remove(r.type)
            }
            put(r, pending = waits)
            changed = true
            if (r.type == SyncTypes.PROVIDER) providers = true
        }
        // A provider set up: what was waiting for it can go in now.
        if (providers) retry()
        changed
    }

    /** Tries again the records that couldn't be applied (a provider was added since). */
    suspend fun retryPending() = lock.withLock { retry() }

    private suspend fun retry() {
        val byType = sources.associateBy { it.type }
        for (row in dao.pending()) {
            val p = row.plain() ?: continue
            val source = byType[p.type] ?: continue
            if (runCatching { source.apply(p.key, p.value) }.getOrDefault(false)) dao.applied(p.type, p.key)
        }
    }

    suspend fun since(seq: Long, limit: Int = PAGE): Pair<List<SyncRecord>, Long> {
        val rows = dao.since(seq, limit)
        return rows.mapNotNull { it.plain() } to (rows.lastOrNull()?.seq ?: seq)
    }

    private class HeldRow(val value: String?, val updatedAt: Long, val pending: Boolean)

    companion object {
        const val PAGE = 500
        val SENSITIVE = setOf(SyncTypes.PROVIDER, SyncTypes.SETTING)
        val ORDER = listOf(SyncTypes.PROVIDER, SyncTypes.SETTING, SyncTypes.PROGRESS, SyncTypes.WATCHED, SyncTypes.MY_LIST)
    }
}

object SyncTypes {
    const val PROVIDER = "provider"
    const val SETTING = "setting"
    const val PROGRESS = "progress"
    const val WATCHED = "watched"
    const val MY_LIST = "mylist"
    const val LIVE_FAVORITE = "livefav"
    const val REMINDER = "reminder"
    const val TITLE_CHOICE = "titlechoice"

    /** Every kind synced (a test checks none is left out). */
    val ALL: List<String> = listOf(PROVIDER, SETTING, PROGRESS, WATCHED, MY_LIST, LIVE_FAVORITE, REMINDER, TITLE_CHOICE)

    /** The kinds this version syncs, as kept by [SyncPrefs]. */
    fun signature(): String = ALL.sorted().joinToString(",")

    /**
     * A kind synced now that wasn't when [stored] was kept: what the others sent before was
     * skipped here (unknown then), so they are asked for everything again.
     */
    fun resendNeeded(stored: String?): Boolean =
        stored == null || !stored.split(',').toSet().containsAll(ALL)
}
