package io.tv2026.android.core.epg

import io.tv2026.android.core.model.EpgEntry
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.player.ProgressStore
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap

/** Catch-up of a guide programme (the provider's /timeshift/). */
object Replay {
    /** What a programme's sheet offers: start the airing one over, or watch an ended one again. */
    enum class Offer { NONE, RESTART, REPLAY }

    private val TEXT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")

    /** [epoch] as the provider writes its programme starts: local time in [zone]. */
    fun startText(epoch: Long, zone: ZoneId): String = TEXT.format(Instant.ofEpochSecond(epoch).atZone(zone))

    /**
     * The channel must have an archive, and the programme must have started within the last
     * [days] (the provider keeps that long; its length per channel is not known here).
     */
    fun offer(hasArchive: Boolean, start: Long, stop: Long, now: Long, days: Int = 7): Offer = when {
        !hasArchive || start < now - days * 86_400L || start > now -> Offer.NONE
        now < stop -> Offer.RESTART
        else -> Offer.REPLAY
    }
}

/**
 * The provider-local start text of a programme for its catch-up URL. The provider's own
 * programme table ([table], per stream) is authoritative, as on the desktop; failing that,
 * the guide's UTC start in the provider's [timezone] (asked once per provider), else in the
 * [device]'s.
 */
class ReplayResolver(
    private val table: suspend (Long) -> List<EpgEntry>,
    private val timezone: suspend (Int) -> String?,
    private val device: ZoneId = ZoneId.systemDefault(),
) {
    private val zones = ConcurrentHashMap<Int, ZoneId>()

    suspend fun startText(streamId: Long, provider: Int, start: Long): String {
        val listed = runCatching { table(streamId) }.getOrNull()
            ?.firstOrNull { it.startSecs == start && !it.startText.isNullOrBlank() }?.startText
        if (listed != null) return listed.trim()
        val zone = zones[provider] ?: runCatching { timezone(provider) }.fold(
            // Kept once the provider answered (an unknown zone too: the device's then); not
            // after a failure (offline), or that provider would keep the device's for good.
            onSuccess = { tz -> (tz?.let { runCatching { ZoneId.of(it.trim()) }.getOrNull() } ?: device).also { zones[provider] = it } },
            onFailure = { device },
        )
        return Replay.startText(start, zone)
    }
}

/**
 * Resume points of replays, per programme (channel + start), kept on the device only; the
 * rest goes to [delegate].
 */
class ReplayAwareProgress(
    private val delegate: ProgressStore,
    private val get: (String) -> Long?,
    private val put: (String, Long) -> Unit,
    private val remove: (String) -> Unit,
    private val keys: () -> Set<String> = { emptySet() },
    private val now: () -> Long = { System.currentTimeMillis() / 1000 },
) : ProgressStore {
    private fun key(req: PlayRequest) = "${req.id}@${req.replayStart}"

    override suspend fun get(req: PlayRequest): Long? =
        if (req.kind == PlayKind.REPLAY) get(key(req)) else delegate.get(req)

    override suspend fun save(req: PlayRequest, positionMs: Long, durationMs: Long) {
        if (req.kind != PlayKind.REPLAY) return delegate.save(req, positionMs, durationMs)
        put(key(req), positionMs)
        // Programmes past the replay window can't be watched again: their positions go.
        val oldest = now() - 8 * 86_400L
        for (k in keys()) if ((k.substringAfter('@').toLongOrNull() ?: continue) < oldest) remove(k)
    }

    override suspend fun clear(req: PlayRequest) =
        if (req.kind == PlayKind.REPLAY) remove(key(req)) else delegate.clear(req)
}
