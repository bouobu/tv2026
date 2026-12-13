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
