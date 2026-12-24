package io.tv2026.android.core.reminder

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.sync.Identities
import kotlinx.coroutines.sync.withLock
import io.tv2026.android.core.sync.SyncSource
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "reminders", primaryKeys = ["stream_id", "start"])
data class ReminderEntity(
    @ColumnInfo(name = "stream_id") val streamId: Long,
    val start: Long,
    val stop: Long,
    @ColumnInfo(name = "channel_name") val channelName: String,
    val title: String,
    @ColumnInfo(name = "created_at") val createdAt: Long,
)

@Dao
interface ReminderDao {
    @Query("SELECT * FROM reminders ORDER BY start")
    fun observe(): Flow<List<ReminderEntity>>
    @Query("SELECT * FROM reminders ORDER BY start")
    suspend fun all(): List<ReminderEntity>
    @Upsert
    suspend fun upsert(r: ReminderEntity)
    @Query("DELETE FROM reminders WHERE stream_id = :streamId AND start = :start")
    suspend fun delete(streamId: Long, start: Long)
    @Query("DELETE FROM reminders WHERE start < :t")
    suspend fun deleteBefore(t: Long)
}

interface AlarmPort {
    val canExact: Boolean
    fun arm(key: String, at: Long, exact: Boolean)
    fun cancel(key: String)
}

/**
 * Programme reminders: a notification (or, on an open TV, a banner) shortly before a
 * programme starts. The table is the truth (synced between the household's devices);
 * [reconcile] arms the alarms it implies and cancels the ones it no longer does.
 */
class Reminders(
    private val dao: ReminderDao,
    private val alarms: AlarmPort,
    private val now: () -> Long,
    /** Keys whose alert has gone off; kept across processes (see [fire]). */
    private val fired: MutableSet<String> = HashSet(),
) {
    private val lock = kotlinx.coroutines.sync.Mutex()
    /** Keys armed by this process (an alarm left from before is checked when it fires). */
    private val armed = HashSet<String>()

    val all: Flow<List<ReminderEntity>> = dao.observe()

    /** Sets the reminder, or removes it if set; true when it is now set. */
    suspend fun toggle(streamId: Long, channel: String, title: String, start: Long, stop: Long): Boolean = lock.withLock {
        val set = dao.all().any { it.streamId == streamId && it.start == start }
        if (set) dao.delete(streamId, start)
        else dao.upsert(ReminderEntity(streamId, start, stop, channel, title, now()))
        !set
    }

    suspend fun remove(r: ReminderEntity) = dao.delete(r.streamId, r.start)

    /** The reminder an alarm was armed for, if still set. */
    suspend fun find(key: String): ReminderEntity? = dao.all().firstOrNull { key(it.streamId, it.start) == key }

    /**
     * An alarm went off for [key]: true the first time, false after. Its alarm is not armed
     * again — re-arming a past time makes it go off at once (it would on every process start
     * in the minutes before the programme, the start an alarm itself causes).
     */
    suspend fun fire(key: String): Boolean = lock.withLock { fired.add(key) }

    suspend fun reconcile() = lock.withLock {
        val t = now()
        dao.deleteBefore(t - PRUNE_AFTER)
        val rows = dao.all()
        // Removed (or pruned) ones forget they fired: set again, they alert again.
        fired.retainAll(rows.mapTo(HashSet()) { key(it.streamId, it.start) })
        val want = rows.filter { it.start > t && key(it.streamId, it.start) !in fired }
        val keys = want.mapTo(HashSet()) { key(it.streamId, it.start) }
        for (k in armed - keys) alarms.cancel(k)
        val exact = alarms.canExact
        for (r in want) alarms.arm(key(r.streamId, r.start), if (exact) r.start - LEAD else r.start - WINDOW, exact)
        armed.clear(); armed += keys
    }

    companion object {
        /** Exact alarm: this long before the start. */
        const val LEAD = 120L
        /**
         * No exact alarms allowed: a window opening this long before and closing [LEAD] before
         * (10 minutes: Android 14 stretches shorter ones; the text gives the time).
         */
        const val WINDOW = 720L
        private const val PRUNE_AFTER = 3_600L

        fun key(streamId: Long, start: Long) = "$streamId@$start"

        fun text(r: ReminderEntity, now: Long, time: (Long) -> String): String {
            val left = r.start - now
            val whenText = when {
                left <= 0 -> "Maintenant"
                left <= 180 -> "Dans ${(left + 59) / 60} min"
                else -> "À ${time(r.start)}"
            }
            return "$whenText sur ${r.channelName} : ${r.title}"
        }
    }
}

/** Reminders across the household: keyed by provider identity, channel and start. */
class ReminderSource(private val dao: ReminderDao, private val ids: Identities) : SyncSource {
    override val type = io.tv2026.android.core.sync.SyncTypes.REMINDER

    @kotlinx.serialization.Serializable
    internal data class Value(val stop: Long, val ch: String, val title: String, val at: Long)

    private companion object {
        /** Year 3000, in epoch seconds. */
        const val MAX_TIME = 32_503_680_000L
        const val MAX_LENGTH = 2 * 86_400L
        const val MAX_TEXT = 200
    }

    override suspend fun snapshot(): Map<String, SyncSource.Local> = buildMap {
        for (r in dao.all()) {
            val identity = ids.identity(ProviderIds.provider(r.streamId)) ?: continue
            put(
                "$identity|${ProviderIds.remote(r.streamId)}|${r.start}",
                SyncSource.Local(io.tv2026.android.core.sync.SyncJson.encodeToString(Value.serializer(), Value(r.stop, r.channelName, r.title, r.createdAt))),
            )
        }
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        val parts = key.split('|')
        if (parts.size != 3) return false
        val remote = parts[1].toLongOrNull()?.takeIf { ProviderIds.fits(it) } ?: return false
        val start = parts[2].toLongOrNull() ?: return false
        val id = ids.idOf(parts[0])?.let { ProviderIds.global(it, remote) } ?: return false
        if (value == null) { dao.delete(id, start); return true }
        val v = io.tv2026.android.core.sync.SyncJson.decodeFromString(Value.serializer(), value)
        // From the network: times an alarm can be set for (no overflow once in milliseconds),
        // texts of a size a notification can show. Anything else is unreadable, not waiting.
        require(start in 1..MAX_TIME && v.stop > start && v.stop - start <= MAX_LENGTH) { "reminder times" }
        dao.upsert(ReminderEntity(id, start, v.stop, v.ch.take(MAX_TEXT), v.title.take(MAX_TEXT), v.at.coerceIn(0, MAX_TIME * 1000)))
        return true
    }
}
