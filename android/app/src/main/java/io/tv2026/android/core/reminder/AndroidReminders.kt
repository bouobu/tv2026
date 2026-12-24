package io.tv2026.android.core.reminder

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import io.tv2026.android.Tv2026App
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.ui.player.PlayerActivity
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/** Alarms through AlarmManager, one per reminder (its key in the intent's data). */
class AndroidAlarms(private val context: Context) : AlarmPort {
    private val am = context.getSystemService(AlarmManager::class.java)

    override val canExact: Boolean
        get() = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()

    private fun pending(key: String, flags: Int): PendingIntent? = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, ReminderReceiver::class.java).setAction(ReminderReceiver.FIRE)
            .setData(Uri.parse("tv2026://reminder/$key")).putExtra(ReminderReceiver.KEY, key),
        flags or PendingIntent.FLAG_IMMUTABLE,
    )

    override fun arm(key: String, at: Long, exact: Boolean) {
        val pi = pending(key, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
        val ms = at * 1000
        // A permission withdrawn between the check and the call: fall back to the window.
        if (exact && runCatching { am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, ms, pi) }.isSuccess) return
        // Refused too (the system's limit on alarms per app): no alarm for this one, but the
        // others and the caller go on; the next reconcile tries again.
        runCatching { am.setWindow(AlarmManager.RTC_WAKEUP, ms, (Reminders.WINDOW - Reminders.LEAD) * 1000, pi) }
            .onFailure { android.util.Log.w("Reminders", "alarm refused: ${it.javaClass.simpleName}") }
    }

    override fun cancel(key: String) {
        pending(key, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
    }
}

/**
 * A reminder's alarm: a banner when the app is on screen on a TV, else a notification.
 * After a reboot, an update or a change of the exact-alarm permission: the alarms again.
 */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as Tv2026App
        val c = app.container
        val done = goAsync()
        c.appScope.launch {
            // In the background, maybe at boot with the database not ready: a failure here must
            // not take the process down.
            try {
                if (intent.action == FIRE) {
                    val key = intent.getStringExtra(KEY) ?: return@launch
                    val r = c.reminders.find(key) ?: return@launch
                    if (!c.reminders.fire(key)) return@launch
                    // TV: a banner while the app is on screen, nothing otherwise (the household's
                    // decision: TV notifications go unseen, the phone's ring).
                    if (io.tv2026.android.ui.common.isTvDevice(context)) { if (c.onScreen) c.reminderAlert.value = r }
                    else ReminderNotifier.show(context, r)
                } else {
                    c.reminders.reconcile()
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.w("Reminders", "receiver: ${e.javaClass.simpleName}")
            } finally {
                done.finish()
            }
        }
    }

    companion object {
        const val FIRE = "io.tv2026.android.REMINDER"
        const val KEY = "key"
    }
}

object ReminderNotifier {
    private const val CHANNEL = "reminders"

    /** What a reminder plays: its channel, live. */
    fun request(r: ReminderEntity) = PlayRequest(PlayKind.LIVE, r.streamId, "ts", r.channelName, r.title)

    fun show(context: Context, r: ReminderEntity) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val nm = context.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Rappels", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Une émission que vous avez demandé de vous rappeler va commencer."
            })
        }
        val id = Reminders.key(r.streamId, r.start).hashCode()
        val watch = PendingIntent.getActivity(
            context, id, PlayerActivity.intent(context, request(r)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val time = DateFormat.getTimeInstance(DateFormat.SHORT)
        val text = Reminders.text(r, System.currentTimeMillis() / 1000) { time.format(Date(it * 1000)) }
        val n = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(r.title)
            .setContentText(text)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(watch)
            .addAction(0, "Regarder", watch)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setTimeoutAfter((r.stop - System.currentTimeMillis() / 1000).coerceAtLeast(60) * 1000)
            .build()
        runCatching { NotificationManagerCompat.from(context).notify("reminder", id, n) }
    }
}

/** A set of strings kept in [prefs] under [name], written through at once (alarms start short processes). */
class PrefsStringSet(private val prefs: android.content.SharedPreferences, private val name: String) : AbstractMutableSet<String>() {
    private fun load(): HashSet<String> = HashSet(prefs.getStringSet(name, emptySet()).orEmpty())
    private fun save(s: Set<String>) { prefs.edit().putStringSet(name, HashSet(s)).commit() }
    override val size: Int get() = load().size
    override fun add(element: String): Boolean = load().let { s -> s.add(element).also { if (it) save(s) } }
    override fun iterator(): MutableIterator<String> {
        val s = load(); val it = s.iterator()
        return object : MutableIterator<String> {
            override fun hasNext() = it.hasNext()
            override fun next() = it.next()
            override fun remove() { it.remove(); save(s) }
        }
    }
}
