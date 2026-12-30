package io.tv2026.android.core.settings

import android.content.Context
import io.tv2026.android.core.player.PlayerKind
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Non-secret preferences (the desktop `settings` table). */
class AppSettings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    private val _wifiOnly = MutableStateFlow(prefs.getBoolean(K_WIFI_ONLY, true))
    /** Downloads wait for an unmetered network (films are several GB). */
    val wifiOnly: StateFlow<Boolean> = _wifiOnly.asStateFlow()

    fun setWifiOnly(value: Boolean) {
        prefs.edit().putBoolean(K_WIFI_ONLY, value).apply()
        _wifiOnly.value = value
    }

    private val _player = MutableStateFlow(
        prefs.getString(K_PLAYER, null)?.let { runCatching { PlayerKind.valueOf(it) }.getOrNull() } ?: defaultPlayer(context),
    )
    /**
     * TV boxes: ExoPlayer by default (hardware decoders; VLC stuttered on the Homatics box).
     * Phones: VLC, which plays every codec.
     */
    private fun defaultPlayer(context: Context): PlayerKind =
        if (io.tv2026.android.ui.common.isTvDevice(context)) PlayerKind.EXO else PlayerKind.VLC

    /** Video engine: VLC (every codec) or ExoPlayer (device decoders, HDR). */
    val player: StateFlow<PlayerKind> = _player.asStateFlow()

    fun setPlayer(value: PlayerKind) {
        prefs.edit().putString(K_PLAYER, value.name).apply()
        _player.value = value
    }

    private val _uiMode = MutableStateFlow(
        prefs.getString(K_UI_MODE, null)?.let { runCatching { UiMode.valueOf(it) }.getOrNull() } ?: UiMode.AUTO,
    )
    /** Phone or TV layout; AUTO follows the device. */
    val uiMode: StateFlow<UiMode> = _uiMode.asStateFlow()

    fun setUiMode(value: UiMode) {
        prefs.edit().putString(K_UI_MODE, value.name).apply()
        _uiMode.value = value
    }

    /**
     * Sound / picture sync (ms the sound is late), kept apart for Bluetooth (sound bar,
     * headphones: late) and the device's own output (TV, HDMI: in sync).
     */
    fun avOffsetMs(bluetooth: Boolean): Long = prefs.getLong(if (bluetooth) K_AV_BT else K_AV_OTHER, 0)

    fun setAvOffsetMs(bluetooth: Boolean, value: Long) {
        prefs.edit().putLong(if (bluetooth) K_AV_BT else K_AV_OTHER, value).apply()
    }

    private val _homeTonight = MutableStateFlow(prefs.getBoolean(K_HOME_TONIGHT, true))

    /** Accueil shows "Ce soir à la TV" (per device: the TV may want it, the phone not). */
    val homeTonight: StateFlow<Boolean> = _homeTonight.asStateFlow()

    fun setHomeTonight(value: Boolean) {
        prefs.edit().putBoolean(K_HOME_TONIGHT, value).apply()
        _homeTonight.value = value
    }

    private val _frenchOnly = MutableStateFlow(prefs.getBoolean(K_FRENCH_ONLY, false))

    /** Films and Séries: only titles with a French copy (switch in the filter). */
    val frenchOnly: StateFlow<Boolean> = _frenchOnly.asStateFlow()

    /** False when it could not be written (the household's value then waits, see SyncManager). */
    fun setFrenchOnly(value: Boolean): Boolean {
        val kept = prefs.edit().putBoolean(K_FRENCH_ONLY, value).commit()
        _frenchOnly.value = value
        return kept
    }

    private val _autoUpdateHours = MutableStateFlow(prefs.getInt(K_AUTO_UPDATE, 12))
    /** Catalogue updated on its own when older than this (0: by hand only). */
    val autoUpdateHours: StateFlow<Int> = _autoUpdateHours.asStateFlow()

    fun setAutoUpdateHours(value: Int) {
        prefs.edit().putInt(K_AUTO_UPDATE, value).apply()
        _autoUpdateHours.value = value
    }

    private companion object {
        const val K_AUTO_UPDATE = "catalog.autoUpdateHours"
        const val K_FRENCH_ONLY = "catalog.frenchOnly"
        const val K_HOME_TONIGHT = "home.tonight"
        const val K_AV_BT = "player.avOffset.bluetooth"
        const val K_AV_OTHER = "player.avOffset.other"
        const val K_WIFI_ONLY = "downloads.wifiOnly"
        const val K_PLAYER = "player.engine"
        const val K_UI_MODE = "ui.mode"
    }
}

enum class UiMode(val label: String) {
    AUTO("Automatique"),
    PHONE("Téléphone"),
    TV("TV (télécommande)"),
}
