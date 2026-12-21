package io.tv2026.android.ui.common

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat

/**
 * Microphone button for search fields.
 *
 * Phone: the system speech screen (Google voice typing), which hands the text back;
 * no microphone permission.
 *
 * TV: the app listens itself through the system recognizer, as the Play Store does
 * (microphone permission asked on first use). On the box neither the keyboard's
 * microphone (Gboard starts listening and cancels itself at once) nor the system speech
 * screen (it keeps the user in Google search instead of returning the text) works.
 *
 * Shows nothing when the device has no recognizer.
 */
@Composable
fun VoiceSearchButton(prompt: String, onResult: (String) -> Unit) {
    if (LocalTvMode.current) TvVoiceSearchButton(prompt, onResult) else PhoneVoiceSearchButton(prompt, onResult)
}

@Composable
private fun PhoneVoiceSearchButton(prompt: String, onResult: (String) -> Unit) {
    val context = LocalContext.current
    val available = remember {
        context.packageManager.queryIntentActivities(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH), 0).isNotEmpty()
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            ?.trim()?.takeIf { it.isNotEmpty() }?.let(onResult)
    }
    if (!available) return
    MicButton {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        runCatching { launcher.launch(intent) }
    }
}

@Composable
private fun TvVoiceSearchButton(prompt: String, onResult: (String) -> Unit) {
    val context = LocalContext.current
    val available = remember { SpeechRecognizer.isRecognitionAvailable(context) }
    var listening by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) listening = true
        else Toast.makeText(context, "Autorisez le micro pour la recherche vocale", Toast.LENGTH_LONG).show()
    }
    if (!available) return
    MicButton {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) listening = true
        else permission.launch(Manifest.permission.RECORD_AUDIO)
    }
    if (listening) ListeningDialog(prompt, onDone = { text ->
        listening = false
        text?.let(onResult)
    })
}

/** Listens once; [onDone] gets the text, or null when cancelled or nothing was understood. */
@Composable
private fun ListeningDialog(prompt: String, onDone: (String?) -> Unit) {
    val context = LocalContext.current
    var heard by remember { mutableStateOf("") }
    var message by remember { mutableStateOf<String?>(null) }
    /** "Réessayer": a new recognizer each attempt. */
    var attempt by remember { mutableIntStateOf(0) }
    DisposableEffect(attempt) {
        val recognizer = runCatching { SpeechRecognizer.createSpeechRecognizer(context) }.getOrNull()
        if (recognizer == null) {
            message = "La recherche vocale n'a pas fonctionné."
            return@DisposableEffect onDispose { }
        }
        var finished = false
        fun finish(text: String?) { if (!finished) { finished = true; onDone(text) } }
        recognizer.setRecognitionListener(object : RecognitionListener {
            // A late callback from an attempt already closed (retry, dismiss) is ignored.
            override fun onPartialResults(partial: Bundle) { if (!finished) best(partial)?.let { heard = it } }
            override fun onResults(results: Bundle) {
                if (finished) return
                val text = best(results)
                if (text != null) finish(text) else message = "Je n'ai rien compris. Réessayez."
            }
            override fun onError(error: Int) {
                if (finished) return
                message = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Je n'ai rien compris. Réessayez."
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> "Pas de connexion à la reconnaissance vocale."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Autorisez le micro pour la recherche vocale."
                    else -> "La recherche vocale n'a pas fonctionné."
                }
            }
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        runCatching { recognizer.startListening(intent(context)) }
            .onFailure { message = "La recherche vocale n'a pas fonctionné." }
        onDispose {
            finished = true
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
    }
    AlertDialog(
        onDismissRequest = { onDone(null) },
        icon = { Icon(Icons.Default.Mic, null, Modifier.size(36.dp), tint = MaterialTheme.colorScheme.primary) },
        title = { Text(message?.let { prompt } ?: "Je vous écoute…") },
        text = {
            Column {
                Text(message ?: heard.ifEmpty { prompt }, style = MaterialTheme.typography.bodyLarge)
            }
        },
        confirmButton = {
            if (message != null) TextButton(
                onClick = { message = null; heard = ""; attempt++ },
                modifier = Modifier.tvInitialFocus(true).tvFocus(RoundedCornerShape(50), 1.05f),
            ) { Text("Réessayer") }
        },
        dismissButton = {
            TextButton(onClick = { onDone(null) }, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.05f)) { Text("Annuler") }
        },
    )
}

private fun best(b: Bundle): String? =
    b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }

private fun intent(context: Context) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
    .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)

@Composable
private fun MicButton(onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.1f)) {
        Icon(Icons.Default.Mic, "Recherche vocale")
    }
}
