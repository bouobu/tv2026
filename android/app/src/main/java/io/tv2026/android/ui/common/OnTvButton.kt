package io.tv2026.android.ui.common

import android.widget.Toast
import androidx.compose.foundation.layout.Box
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.tv2026.android.core.player.PlayRequest
import io.tv2026.android.core.sync.Peer
import kotlinx.coroutines.launch

/**
 * "Sur la TV" (phone only, once a TV is in the household): plays [request] on the TV, which
 * resumes where this device is. The TV must have the app open.
 */
@Composable
fun OnTvButton(request: suspend () -> PlayRequest) {
    if (LocalTvMode.current) return
    val sync = appContainer().sync
    val peers by sync.prefs.peers.collectAsStateWithLifecycle()
    val tvs = peers.filter { it.tv && it.host.isNotEmpty() && it.port > 0 }
    if (tvs.isEmpty()) return
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }

    fun send(tv: Peer) {
        sending = true
        scope.launch {
            val text = runCatching { sync.playOn(tv, request()) }
                .fold({ "Lecture lancée sur ${tv.name}" }, { it.message ?: "Envoi impossible" })
            sending = false
            Toast.makeText(context, text, Toast.LENGTH_LONG).show()
        }
    }

    Box {
        OutlinedButton(onClick = { if (tvs.size == 1) send(tvs.single()) else menu = true }, enabled = !sending) {
            Icon(Icons.Default.Cast, null)
            Text(if (sending) " Envoi…" else " Sur la TV")
        }
        DropdownMenu(menu, { menu = false }) {
            tvs.sortedBy { it.name }.forEach { tv -> DropdownMenuItem(text = { Text(tv.name) }, onClick = { menu = false; send(tv) }) }
        }
    }
}
