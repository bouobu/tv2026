package io.tv2026.android.ui.common

import io.tv2026.android.ui.common.tvFocus
import android.app.Activity
import android.content.Intent
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/**
 * Microphone button for search fields. Uses the system speech recognizer
 * (Google voice typing, or the TV remote's microphone on Android TV): the app
 * itself never records audio and needs no microphone permission.
 * Shows nothing when the device has no recognizer.
 */
@Composable
fun VoiceSearchButton(prompt: String, onResult: (String) -> Unit) {
    val context = LocalContext.current
    val available = remember {
        context.packageManager.queryIntentActivities(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH), 0).isNotEmpty()
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            ?.trim()?.takeIf { it.isNotEmpty() }?.let(onResult)
    }
    // Shown on TV too: Gboard's own microphone stopped working on the box (it starts
    // listening and cancels itself at once, Dec 2026), while this asks the system
    // recognizer directly, as the Play Store's microphone does.
    if (!available) return
    IconButton(onClick = {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        runCatching { launcher.launch(intent) }
    }, modifier = androidx.compose.ui.Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.1f)) {
        Icon(Icons.Default.Mic, "Recherche vocale")
    }
}
