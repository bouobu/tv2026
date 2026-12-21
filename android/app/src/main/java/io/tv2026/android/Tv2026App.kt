package io.tv2026.android

import android.app.Application
import io.tv2026.android.core.download.DownloadService
import io.tv2026.android.core.download.DownloadStatus
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

class Tv2026App : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
        container.downloads.start()
        // Sur la TV: another device of the household asks this one to play something.
        container.sync.onCommand = { from, body ->
            val req = container.sync.requestFrom(body)
            if (req == null) {
                "Ce titre n'est pas disponible sur cet appareil (fournisseur absent)."
            } else {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                    io.tv2026.android.ui.player.PlayerActivity.start(this@Tv2026App, req)
                    android.widget.Toast.makeText(this@Tv2026App, "Envoyé par ${from.name}", android.widget.Toast.LENGTH_SHORT).show()
                }
                null
            }
        }
        // Sync with the household's devices while one of the app's screens is visible.
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            /** Read from the app scope's thread too (the delayed "app left" check). */
            @Volatile private var started = 0
            private var leave: kotlinx.coroutines.Job? = null
            override fun onActivityStarted(a: android.app.Activity) {
                if (a is io.tv2026.android.ui.player.PlayerActivity) container.sync.playing = true
                started++
                container.onScreen = true
                leave?.cancel()
                container.sync.foreground(true)
            }
            override fun onActivityStopped(a: android.app.Activity) {
                if (a is io.tv2026.android.ui.player.PlayerActivity) container.sync.playing = false
                started--
                if (started == 0) container.onScreen = false
                // Not on a screen change (main screen → player): only when the app is left.
                if (started == 0) leave = container.appScope.launch {
                    kotlinx.coroutines.delay(3_000)
                    if (started == 0) container.sync.foreground(false)
                }
            }
            override fun onActivityCreated(a: android.app.Activity, b: android.os.Bundle?) {}
            override fun onActivityResumed(a: android.app.Activity) {}
            override fun onActivityPaused(a: android.app.Activity) {}
            override fun onActivitySaveInstanceState(a: android.app.Activity, b: android.os.Bundle) {}
            override fun onActivityDestroyed(a: android.app.Activity) {}
        })
        container.appScope.launch {
            runCatching { container.catalog.regroupIfNeeded() }
                .onFailure { android.util.Log.w("TV2026", "Version grouping failed: ${it::class.simpleName}") }
        }
        // TMDB genres: at start-up (resumes an unfinished lookup) and as soon as a key is added.
        container.appScope.launch {
            container.tmdbKey.hasKey.collect { if (it) container.genres.start() }
        }
        // While it runs: a foreground service, so Android doesn't freeze it when the app leaves the screen.
        container.appScope.launch {
            container.genres.active.collect { if (it) io.tv2026.android.core.data.GenreService.start(this@Tv2026App) }
        }
        // Keep the foreground service up whenever the queue has work.
        container.appScope.launch {
            container.database.downloadDao().observeAll()
                .map { rows -> rows.any { it.status == DownloadStatus.QUEUED || it.status == DownloadStatus.DOWNLOADING || it.status == DownloadStatus.RETRYING } }
                .distinctUntilChanged()
                .collect { pending -> if (pending) DownloadService.start(this@Tv2026App) }
        }
    }
}
