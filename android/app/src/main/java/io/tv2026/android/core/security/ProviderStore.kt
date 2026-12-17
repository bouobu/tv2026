package io.tv2026.android.core.security

import android.content.Context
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
class ProviderStore(private val context: Context) {
    private val meta = context.getSharedPreferences(META, Context.MODE_PRIVATE)
    private val crypto = KeystoreCrypto(KEY_ALIAS)

    init {
        // Earlier versions: one provider, in the "credentials" preferences.
        if (!meta.contains(K_IDS)) {
            val legacy = credentials(0) != null
            meta.edit()
                .putString(K_IDS, if (legacy) "0" else "")
                .putInt(K_NEXT, if (legacy) 1 else 0)
                .apply { if (legacy) putString(name(0), DEFAULT_NAME) }
                .apply()
        }
    }

    private fun ids(): List<Int> = meta.getString(K_IDS, "").orEmpty().split(',').mapNotNull { it.toIntOrNull() }

    private fun prefs(id: Int) = context.getSharedPreferences(if (id == 0) LEGACY else "provider_$id", Context.MODE_PRIVATE)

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

    /** Adds ([id] = [newId]) or updates a provider. */
    fun save(id: Int, name: String, creds: XtreamCredentials) {
        prefs(id).edit()
            .putString(K_BASE_URL, creds.baseUrl.trim().trimEnd('/'))
            .putString(K_USERNAME, creds.username.trim())
            .putString(K_PASSWORD, crypto.encrypt(creds.password))
            .apply()
        val ids = ids()
        meta.edit()
            .putString(name(id), name.trim().ifEmpty { DEFAULT_NAME })
            .apply {
                if (id !in ids) {
                    putString(K_IDS, (ids + id).joinToString(","))
                    putInt(K_NEXT, maxOf(meta.getInt(K_NEXT, 0), id + 1))
                }
            }
            .apply()
    }

    fun remove(id: Int) {
        prefs(id).edit().clear().apply()
        meta.edit().putString(K_IDS, (ids() - id).joinToString(",")).remove(name(id)).remove(expiry(id)).remove(ident(id)).apply()
    }

    /** Remembers the subscription end the provider reported ([epochSecs] null: unlimited). */
    fun setExpiry(id: Int, epochSecs: Long?) {
        if (id in ids()) meta.edit().putLong(expiry(id), epochSecs ?: ProviderInfo.UNLIMITED).apply()
    }

    fun setMain(id: Int) { meta.edit().putInt(K_MAIN, id).apply() }

    /** The provider chosen as main by the user (null: none chosen, the first one is). */
    fun chosenMain(): Int? = meta.getInt(K_MAIN, -1).takeIf { it >= 0 && it in ids() && credentials(it) != null }

    fun clearMain() { meta.edit().remove(K_MAIN).apply() }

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

    fun setIdentity(id: Int, identity: String) { meta.edit().putString(ident(id), identity).apply() }

    /** The local provider with this [identity], if set up here. */
    fun idOf(identity: String): Int? = ids().firstOrNull { credentials(it) != null && identity(it) == identity }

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
