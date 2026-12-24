package io.tv2026.android.core.epg

import androidx.room.Dao
import androidx.room.Entity
import io.tv2026.android.core.db.insertMany
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Index
import androidx.room.PrimaryKey
import java.io.InputStream
import kotlinx.coroutines.sync.withLock

/** Title index of the guide (search): follows epg_programmes through Room's triggers. */
@androidx.room.Fts4(contentEntity = EpgProgrammeEntity::class, tokenizer = androidx.room.FtsOptions.TOKENIZER_UNICODE61)
@Entity(tableName = "epg_fts")
data class EpgFtsEntity(val title: String)

@Entity(tableName = "epg_programmes", indices = [Index(value = ["provider", "channel", "start"])])
data class EpgProgrammeEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val provider: Int,
    val channel: String,
    val start: Long,
    val stop: Long,
    val title: String,
    val description: String?,
)

/** Same columns, filled while a guide downloads (see [GuideImporter]). */
@Entity(tableName = "epg_staging", indices = [Index(value = ["provider"])])
data class EpgStagingEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val provider: Int,
    val channel: String,
    val start: Long,
    val stop: Long,
    val title: String,
    val description: String?,
)

interface GuideStore {
    suspend fun clearStaging(provider: Int)
    suspend fun stage(rows: List<EpgProgrammeEntity>)
    suspend fun publish(provider: Int)
}

/**
 * Fills the guide of one provider from its XMLTV file: only its channels' programmes, only
 * those inside [from]..[to] (epoch seconds). They go to a staging table in small batches,
 * then replace the old guide in one short transaction: the download (a minute on a big
 * panel) never holds a write lock, and a failed one leaves the old guide as it was.
 */
class GuideImporter(private val store: GuideStore, private val batch: Int = 2_000) {
    /** What an import did: programmes kept; ms reading + staging, ms swapping in. */
    data class Result(val kept: Int, val readMs: Long, val publishMs: Long, val stageMs: Long = 0)

    /**
     * [commit] runs the final swap, or returns false without running it when the provider was
     * removed meanwhile (its guide must not come back): nothing is then left staged.
     */
    suspend fun import(
        provider: Int, input: InputStream, channels: Set<String>, from: Long, to: Long,
        commit: suspend (suspend () -> Unit) -> Boolean = { it(); true },
    ): Result {
        store.clearStaging(provider)
        val t0 = System.currentTimeMillis()
        var kept = 0
        var stageMs = 0L
        suspend fun flush(rows: List<EpgProgrammeEntity>) {
            val t = System.currentTimeMillis()
            store.stage(rows)
            stageMs += System.currentTimeMillis() - t
        }
        try {
            val rows = ArrayList<EpgProgrammeEntity>(batch)
            for (p in Xmltv.parse(input)) {
                if (p.channel !in channels || p.stop <= from || p.start >= to) continue
                rows += EpgProgrammeEntity(provider = provider, channel = p.channel, start = p.start, stop = p.stop, title = p.title, description = p.description)
                kept++
                if (rows.size >= batch) { flush(rows.toList()); rows.clear() }
            }
            if (rows.isNotEmpty()) flush(rows.toList())
        } catch (e: Throwable) {
            // Also when cancelled (the app closing mid-import): nothing half-read is left staged.
            kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { store.clearStaging(provider) }
            throw e
        }
        val t1 = System.currentTimeMillis()
        if (!commit { store.publish(provider) }) {
            kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { store.clearStaging(provider) }
            kept = 0
        }
        return Result(kept, t1 - t0 - stageMs, System.currentTimeMillis() - t1, stageMs)
    }
}

object Guide {
    /** Replay reaches up to a week back (the provider's archive); without it, just what is on. */
    private const val BACK_REPLAY = 7 * 86_400L
    private const val BACK_PLAIN = 2 * 3_600L
    private const val AHEAD = 3 * 86_400L

    /** The programmes kept, in epoch seconds: from..to. */
    fun window(now: Long, replay: Boolean): Pair<Long, Long> = now - (if (replay) BACK_REPLAY else BACK_PLAIN) to now + AHEAD

    /** A guide over 20 h old is fetched again (programmes change; a day's worth just ended). */
    fun stale(lastAt: Long?, now: Long): Boolean = lastAt == null || lastAt > now || now - lastAt > 20 * 3_600L
}

@Dao
abstract class GuideDao(private val db: androidx.room.RoomDatabase) : GuideStore {
    @Query("DELETE FROM epg_staging WHERE provider = :provider")
    abstract override suspend fun clearStaging(provider: Int)

    /** One batch, in one transaction, many rows per statement (see insertMany). */
    @Transaction
    override suspend fun stage(rows: List<EpgProgrammeEntity>) {
        db.openHelper.writableDatabase.insertMany("epg_staging", STAGING_COLUMNS, rows) { r ->
            long(r.provider.toLong()); text(r.channel); long(r.start); long(r.stop); text(r.title); text(r.description)
        }
    }

    @Query("DELETE FROM epg_programmes WHERE provider = :provider")
    abstract suspend fun deleteProvider(provider: Int)

    /** A programme listed twice (guides merged from several sources) is kept once: the first. */
    @Query("INSERT INTO epg_programmes (provider, channel, start, stop, title, description) SELECT provider, channel, start, stop, title, description FROM epg_staging WHERE id IN (SELECT MIN(id) FROM epg_staging WHERE provider = :provider GROUP BY channel, start)")
    protected abstract suspend fun copyStaging(provider: Int)

    @Transaction
    override suspend fun publish(provider: Int) {
        deleteProvider(provider)
        copyStaging(provider)
        clearStaging(provider)
    }

    @Query("SELECT COUNT(*) FROM epg_programmes WHERE provider = :provider")
    abstract suspend fun count(provider: Int): Int

    /** Whether the provider has a guide, followed as imports land. */
    @Query("SELECT EXISTS(SELECT 1 FROM epg_programmes WHERE provider = :provider)")
    abstract fun hasGuide(provider: Int): kotlinx.coroutines.flow.Flow<Boolean>

    /** One channel's programmes overlapping [from]..[to], in order (a grid row). */
    @Query("SELECT * FROM epg_programmes WHERE provider = :provider AND channel = :channel AND stop > :from AND start < :to ORDER BY start")
    abstract suspend fun programmes(provider: Int, channel: String, from: Long, to: Long): List<EpgProgrammeEntity>

    /** What is on at [now] on these channels. */
    @Query("SELECT * FROM epg_programmes WHERE provider = :provider AND channel IN (:channels) AND start <= :now AND stop > :now")
    abstract suspend fun onNow(provider: Int, channels: List<String>, now: Long): List<EpgProgrammeEntity>

    /**
     * Programmes whose title matches [q] (an FTS query, see ProgrammeSearch) still on or to
     * come at [now], soonest first. Ordered before the limit: a common word matches far more
     * programmes than are shown, mostly ended ones.
     */
    @Query("SELECT p.* FROM epg_programmes p JOIN epg_fts ON p.id = epg_fts.rowid WHERE epg_fts MATCH :q AND p.provider = :provider AND p.stop > :now ORDER BY p.start LIMIT :limit")
    abstract suspend fun searchComing(provider: Int, q: String, now: Long, limit: Int = 200): List<EpgProgrammeEntity>

    /** The same, ended between [from] and [now], latest first (for replay). */
    @Query("SELECT p.* FROM epg_programmes p JOIN epg_fts ON p.id = epg_fts.rowid WHERE epg_fts MATCH :q AND p.provider = :provider AND p.stop <= :now AND p.start >= :from ORDER BY p.start DESC LIMIT :limit")
    abstract suspend fun searchEnded(provider: Int, q: String, from: Long, now: Long, limit: Int = 100): List<EpgProgrammeEntity>

    /** What starts between [from] and [to] on these channels ("Ce soir à la TV"). */
    @Query("SELECT * FROM epg_programmes WHERE provider = :provider AND channel IN (:channels) AND start >= :from AND start < :to ORDER BY start LIMIT :limit")
    abstract suspend fun starting(provider: Int, channels: List<String>, from: Long, to: Long, limit: Int = 60): List<EpgProgrammeEntity>

    /** All of one channel's programmes kept, in order (its day list). */
    @Query("SELECT * FROM epg_programmes WHERE provider = :provider AND channel = :channel ORDER BY start")
    abstract suspend fun channel(provider: Int, channel: String): List<EpgProgrammeEntity>

    companion object {
        val STAGING_COLUMNS = listOf("provider", "channel", "start", "stop", "title", "description")
    }
}

/**
 * Keeps each provider's guide fresh: after a catalogue update and, when the app opens, if it
 * is over [Guide.stale] old. [source] opens the provider's XMLTV; [channels] gives its
 * channels' guide ids and whether any has replay.
 */
class GuideRefresher(
    private val importer: GuideImporter,
    private val prefs: android.content.SharedPreferences,
    private val providers: () -> List<Int>,
    private val channels: suspend (Int) -> Pair<Set<String>, Boolean>,
    private val source: (Int) -> InputStream,
    private val log: (String) -> Unit = {},
    private val now: () -> Long = { System.currentTimeMillis() / 1000 },
    private val allowed: () -> Boolean = { true },
    /** Runs the write if the provider is still set up, under the catalogue's write lock. */
    private val ifKept: suspend (Int, suspend () -> Unit) -> Boolean = { _, write -> write(); true },
) {
    private val lock = kotlinx.coroutines.sync.Mutex()
    private val _running = kotlinx.coroutines.flow.MutableStateFlow(false)
    /** An import is under way (the guide screen says so). */
    val running: kotlinx.coroutines.flow.StateFlow<Boolean> = _running

    /**
     * Imports the guides that are due ([force]: all). Automatic ones follow the downloads'
     * Wi-Fi rule ([allowed]); one the user [requested] does not wait for Wi-Fi.
     */
    suspend fun refresh(force: Boolean, requested: Boolean = false) = lock.withLock {
        if (!requested && !allowed()) return@withLock
        _running.value = true
        try { refreshAll(force) } finally { _running.value = false }
    }

    private suspend fun refreshAll(force: Boolean) {
        for (p in providers()) {
            val key = "at_$p"
            if (!force && !Guide.stale(prefs.getLong(key, -1).takeIf { it >= 0 }, now())) continue
            val (ids, replay) = channels(p)
            if (ids.isEmpty()) continue
            val (from, to) = Guide.window(now(), replay)
            val started = System.currentTimeMillis()
            runCatching {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    source(p).use { importer.import(p, it, ids, from, to, commit = { write -> ifKept(p, write) }) }
                }
            }.onSuccess { r ->
                // Not for a provider removed meanwhile: its number may serve again.
                if (p in providers()) prefs.edit().putLong(key, now()).apply()
                log("guide p$p: ${r.kept} programmes in ${System.currentTimeMillis() - started} ms (download+read ${r.readMs} ms, stage ${r.stageMs} ms, swap ${r.publishMs} ms)")
            }.onFailure { e ->
                if (e is kotlinx.coroutines.CancellationException) throw e
                log("guide p$p failed: ${e.javaClass.simpleName}")
            }
        }
    }
}
