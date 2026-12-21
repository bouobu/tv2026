package io.tv2026.android.ui.live

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.tv2026.android.core.db.LiveStreamEntity
import io.tv2026.android.core.epg.EpgProgrammeEntity
import io.tv2026.android.core.epg.GuideLayout
import io.tv2026.android.core.reminder.ReminderEntity
import io.tv2026.android.core.reminder.ReminderNotifier
import io.tv2026.android.core.reminder.Reminders
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.player.PlayerActivity
import kotlinx.coroutines.launch

/** The keys of the reminders set ([Reminders.key]), followed. */
@Composable
fun rememberReminderKeys(): Set<String> {
    val list by appContainer().reminders.all.collectAsStateWithLifecycle(emptyList())
    return remember(list) { list.mapTo(HashSet()) { Reminders.key(it.streamId, it.start) } }
}

/**
 * Sets or removes the reminder of a programme. The first one asks for what reminders need:
 * notifications (Android 13+), then exact alarms (Android 12+, once; without them the
 * notification comes up to 10 minutes early and says the time).
 */
@Composable
fun rememberReminderToggle(): (LiveStreamEntity, EpgProgrammeEntity) -> Unit {
    val c = appContainer()
    val context = LocalContext.current
    val notify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { askExactOnce(context) }
    return remember(c) {
        { ch, p ->
            c.appScope.launch {
                val on = c.reminders.toggle(ch.streamId, ch.name, p.title, p.start, p.stop)
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                    android.widget.Toast.makeText(context, if (on) "Rappel prévu : ${p.title}" else "Rappel annulé", android.widget.Toast.LENGTH_SHORT).show()
                    if (!on) return@withContext
                    if (Build.VERSION.SDK_INT >= 33 &&
                        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    ) notify.launch(Manifest.permission.POST_NOTIFICATIONS)
                    else askExactOnce(context)
                }
            }
            Unit
        }
    }
}

private fun askExactOnce(context: Context) {
    if (Build.VERSION.SDK_INT < 31) return
    val am = context.getSystemService(android.app.AlarmManager::class.java)
    if (am.canScheduleExactAlarms()) return
    val prefs = context.getSharedPreferences("reminders", Context.MODE_PRIVATE)
    if (prefs.getBoolean("exact_asked", false)) return
    prefs.edit().putBoolean("exact_asked", true).apply()
    // Some TV boxes have no such settings screen: the inexact window is used then.
    runCatching {
        context.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}")))
    }
}

private fun whenText(r: ReminderEntity, now: Long): String {
    val time = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(r.start * 1000))
    return "${GuideLayout.dayLabel(r.start, now)} $time"
}

/** "Mes rappels": the reminders set, soonest first, each with a button to cancel it. */
@Composable
fun RemindersDialog(onDismiss: () -> Unit) {
    val c = appContainer()
    val list by c.reminders.all.collectAsStateWithLifecycle(emptyList())
    val now = System.currentTimeMillis() / 1000
    val round = RoundedCornerShape(50)
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss, modifier = Modifier.tvFocus(round, 1.05f)) { Text("Fermer") } },
        title = { Text("Mes rappels") },
        text = {
            if (list.isEmpty()) Text("Aucun rappel. Ouvrez une émission à venir dans le guide et choisissez « Me rappeler ».")
            else LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                items(list, key = { Reminders.key(it.streamId, it.start) }) { r ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(r.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                "${whenText(r, now)} · ${r.channelName}", style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        IconButton(onClick = { c.appScope.launch { c.reminders.remove(r) } }, modifier = Modifier.tvFocus(round, 1.1f)) {
                            Icon(Icons.Default.Delete, "Annuler ce rappel")
                        }
                    }
                }
            }
        },
    )
}

/**
 * On a TV with the app open, a due reminder shows here instead of as a notification
 * (TV notifications are easy to miss). Gone after a minute.
 */
@Composable
fun ReminderBanner() {
    val c = appContainer()
    val context = LocalContext.current
    val r by c.reminderAlert.collectAsStateWithLifecycle()
    val shown = r ?: return
    val watch = remember { FocusRequester() }
    LaunchedEffect(shown) {
        runCatching { watch.requestFocus() }
        kotlinx.coroutines.delay(60_000)
        if (c.reminderAlert.value == shown) c.reminderAlert.value = null
    }
    val time = remember { java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT) }
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.TopEnd) {
        Surface(
            shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceVariant, tonalElevation = 6.dp, shadowElevation = 8.dp,
            modifier = Modifier.widthIn(max = 520.dp),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Default.Notifications, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
                    Text(
                        Reminders.text(shown, System.currentTimeMillis() / 1000) { time.format(java.util.Date(it * 1000)) },
                        style = MaterialTheme.typography.bodyLarge,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { c.reminderAlert.value = null; PlayerActivity.start(context, ReminderNotifier.request(shown)) },
                        modifier = Modifier.focusRequester(watch).tvFocus(RoundedCornerShape(50), 1.05f),
                    ) { Text("Regarder") }
                    TextButton(onClick = { c.reminderAlert.value = null }, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.05f)) { Text("Ignorer") }
                }
            }
        }
    }
}
