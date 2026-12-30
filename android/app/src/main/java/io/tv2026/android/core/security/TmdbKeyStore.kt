package io.tv2026.android.core.security

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The user's TMDB API key (v3 key or v4 read token), encrypted like the provider
 * password. Kept apart from the provider credentials: signing out of the
 * provider does not forget it. Never logged; the UI only sees [hasKey].
 */
class TmdbKeyStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val crypto = KeystoreCrypto(KEY_ALIAS)
    private val _hasKey = MutableStateFlow(get() != null)
    val hasKey: StateFlow<Boolean> = _hasKey.asStateFlow()
    private val _changes = MutableStateFlow(0)
    /** Bumped on each change of the key (household sync). */
    val changes: StateFlow<Int> = _changes.asStateFlow()

    fun get(): String? = prefs.getString(K_KEY, null)?.let { runCatching { crypto.decrypt(it) }.getOrNull() }

    /** One is stored, even if it can't be opened just now ([get] then gives null). */
    val stored: Boolean get() = prefs.contains(K_KEY)

    /** On the disk when this returns, like a provider (see [ProviderStore.save]). */
    fun set(key: String) {
        check(prefs.edit().putString(K_KEY, crypto.encrypt(key.trim())).commit()) { "Enregistrement impossible sur cet appareil." }
        _hasKey.value = true
        _changes.value++
    }

    fun clear() {
        check(prefs.edit().clear().commit()) { "Enregistrement impossible sur cet appareil." }
        _hasKey.value = false
        _changes.value++
    }

    private companion object {
        const val PREFS = "tmdb"
        const val K_KEY = "keyEnc"
        const val KEY_ALIAS = "tv2026.tmdb"
    }
}
