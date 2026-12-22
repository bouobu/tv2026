package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import kotlinx.serialization.Serializable

/**
 * "Sur la TV": what to play, as the other device can find it (provider identity + the
 * provider's id, see MediaKeys), with what the player shows.
 */
@Serializable
data class RemotePlay(
    val kind: String,
    val provider: String,
    val remote: Long,
    val ext: String,
    val title: String,
    val sub: String? = null,
    val parent: String? = null,
    val image: String? = null,
    /** REPLAY: the programme's start, its start as the provider writes it, its length. */
    val start: Long? = null,
    val startText: String? = null,
    val minutes: Int? = null,
) {
    companion object {
        fun of(req: PlayRequest, ids: Identities): RemotePlay? {
            // A replay goes with its times (the same provider on the TV: the same catch-up URL).
            if (req.kind == PlayKind.REPLAY && (req.replayStart == null || req.startText == null || req.durationMin == null)) return null
            val provider = ids.identity(ProviderIds.provider(req.id)) ?: return null
            val parent = req.parentId?.let { MediaKeys.ofParent(it, ids) ?: return null }
            return RemotePlay(req.kind.name, provider, ProviderIds.remote(req.id), req.ext, req.title, req.subtitle, parent, req.image,
                req.replayStart, req.startText, req.durationMin)
        }

        private val EXT = Regex("^[a-zA-Z0-9]{1,10}$")
        /** A replay's start text goes into the catch-up URL: a date and time only. */
        private val START_TEXT = Regex("^[0-9][0-9 :-]{9,24}$")

        fun encode(p: RemotePlay) = SyncJson.encodeToString(serializer(), p)

        /** null: unreadable, or its provider isn't set up on this device. */
        fun request(body: String, ids: Identities): PlayRequest? {
            val p = runCatching { SyncJson.decodeFromString(serializer(), body) }.getOrNull() ?: return null
            val kind = runCatching { PlayKind.valueOf(p.kind) }.getOrNull() ?: return null
            if (kind == PlayKind.REPLAY && (p.start == null || p.startText?.matches(START_TEXT) != true || p.minutes !in 1..24 * 60)) return null
            if (!ProviderIds.fits(p.remote)) return null
            // Goes into the stream URL: a plain extension only.
            if (!EXT.matches(p.ext)) return null
            val provider = ids.idOf(p.provider) ?: return null
            val parent = p.parent?.let { MediaKeys.parseParent(it, ids) ?: return null }
            val image = p.image?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
            val replay = kind == PlayKind.REPLAY
            return PlayRequest(kind, ProviderIds.global(provider, p.remote), p.ext, p.title, p.sub, parent, image,
                p.start.takeIf { replay }, p.startText.takeIf { replay }, p.minutes.takeIf { replay })
        }
    }
}
