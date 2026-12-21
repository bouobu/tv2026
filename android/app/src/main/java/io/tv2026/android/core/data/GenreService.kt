package io.tv2026.android.core.data

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import io.tv2026.android.Tv2026App
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.sample
import kotlinx.coroutines.launch
import java.util.Locale

/**
 * Keeps the app running while [GenreIndexer] looks up genres, so it goes on when the app
 * leaves the screen (Samsung freezes background apps at once). Shows the progress in a
 * quiet notification and stops with the lookup, or when the app is closed (stopWithTask).
 */
class GenreService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var watch: Job? = null
    private var wakeLock: PowerManager.WakeLock? = null
    /** Ended (until started again): a late progress sample must not post the notification again. */
    @Volatile private var stopped = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureChannel(this)
        val started = runCatching {
            ServiceCompat.startForeground(
                this, NOTIF_ID, build(null, null),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0,
            )
        }.isSuccess
        if (!started) { stopSelf(); return START_NOT_STICKY }
        stopped = false
        acquireWakeLock()
        if (watch == null) watch = scope.launch { observe() }
        return START_NOT_STICKY
    }

    @OptIn(kotlinx.coroutines.FlowPreview::class)
    private suspend fun observe() {
        val g = (application as Tv2026App).container.genres
        val state = combine(g.active, g.progress) { a, p -> a to p }
        // The progress changes many times a second: debounce never let a value through (the
        // notification stayed without a count). At most one update a second; the end at once.
        merge(state.filter { !it.first }, state.filter { it.first }.sample(1000)).collect { (active, p) ->
            if (!active) {
                stopped = true
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return@collect
            }
            // A sample taken just before the end must not post the notification again.
            if (stopped) return@collect
            val parts = listOfNotNull(
                p[CatalogKind.VOD]?.let { "Films ${count(it.done)} / ${count(it.total)}" },
                p[CatalogKind.SERIES]?.let { "Séries ${count(it.done)} / ${count(it.total)}" },
            )
            val done = p.values.sumOf { it.done }
            val total = p.values.sumOf { it.total }
            notify(build(parts.joinToString(" · ").ifEmpty { null }, if (total > 0) done.toFloat() / total else null))
        }
    }

    private fun count(n: Int) = "%,d".format(Locale.FRENCH, n)

    private fun build(text: String?, progress: Float?): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Recherche des genres (TMDB)")
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(open)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setProgress(1000, ((progress ?: 0f) * 1000).toInt(), progress == null)
            .build()
    }

    @SuppressLint("MissingPermission")
    private fun notify(n: Notification) {
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, n)
    }

    /** The lookup must not stop when the screen turns off. Released when the service ends. */
    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        if (wakeLock == null) {
            wakeLock = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tv2026:genres").apply { setReferenceCounted(false); acquire() }
        }
    }

    /** Android 15: dataSync services get ~6 h a day. The lookup goes on when the app is next on screen. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        scope.cancel()
        runCatching { wakeLock?.release() }
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "genres"
        private const val NOTIF_ID = 4202

        /** Fails quietly when Android refuses (app in the background): the lookup then runs only while on screen. */
        fun start(context: Context) {
            runCatching { ContextCompat.startForegroundService(context, Intent(context, GenreService::class.java)) }
        }

        private fun ensureChannel(context: Context) {
            val nm = context.getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(NotificationChannel(CHANNEL, "Recherche des genres", NotificationManager.IMPORTANCE_LOW))
            }
        }
    }
}
