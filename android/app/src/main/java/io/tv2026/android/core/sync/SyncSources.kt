package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.db.MediaKind
import io.tv2026.android.core.db.ProgressDao
import io.tv2026.android.core.db.ProgressEntity
import io.tv2026.android.core.db.WatchedEntity
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Local provider number ⇄ identity shared by the household (ProviderStore.identity). */
interface Identities {
    fun identity(provider: Int): String?
    fun idOf(identity: String): Int?
}

/** Stable text for a value: same fields, same order, defaults left out. */
internal val SyncJson = Json { encodeDefaults = false; ignoreUnknownKeys = true; explicitNulls = false }

/**
 * A title on one provider, the same on every device: "M|<provider identity>|<provider's id>"
 * (E for an episode). The local id is rebuilt from it where that provider is set up.
 */
internal object MediaKeys {
    fun of(kind: MediaKind, id: Long, ids: Identities): String? =
        ids.identity(ProviderIds.provider(id))?.let { "${if (kind == MediaKind.MOVIE) "M" else "E"}|$it|${ProviderIds.remote(id)}" }

    /** null: malformed, or its provider isn't set up here. */
    fun parse(key: String, ids: Identities): Pair<MediaKind, Long>? {
        val parts = key.split('|')
        if (parts.size != 3) return null
        val kind = when (parts[0]) { "M" -> MediaKind.MOVIE; "E" -> MediaKind.EPISODE; else -> return null }
        val remote = parts[2].toLongOrNull()?.takeIf { ProviderIds.fits(it) } ?: return null
        val provider = ids.idOf(parts[1]) ?: return null
        return kind to ProviderIds.global(provider, remote)
    }

    /** A series id: "<provider identity>|<provider's id>". */
    fun ofParent(id: Long, ids: Identities): String? = ids.identity(ProviderIds.provider(id))?.let { "$it|${ProviderIds.remote(id)}" }

    fun parseParent(text: String, ids: Identities): Long? {
        val parts = text.split('|')
        if (parts.size != 2) return null
        val remote = parts[1].toLongOrNull()?.takeIf { ProviderIds.fits(it) } ?: return null
        return ids.idOf(parts[0])?.let { ProviderIds.global(it, remote) }
    }
}

/** Resume points and "en cours" cards; a card removed on one device goes on all. */
class ProgressSource(private val sync: SyncDao, private val progress: ProgressDao, private val ids: Identities) : SyncSource {
    override val type = SyncTypes.PROGRESS

    @Serializable
    internal data class Value(
        val pos: Long, val dur: Long, val title: String, val at: Long, val ext: String = "",
        val sub: String? = null, val parent: String? = null, val image: String? = null, val fin: Boolean = false,
    )

    override suspend fun snapshot(): Map<String, SyncSource.Local> = buildMap {
        for (r in sync.allProgress()) {
            val key = MediaKeys.of(r.kind, r.mediaId, ids) ?: continue
            val parent = r.parentId?.let { MediaKeys.ofParent(it, ids) }
            if (r.parentId != null && parent == null) continue
            val v = Value(r.positionMs, r.durationMs, r.title, r.updatedAt, r.ext, r.subtitle, parent, r.image, r.finished)
            put(key, SyncSource.Local(SyncJson.encodeToString(Value.serializer(), v), r.updatedAt))
        }
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        val (kind, id) = MediaKeys.parse(key, ids) ?: return false
        if (value == null) { progress.delete(kind, id); return true }
        val v = SyncJson.decodeFromString(Value.serializer(), value)
        val parent = v.parent?.let { MediaKeys.parseParent(it, ids) ?: return false }
        progress.upsert(ProgressEntity(kind, id, v.pos, v.dur, v.title, v.at, v.ext, v.sub, parent, v.image, v.fin))
        return true
    }
}

/** "Vu" marks. */
class WatchedSource(private val sync: SyncDao, private val progress: ProgressDao, private val ids: Identities) : SyncSource {
    override val type = SyncTypes.WATCHED

    @Serializable
    internal data class Value(val at: Long, val parent: String? = null)

    override suspend fun snapshot(): Map<String, SyncSource.Local> = buildMap {
        for (w in sync.allWatched()) {
            val key = MediaKeys.of(w.kind, w.mediaId, ids) ?: continue
            val parent = w.parentId?.let { MediaKeys.ofParent(it, ids) }
            if (w.parentId != null && parent == null) continue
            put(key, SyncSource.Local(SyncJson.encodeToString(Value.serializer(), Value(w.watchedAt, parent)), w.watchedAt))
        }
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        val (kind, id) = MediaKeys.parse(key, ids) ?: return false
        if (value == null) { sync.deleteWatched(kind, id); return true }
        val v = SyncJson.decodeFromString(Value.serializer(), value)
        val parent = v.parent?.let { MediaKeys.parseParent(it, ids) ?: return false }
        progress.upsertWatched(WatchedEntity(kind, id, parent, v.at))
        return true
    }
}

/**
 * The providers, password included (the link between devices is encrypted; each device
 * stores it in its own Keystore). Removing one on a device removes it on all.
 */
class ProviderSource(
    private val list: () -> List<Account>,
    private val save: suspend (identity: String, Account) -> Unit,
    private val remove: suspend (identity: String) -> Unit,
    /** What the household has for this provider (its record's text), null when nothing. */
    private val held: suspend (identity: String) -> String? = { null },
    /**
     * Every provider set up here, those [list] can't give included: a password that can't be
     * opened (the Keystore not answering, its key lost) is not a provider removed.
     */
    private val present: () -> Collection<String> = { emptyList() },
) : SyncSource {
    override val type = SyncTypes.PROVIDER

    @Serializable
    data class Account(val name: String, val baseUrl: String, val username: String, val password: String, val identity: String = "")

    /**
     * Only what every device keeps: an address the check below accepts (an account typed
     * before the form wrote the scheme in lower case is sent with it so). An account whose
     * address another device would refuse stays on this one: sent, it would be dropped there
     * — or, by a version that answered "applied" without keeping it, removed everywhere.
     *
     * One the household already has, changed here to such an address, is still here: it is
     * shown as the household has it, so the change stays on this device and nothing is sent.
     * Left out, it would be read as removed, and every device would drop it with its resume
     * points, "Ma liste", favourite channels and reminders.
     */
    override suspend fun snapshot(): Map<String, SyncSource.Local> {
        val out = LinkedHashMap<String, SyncSource.Local>()
        for (a in list().map { it.copy(baseUrl = lowerScheme(it.baseUrl)) }) {
            val text = if (validUrl(a.baseUrl)) SyncJson.encodeToString(Account.serializer(), a.copy(identity = ""))
            else held(a.identity) ?: continue
            out[a.identity] = SyncSource.Local(text)
        }
        for (identity in present()) if (identity !in out) held(identity)?.let { out[identity] = SyncSource.Local(it) }
        return out
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        if (value == null) { remove(key); return true }
        val a = SyncJson.decodeFromString(Account.serializer(), value)
        // A provider address is http(s) and nothing else (it becomes every request's base).
        // Refused as unreadable, so it is not kept: answering "applied" without saving it
        // would make the next scan read it as removed here, and remove it on every device.
        require(validUrl(a.baseUrl)) { "provider address refused" }
        save(key, a)
        return true
    }

    companion object {
        /** `Http://…` as `http://…`: the scheme's case means nothing, and the check wants it lower. */
        fun lowerScheme(url: String): String = when {
            url.startsWith("http://", ignoreCase = true) -> "http://" + url.substring(7)
            url.startsWith("https://", ignoreCase = true) -> "https://" + url.substring(8)
            else -> url
        }

        fun validUrl(url: String): Boolean =
            (url.startsWith("http://") || url.startsWith("https://")) &&
                runCatching { java.net.URI(url).host }.getOrNull()?.isNotEmpty() == true
    }
}

/**
 * Household settings, absent when left at their default (a new device doesn't undo them):
 * "frenchOnly", "tmdbKey", "main" (identity of the main provider).
 */
class SettingSource(
    private val read: () -> Map<String, String>,
    private val write: suspend (key: String, value: String?) -> Boolean,
    /** Set here though [read] may not give them (a key that can't be opened): not removed. */
    private val present: () -> Collection<String> = { emptyList() },
    /** What the household has for this setting. */
    private val held: suspend (key: String) -> String? = { null },
) : SyncSource {
    override val type = SyncTypes.SETTING
    override suspend fun snapshot(): Map<String, SyncSource.Local> {
        val out = read().toMutableMap()
        for (key in present()) if (key !in out) held(key)?.let { out[key] = it }
        return out.mapValues { SyncSource.Local(it.value) }
    }
    override suspend fun apply(key: String, value: String?) = write(key, value)
}

/** "Ma liste": "V|<provider identity>|<provider's id>" for a film, "S|…" for a series. */
class MyListSource(
    private val all: suspend () -> List<io.tv2026.android.core.data.MyListEntity>,
    private val put: suspend (io.tv2026.android.core.db.CatalogKind, Long, String, String?, Long) -> Unit,
    private val delete: suspend (io.tv2026.android.core.db.CatalogKind, Long) -> Unit,
    private val ids: Identities,
) : SyncSource {
    override val type = SyncTypes.MY_LIST

    @Serializable
    internal data class Value(val title: String, val image: String? = null, val at: Long)

    override suspend fun snapshot(): Map<String, SyncSource.Local> = buildMap {
        for (e in all()) {
            val letter = when (e.kind) { io.tv2026.android.core.db.CatalogKind.VOD -> "V"; io.tv2026.android.core.db.CatalogKind.SERIES -> "S"; else -> continue }
            val identity = ids.identity(ProviderIds.provider(e.id)) ?: continue
            put("$letter|$identity|${ProviderIds.remote(e.id)}", SyncSource.Local(SyncJson.encodeToString(Value.serializer(), Value(e.title, e.image, e.addedAt)), e.addedAt))
        }
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        val parts = key.split('|')
        if (parts.size != 3) return false
        val kind = when (parts[0]) { "V" -> io.tv2026.android.core.db.CatalogKind.VOD; "S" -> io.tv2026.android.core.db.CatalogKind.SERIES; else -> return false }
        val remote = parts[2].toLongOrNull()?.takeIf { ProviderIds.fits(it) } ?: return false
        val id = ids.idOf(parts[1])?.let { ProviderIds.global(it, remote) } ?: return false
        if (value == null) { delete(kind, id); return true }
        val v = SyncJson.decodeFromString(Value.serializer(), value)
        put(kind, id, v.title, v.image, v.at)
        return true
    }
}

class LiveFavSource(
    private val all: suspend () -> List<io.tv2026.android.core.data.LiveFavoriteEntity>,
    private val put: suspend (Long, Int, Long) -> Unit,
    private val delete: suspend (Long) -> Unit,
    private val ids: Identities,
) : SyncSource {
    override val type = SyncTypes.LIVE_FAVORITE

    @Serializable
    internal data class Value(val pos: Int, val at: Long)

    override suspend fun snapshot(): Map<String, SyncSource.Local> = buildMap {
        for (f in all()) {
            val identity = ids.identity(ProviderIds.provider(f.streamId)) ?: continue
            put("$identity|${ProviderIds.remote(f.streamId)}", SyncSource.Local(SyncJson.encodeToString(Value.serializer(), Value(f.position, f.addedAt))))
        }
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        val parts = key.split('|')
        if (parts.size != 2) return false
        val remote = parts[1].toLongOrNull()?.takeIf { ProviderIds.fits(it) } ?: return false
        val id = ids.idOf(parts[0])?.let { ProviderIds.global(it, remote) } ?: return false
        if (value == null) { delete(id); return true }
        val v = SyncJson.decodeFromString(Value.serializer(), value)
        put(id, v.pos, v.at)
        return true
    }
}

/** What each film / series was last watched with (version, subtitles, audio), as "Ma liste". */
class TitleChoiceSource(
    private val all: suspend () -> List<io.tv2026.android.core.data.TitleChoiceEntity>,
    private val put: suspend (io.tv2026.android.core.data.TitleChoiceEntity) -> Unit,
    private val delete: suspend (io.tv2026.android.core.db.CatalogKind, Long) -> Unit,
    private val ids: Identities,
) : SyncSource {
    override val type = SyncTypes.TITLE_CHOICE

    @Serializable
    internal data class Value(val sub: String? = null, val audio: String? = null, val at: Long, val subAt: Long = 0, val audioAt: Long = 0)

    override suspend fun snapshot(): Map<String, SyncSource.Local> = buildMap {
        for (e in all()) {
            val letter = when (e.kind) { io.tv2026.android.core.db.CatalogKind.VOD -> "V"; io.tv2026.android.core.db.CatalogKind.SERIES -> "S"; else -> continue }
            val identity = ids.identity(ProviderIds.provider(e.copyId)) ?: continue
            put("$letter|$identity|${ProviderIds.remote(e.copyId)}", SyncSource.Local(SyncJson.encodeToString(Value.serializer(), Value(e.subtitle, e.audio, e.updatedAt, e.subtitleAt, e.audioAt)), maxOf(e.updatedAt, e.subtitleAt, e.audioAt)))
        }
    }

    override suspend fun apply(key: String, value: String?): Boolean {
        val parts = key.split('|')
        if (parts.size != 3) return false
        val kind = when (parts[0]) { "V" -> io.tv2026.android.core.db.CatalogKind.VOD; "S" -> io.tv2026.android.core.db.CatalogKind.SERIES; else -> return false }
        val remote = parts[2].toLongOrNull()?.takeIf { ProviderIds.fits(it) } ?: return false
        val id = ids.idOf(parts[1])?.let { ProviderIds.global(it, remote) } ?: return false
        if (value == null) { delete(kind, id); return true }
        val v = SyncJson.decodeFromString(Value.serializer(), value)
        put(io.tv2026.android.core.data.TitleChoiceEntity(kind, id, v.sub, v.audio, v.at, v.subAt, v.audioAt))
        return true
    }
}
