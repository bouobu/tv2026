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
) {
    companion object {
        fun of(req: PlayRequest, ids: Identities): RemotePlay? {
            // A replay's start text isn't carried: the TV couldn't build its URL.
            if (req.kind == PlayKind.REPLAY) return null
            val provider = ids.identity(ProviderIds.provider(req.id)) ?: return null
            val parent = req.parentId?.let { MediaKeys.ofParent(it, ids) ?: return null }
            return RemotePlay(req.kind.name, provider, ProviderIds.remote(req.id), req.ext, req.title, req.subtitle, parent, req.image)
        }

        private val EXT = Regex("^[a-zA-Z0-9]{1,10}$")

        fun encode(p: RemotePlay) = SyncJson.encodeToString(serializer(), p)

        /** null: unreadable, or its provider isn't set up on this device. */
        fun request(body: String, ids: Identities): PlayRequest? {
            val p = runCatching { SyncJson.decodeFromString(serializer(), body) }.getOrNull() ?: return null
            val kind = runCatching { PlayKind.valueOf(p.kind) }.getOrNull()?.takeIf { it != PlayKind.REPLAY } ?: return null
            if (!ProviderIds.fits(p.remote)) return null
            // Goes into the stream URL: a plain extension only.
            if (!EXT.matches(p.ext)) return null
            val provider = ids.idOf(p.provider) ?: return null
            val parent = p.parent?.let { MediaKeys.parseParent(it, ids) ?: return null }
            val image = p.image?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
            return PlayRequest(kind, ProviderIds.global(provider, p.remote), p.ext, p.title, p.sub, parent, image)
        }
    }
}
