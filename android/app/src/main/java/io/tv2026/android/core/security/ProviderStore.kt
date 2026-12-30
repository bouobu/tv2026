package io.tv2026.android.core.security

import android.content.Context
import android.content.SharedPreferences
import io.tv2026.android.core.model.XtreamCredentials

/** What the UI may know about a provider — never the password. */
data class ProviderInfo(
    val id: Int,
    /** Chosen by the user ("Maison", "Secours"…); shown in the version picker. */
    val name: String,
    val baseUrl: String,
    val username: String,
    /** Preferred when two copies of a title are equally good. */
    val main: Boolean,
    /**
     * Subscription end, as last reported by the provider (Unix seconds); [UNLIMITED] for
     * none; null when not known yet.
     */
    val expiresAt: Long? = null,
) {
    companion object { const val UNLIMITED = 0L }
}

/**
 * The Xtream providers — Android counterpart of the desktop `secrets/credentials.ts`.
 *
 * Passwords are encrypted with an AES-256-GCM key that lives in the Android Keystore
 * (non-exportable) and stored as base64(iv || ciphertext) in private SharedPreferences;
 * address and user name in clear, like on desktop. Passwords are never written to Room or
 * logs; the UI only ever sees [ProviderInfo].
 *
 * Provider 0 is stored where the single provider of earlier versions was, so an update keeps
 * it (and its ids, see ProviderIds). Ids are never reused: a new provider can't inherit the
 * progress of a removed one.
 */
class ProviderStore internal constructor(private val open: (String) -> SharedPreferences, private val crypto: Secrets) {
    constructor(context: Context) : this({ context.getSharedPreferences(it, Context.MODE_PRIVATE) }, KeystoreCrypto(KEY_ALIAS))

    private val meta = open(META)

    init {
        // Earlier versions: one provider, in the "credentials" preferences.
        if (!meta.contains(K_IDS)) {
            // There, not readable: a Keystore that doesn't answer now would lose it for good.
            val legacy = prefs(0).getString(K_PASSWORD, null) != null
            meta.edit()
                .putString(K_IDS, if (legacy) "0" else "")
                .putInt(K_NEXT, if (legacy) 1 else 0)
                .apply { if (legacy) putString(name(0), DEFAULT_NAME) }
                .apply()
        }
    }

    /** Every provider set up here, those whose password can't be opened just now included. */
    fun registered(): Set<Int> = ids().toSet()

    private fun ids(): List<Int> = meta.getString(K_IDS, "").orEmpty().split(',').mapNotNull { it.toIntOrNull() }

    private fun prefs(id: Int) = open(if (id == 0) LEGACY else "provider_$id")

    /** Configured providers, in the order they were added. */
    fun list(): List<ProviderInfo> {
        val ids = ids().filter { credentials(it) != null }
        val main = meta.getInt(K_MAIN, -1).takeIf { it in ids } ?: ids.firstOrNull()
        return ids.map { id ->
            val p = prefs(id)
            ProviderInfo(
                id, meta.getString(name(id), null) ?: DEFAULT_NAME,
                p.getString(K_BASE_URL, "").orEmpty(), p.getString(K_USERNAME, "").orEmpty(), id == main,
                meta.getLong(expiry(id), -1).takeIf { it >= 0 },
            )
        }
    }

    fun credentials(id: Int): XtreamCredentials? {
        val p = prefs(id)
        val baseUrl = p.getString(K_BASE_URL, null) ?: return null
        val username = p.getString(K_USERNAME, null) ?: return null
        val blob = p.getString(K_PASSWORD, null) ?: return null
        val password = runCatching { crypto.decrypt(blob) }.getOrNull() ?: return null
        return XtreamCredentials(baseUrl, username, password)
    }

    /** The provider's id when it can take a new one (not saved yet). */
    fun newId(): Int = meta.getInt(K_NEXT, 0)

    /**
     * Adds ([id] = [newId]) or updates a provider ([identity]: the household's, when it comes
     * from there). On the disk when this returns: the household's record of it is, and if the
     * app were stopped in between, the provider missing at the next start would be read as
     * removed, and removed on every device. Throws when it can't be written.
     */
    fun save(id: Int, name: String, creds: XtreamCredentials, identity: String? = null) {
        written(prefs(id).edit()
            .putString(K_BASE_URL, creds.baseUrl.trim().trimEnd('/'))
            .putString(K_USERNAME, creds.username.trim())
            .putString(K_PASSWORD, crypto.encrypt(creds.password)))
        val ids = ids()
        written(meta.edit()
            .putString(name(id), name.trim().ifEmpty { DEFAULT_NAME })
            .apply {
                if (id !in ids) {
                    putString(K_IDS, (ids + id).joinToString(","))
                    putInt(K_NEXT, maxOf(meta.getInt(K_NEXT, 0), id + 1))
                }
                if (identity != null) putString(ident(id), identity)
            })
    }

    private fun written(edit: SharedPreferences.Editor) = check(edit.commit()) { "Enregistrement impossible sur cet appareil." }

    /**
     * Forgets a provider the person removes. An earlier version could add an account received
     * a second time when its password could not be opened: that hidden copy goes with it, else
     * the account would still be here for the household. Returns the ids that left.
     */
    fun remove(id: Int): List<Int> {
        val same = identity(id)
        return forget(ids().filter { it == id || (same != null && identity(it) == same && credentials(it) == null) })
    }

    /** Forgets an account the household removed: every copy of it. Returns the ids that left. */
    fun removeAll(identity: String): List<Int> = forget(ids().filter { identity(it) == identity })

    /** Taken off the list in memory while the disk refused it (storage full): still to be forgotten. */
    private val unforgotten = mutableSetOf<Int>()

    @Synchronized
    private fun forget(asked: List<Int>): List<Int> {
        // Written even with nothing left to take off: a second try after a refused write finds
        // the list in memory already without it, and the disk still with it.
        val gone = (asked + unforgotten).distinct()
        unforgotten += gone
        // The list first: stopped in between, a provider removed is not one whose password is lost.
        written(meta.edit().putString(K_IDS, (ids() - gone.toSet()).joinToString(",")).apply {
            for (id in gone) remove(name(id)).remove(expiry(id)).remove(ident(id))
        })
        for (id in gone) prefs(id).edit().clear().apply()
        unforgotten.clear()
        return gone
    }

    /** Remembers the subscription end the provider reported ([epochSecs] null: unlimited). */
    fun setExpiry(id: Int, epochSecs: Long?) {
        if (id in ids()) meta.edit().putLong(expiry(id), epochSecs ?: ProviderInfo.UNLIMITED).apply()
    }

    fun setMain(id: Int) = written(meta.edit().putInt(K_MAIN, id))

    /**
     * The provider chosen as main by the user (null: none chosen, the first one is). Still the
     * choice while its password can't be opened: "none" would be told to the household.
     */
    fun chosenMain(): Int? = meta.getInt(K_MAIN, -1).takeIf { it >= 0 && it in ids() }

    fun clearMain() = written(meta.edit().remove(K_MAIN))

    /**
     * Same on every device of the household for the same account (see [identityOf]), kept when
     * the provider is edited: synced progress and "Vu" refer to it, the local [id] differs from
     * device to device.
     */
    fun identity(id: Int): String? {
        meta.getString(ident(id), null)?.let { return it }
        val p = prefs(id)
        val base = p.getString(K_BASE_URL, null) ?: return null
        val user = p.getString(K_USERNAME, null) ?: return null
        return identityOf(base, user).also { meta.edit().putString(ident(id), it).apply() }
    }

    /**
     * Every provider set up here, whether or not its password can be opened just now ([list]
     * leaves those out). No password is read, so nothing passing can make one missing here.
     */
    fun identities(): List<String> = ids().mapNotNull { identity(it) }

    /**
     * The local provider with this [identity], if set up here. One whose password can't be
     * opened counts: received again, it is set right rather than added a second time.
     */
    fun idOf(identity: String): Int? =
        ids().filter { identity(it) == identity }.let { same -> same.firstOrNull { credentials(it) != null } ?: same.firstOrNull() }

    private fun name(id: Int) = "name_$id"
    private fun expiry(id: Int) = "expires_$id"
    private fun ident(id: Int) = "ident_$id"

    companion object {
        /**
         * An account's identity: its server and user name, so the same account set up by hand
         * on two devices is recognised as one. Not reversible (a hash).
         */
        fun identityOf(baseUrl: String, username: String): String {
            val uri = runCatching { java.net.URI(baseUrl.trim()) }.getOrNull()
            val scheme = uri?.scheme?.lowercase() ?: "http"
            val host = uri?.host?.lowercase() ?: baseUrl.trim().lowercase()
            val port = uri?.port?.takeIf { it > 0 && !(scheme == "http" && it == 80) && !(scheme == "https" && it == 443) }
            val key = "$scheme://$host${port?.let { ":$it" }.orEmpty()}|${username.trim()}"
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(key.toByteArray())
            return digest.take(12).joinToString("") { "%02x".format(it) }
        }

        private const val META = "providers"
        private const val LEGACY = "credentials"
        private const val K_IDS = "ids"
        private const val K_NEXT = "next"
        private const val K_MAIN = "main"
        private const val K_BASE_URL = "baseUrl"
        private const val K_USERNAME = "username"
        private const val K_PASSWORD = "passwordEnc"
        private const val KEY_ALIAS = "tv2026.credentials"
        private const val DEFAULT_NAME = "Fournisseur"
    }
}
