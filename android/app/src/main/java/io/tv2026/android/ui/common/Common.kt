package io.tv2026.android.ui.common

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import io.tv2026.android.AppContainer
import io.tv2026.android.Tv2026App
import io.tv2026.android.core.net.XtreamErrorKind
import io.tv2026.android.core.net.XtreamException
import io.tv2026.android.core.security.LogScrub

@Composable
fun appContainer(): AppContainer = (LocalContext.current.applicationContext as Tv2026App).container

/** ViewModel factory over the app container. */
inline fun <reified VM : ViewModel> factory(crossinline create: () -> VM): ViewModelProvider.Factory =
    object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = create() as T
    }

/** User-facing message for any failure, credential-scrubbed. */
fun Throwable.userMessage(): String = when (this) {
    is XtreamException -> when (kind) {
        XtreamErrorKind.AUTH_FAILED -> "Identifiants refusés par le fournisseur."
        XtreamErrorKind.NETWORK_ERROR -> "Fournisseur injoignable. Vérifiez la connexion et l'URL."
        XtreamErrorKind.MALFORMED -> "Réponse inattendue du fournisseur."
        XtreamErrorKind.NOT_FOUND -> "Élément introuvable chez le fournisseur."
        XtreamErrorKind.NO_CREDENTIALS -> "Aucun fournisseur configuré. Ouvrez les Réglages."
    }
    else -> LogScrub.scrub(message ?: javaClass.simpleName)
}

@Composable
fun CenteredMessage(text: String, modifier: Modifier = Modifier, loading: Boolean = false) {
    Box(modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (loading) CircularProgressIndicator()
            Text(text, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

fun formatDuration(secs: Long?): String? {
    if (secs == null || secs <= 0) return null
    if (secs < 60) return "$secs s"
    val h = secs / 3600
    val m = (secs % 3600) / 60
    return if (h > 0) "${h} h ${"%02d".format(m)}" else "$m min"
}

/** Phone in landscape (a phone is under 480 dp high then): the layouts save height. */
@androidx.compose.runtime.Composable
fun compactHeight(): Boolean = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 480
