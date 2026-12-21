package io.tv2026.android.core.data

import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressDao
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.WatchedEntity
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.player.ProgressStore

class RoomProgressStore(
    private val dao: ProgressDao,
    /** The episode after this one, or null (last one, or the provider can't be reached). */
    private val nextEpisode: suspend (PlayRequest) -> PlayRequest? = { null },
    /** Playback of [PlayRequest] began (its position saved): "Ma liste" lets it go. */
    private val onStarted: suspend (PlayRequest) -> Unit = {},
) : ProgressStore {
    override suspend fun get(req: PlayRequest): Long? =
        req.mediaKind()?.let { dao.get(it, req.id)?.takeIf { p -> p.resumable }?.positionMs }

    override suspend fun save(req: PlayRequest, positionMs: Long, durationMs: Long) {
        val kind = req.mediaKind() ?: return
        dao.upsert(
            ProgressEntity(
                kind, req.id, positionMs, durationMs, req.title, System.currentTimeMillis(),
                ext = req.ext, subtitle = req.subtitle, parentId = req.parentId, image = req.image,
            ),
        )
        runCatching { onStarted(req) }
    }

    override suspend fun clear(req: PlayRequest) {
        val kind = req.mediaKind() ?: return
        runCatching { onStarted(req) }
        val last = dao.get(kind, req.id)
        val now = System.currentTimeMillis()
        dao.upsertWatched(WatchedEntity(kind, req.id, req.parentId, now))
        // Watched to the end: earlier half-watched episodes of the series must not
        // come back as the place to resume.
        if (kind == MediaKind.EPISODE && req.parentId != null) {
            dao.deleteOlderEpisodes(req.parentId, last?.updatedAt ?: now)
        }
        // Stays in "en cours" (removed by hand only), marked finished.
        val duration = last?.durationMs ?: 0
        dao.upsert(
            ProgressEntity(
                kind, req.id, duration, duration, req.title, now,
                ext = req.ext, subtitle = req.subtitle, parentId = req.parentId, image = req.image, finished = true,
            ),
        )
        // A series card moves on to the next episode, ready to play from the start. Done last:
        // if the screen closes first, the card simply shows the finished episode.
        if (kind != MediaKind.EPISODE || req.parentId == null) return
        val next = runCatching { nextEpisode(req) }.getOrNull() ?: return
        val started = dao.get(MediaKind.EPISODE, next.id)?.takeIf { it.resumable }
        if (started != null) {
            // Already begun: that row stands for the series.
            dao.delete(kind, req.id)
            dao.upsert(started.copy(updatedAt = now))
            return
        }
        dao.delete(kind, req.id)
        dao.upsert(
            ProgressEntity(
                MediaKind.EPISODE, next.id, 0, 0, next.title, now,
                ext = next.ext, subtitle = next.subtitle, parentId = next.parentId, image = next.image ?: req.image,
            ),
        )
    }
}

private fun PlayRequest.mediaKind(): MediaKind? = when (kind) {
    PlayKind.MOVIE -> MediaKind.MOVIE
    PlayKind.EPISODE -> MediaKind.EPISODE
    PlayKind.LIVE, PlayKind.REPLAY -> null
}
