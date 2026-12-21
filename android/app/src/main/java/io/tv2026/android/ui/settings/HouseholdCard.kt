package io.tv2026.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.core.sync.Peer
import io.tv2026.android.ui.common.rememberTvField
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvInitialFocus
import io.tv2026.android.ui.common.tvKeyboard
import io.tv2026.android.ui.common.tvTextField
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Réglages › Appareils de la maison: pair this device with the others (a code shown on one,
 * typed on the other), see them, sync now, leave.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HouseholdCard() {
    val sync = appContainer().sync
    val joined by sync.prefs.joined.collectAsStateWithLifecycle()
    val peers by sync.prefs.peers.collectAsStateWithLifecycle()
    val online by sync.online.collectAsStateWithLifecycle()
    val pairing by sync.pairing.collectAsStateWithLifecycle()
    val lastSync by sync.lastSync.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var joining by rememberSaveable { mutableStateOf(false) }
    var code by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf(false) }
    var confirmLeave by remember { mutableStateOf(false) }
    var forgetting by remember { mutableStateOf<Peer?>(null) }
    // TV: when the code or the join field closes, the focus goes back to the button that opened
    // it (it fell to the side menu).
    var backFromCode by remember { mutableStateOf(false) }
    var backFromJoin by remember { mutableStateOf(false) }
    LaunchedEffect(pairing != null) { if (pairing != null) backFromCode = true }
    val pill = RoundedCornerShape(50)

    LaunchedEffect(Unit) { sync.messages.collect { message = it; error = false } }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Appareils de la maison", style = MaterialTheme.typography.titleMedium)
            Text(
                "Vos appareils partagent les fournisseurs (mots de passe compris), la reprise de lecture, les « Vu », " +
                    "le choix « Seulement en français » et la clé TMDB. Ils échangent sur le même Wi-Fi quand " +
                    "l'application est ouverte, chiffré, sans passer par Internet. Les téléchargements et les " +
                    "réglages du lecteur restent propres à chaque appareil.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            pairing?.let { p ->
                var left by remember(p) { mutableStateOf(((p.expiresAt - System.currentTimeMillis()) / 1000).coerceAtLeast(0)) }
                LaunchedEffect(p) { while (left > 0) { delay(1000); left = ((p.expiresAt - System.currentTimeMillis()) / 1000).coerceAtLeast(0) } }
                Text("Code pour l'autre appareil", style = MaterialTheme.typography.titleSmall)
                Text(p.code.chunked(3).joinToString(" "), fontSize = 40.sp, fontWeight = FontWeight.Bold, letterSpacing = 4.sp)
                Text(
                    "Sur l'autre appareil : Réglages › Appareils de la maison › Rejoindre, puis tapez ce code. " +
                        "Valable encore ${left / 60} min ${"%02d".format(left % 60)} s.",
                    style = MaterialTheme.typography.bodySmall,
                )
                // TV: "Ajouter un appareil" is gone, the focus lands here (not back in the menu).
                OutlinedButton({ sync.cancelPairing() }, modifier = Modifier.tvInitialFocus(true).tvFocus(pill, 1.05f)) { Text("Annuler") }
            }

            if (joined) {
                if (peers.isEmpty()) Text("Aucun autre appareil pour l'instant.")
                peers.sortedBy { it.name }.forEach { PeerRow(it, it.id in online) { forgetting = it } }
                lastSync?.let {
                    Text("Dernier échange : ${sinceLabel(it)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }

            if (pairing == null) {
                if (joining && !joined) {
                    val field = rememberTvField()
                    OutlinedTextField(
                        value = code, onValueChange = { v -> code = v.filter(Char::isDigit).take(6) }, singleLine = true,
                        label = { Text("Code affiché sur l'autre appareil") },
                        keyboardOptions = tvKeyboard(KeyboardOptions(keyboardType = KeyboardType.NumberPassword)),
                        modifier = Modifier.fillMaxWidth().tvInitialFocus(true).tvTextField(field), readOnly = field.readOnly,
                    )
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (joining && !joined) {
                        Button(enabled = !busy && code.length == 6, onClick = {
                            busy = true; message = null
                            scope.launch {
                                runCatching { sync.join(code) }
                                    .onSuccess { name -> message = "Associé à $name. Les données arrivent…"; error = false; joining = false; code = "" }
                                    .onFailure { e -> message = e.message ?: "Association impossible"; error = true }
                                busy = false
                            }
                        }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text(if (busy) "Recherche…" else "Rejoindre") }
                        OutlinedButton({ joining = false; code = ""; message = null; backFromJoin = true }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Annuler") }
                    } else {
                        Button(
                            { message = null; sync.startPairing() },
                            modifier = Modifier.tvInitialFocus(backFromCode) { backFromCode = false }.tvFocus(pill, 1.05f),
                        ) { Text("Ajouter un appareil") }
                        if (joined) {
                            OutlinedButton(enabled = !busy, onClick = {
                                busy = true; message = null
                                scope.launch {
                                    val ok = sync.syncNow()
                                    message = if (ok) "À jour." else "Aucun appareil joignable. Ouvrez l'application sur l'autre appareil (même Wi-Fi)."
                                    error = !ok
                                    busy = false
                                }
                            }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text(if (busy) "Synchronisation…" else "Synchroniser maintenant") }
                            TextButton({ confirmLeave = true }, modifier = Modifier.tvFocus(pill, 1.05f)) {
                                Text("Quitter", color = MaterialTheme.colorScheme.error)
                            }
                        } else {
                            OutlinedButton(
                                { joining = true; message = null },
                                modifier = Modifier.tvInitialFocus(backFromJoin) { backFromJoin = false }.tvFocus(pill, 1.05f),
                            ) { Text("Rejoindre avec un code") }
                        }
                    }
                }
            }
            message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface) }
        }
    }

    forgetting?.let { p ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { forgetting = null },
            title = { Text("Oublier « ${p.name} » ?") },
            text = {
                Text(
                    "Cet appareil ne le contactera plus. Mais « ${p.name} » garde la clé de la maison : pour qu'il ne " +
                        "reçoive vraiment plus rien, faites « Quitter » sur « ${p.name} » lui-même.",
                )
            },
            confirmButton = {
                TextButton({ sync.forget(p.id); forgetting = null }, modifier = Modifier.tvFocus(pill, 1.05f)) {
                    Text("Oublier", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton({ forgetting = null }, modifier = Modifier.tvInitialFocus(true).tvFocus(pill, 1.05f)) { Text("Annuler") } },
        )
    }

    if (confirmLeave) {
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { confirmLeave = false },
            title = { Text("Quitter les appareils de la maison ?") },
            text = { Text("Cet appareil ne sera plus synchronisé. Il garde ses fournisseurs, sa reprise de lecture et ses « Vu » ; les autres appareils aussi.") },
            confirmButton = {
                TextButton({ confirmLeave = false; scope.launch { sync.leave(); message = null } }, modifier = Modifier.tvFocus(pill, 1.05f)) {
                    Text("Quitter", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton({ confirmLeave = false }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Annuler") } },
        )
    }
}

@Composable
private fun PeerRow(p: Peer, online: Boolean, onForget: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Text((if (p.tv) "📺 " else "📱 ") + p.name)
            Text(
                when {
                    online -> "Connecté"
                    p.seenAt > 0 -> "Vu ${sinceLabel(p.seenAt)}"
                    else -> "Pas encore vu"
                },
                style = MaterialTheme.typography.bodySmall,
                color = if (online) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        TextButton(onForget, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.05f)) { Text("Oublier") }
    }
}
