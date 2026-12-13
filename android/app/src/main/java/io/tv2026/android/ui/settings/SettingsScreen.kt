package io.tv2026.android.ui.settings

import io.tv2026.android.ui.common.rememberTvField
import io.tv2026.android.ui.common.tvTextField
import io.tv2026.android.ui.common.tvKeyboard
import io.tv2026.android.ui.common.tvFocus
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import io.tv2026.android.core.data.CatalogRepository
import io.tv2026.android.core.model.AccountInfo
import io.tv2026.android.core.model.XtreamCredentials
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.factory
import io.tv2026.android.ui.common.userMessage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

data class SettingsUiState(
    val busy: String? = null,
    val account: AccountInfo? = null,
    val message: String? = null,
    val error: String? = null,
)

class SettingsViewModel(
    private val repo: CatalogRepository,
    private val updater: io.tv2026.android.core.data.CatalogUpdater,
) : ViewModel() {
    val credentials = repo.credentials
    val vodCount = repo.vodCount()
    val seriesCount = repo.seriesCount()
    val liveCount = repo.liveCount()

    private val _state = MutableStateFlow(SettingsUiState())
    val state: StateFlow<SettingsUiState> = _state.asStateFlow()

    private fun run(label: String, block: suspend () -> Unit) {
        if (_state.value.busy != null) return
        _state.update { it.copy(busy = label, error = null, message = null) }
        viewModelScope.launch {
            try {
                block()
            } catch (e: Exception) {
                _state.update { it.copy(error = e.userMessage()) }
            } finally {
                _state.update { it.copy(busy = null) }
            }
        }
    }

    fun save(baseUrl: String, username: String, password: String) = run("Vérification…") {
        val info = repo.saveCredentials(XtreamCredentials(normalizeUrl(baseUrl), username.trim(), password))
        _state.update { it.copy(account = info, message = "Connexion réussie. Lancez « Tout mettre à jour ».") }
    }

    fun test() = run("Test de la connexion…") {
        val info = repo.testConnection()
        _state.update { it.copy(account = info, message = "Connexion OK.") }
    }

    fun refreshAll() = run("Mise à jour…") {
        _state.update { it.copy(busy = "Films, séries et chaînes…") }
        val r = updater.updateAll()
        _state.update {
            it.copy(message = "${r.films} films, ${r.series} séries, ${r.channels} chaînes mis à jour.")
        }
    }

    fun signOut() {
        repo.clearCredentials()
        _state.value = SettingsUiState(message = "Identifiants supprimés.")
    }

    private fun normalizeUrl(raw: String): String {
        val t = raw.trim().trimEnd('/')
        return if (t.startsWith("http://", true) || t.startsWith("https://", true)) t else "http://$t"
    }
}

@Composable
fun SettingsScreen() {
    val container = appContainer()
    val vm: SettingsViewModel = viewModel(factory = factory { SettingsViewModel(container.catalog, container.updater) })
    val creds by vm.credentials.collectAsStateWithLifecycle()
    val state by vm.state.collectAsStateWithLifecycle()
    val vod by vm.vodCount.collectAsStateWithLifecycle(0)
    val series by vm.seriesCount.collectAsStateWithLifecycle(0)
    val live by vm.liveCount.collectAsStateWithLifecycle(0)

    var baseUrl by rememberSaveable(creds.baseUrl) { mutableStateOf(creds.baseUrl ?: "") }
    var username by rememberSaveable(creds.username) { mutableStateOf(creds.username ?: "") }
    var password by rememberSaveable { mutableStateOf("") }
    val busy = state.busy != null

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Réglages", style = MaterialTheme.typography.headlineSmall)

        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Fournisseur Xtream Codes", style = MaterialTheme.typography.titleMedium)
                val urlField = rememberTvField()
                OutlinedTextField(
                    baseUrl, { baseUrl = it }, Modifier.fillMaxWidth().tvTextField(urlField), readOnly = urlField.readOnly,
                    label = { Text("URL du serveur (ex. http://panel.exemple:8080)") }, singleLine = true,
                    keyboardOptions = tvKeyboard(KeyboardOptions(keyboardType = KeyboardType.Uri)), enabled = !busy,
                )
                val userField = rememberTvField()
                OutlinedTextField(
                    username, { username = it }, Modifier.fillMaxWidth().tvTextField(userField), readOnly = userField.readOnly,
                    label = { Text("Nom d'utilisateur") }, singleLine = true, keyboardOptions = tvKeyboard(), enabled = !busy,
                )
                val passField = rememberTvField()
                OutlinedTextField(
                    password, { password = it }, Modifier.fillMaxWidth().tvTextField(passField), readOnly = passField.readOnly,
                    label = { Text("Mot de passe") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = tvKeyboard(KeyboardOptions(keyboardType = KeyboardType.Password)), enabled = !busy,
                )
                Text(
                    "Le mot de passe est chiffré sur l'appareil (Android Keystore).",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val canSave = baseUrl.isNotBlank() && username.isNotBlank() && password.isNotEmpty()
                    Button(onClick = { vm.save(baseUrl, username, password); password = "" }, enabled = !busy && canSave, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) {
                        Text("Enregistrer et tester")
                    }
                    if (creds.configured) {
                        OutlinedButton(onClick = vm::test, enabled = !busy, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Tester") }
                    }
                }
            }
        }

        if (state.busy != null || state.message != null || state.error != null) {
            Card(Modifier.fillMaxWidth()) {
                Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (state.busy != null) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text(state.busy!!)
                    } else if (state.error != null) {
                        Text(state.error!!, color = MaterialTheme.colorScheme.error)
                    } else {
                        Text(state.message!!)
                    }
                }
            }
        }

        state.account?.let { AccountCard(it) }

        if (creds.configured) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Catalogue local", style = MaterialTheme.typography.titleMedium)
                    Text("$vod films · $series séries · $live chaînes")
                    val updating by container.updater.running.collectAsStateWithLifecycle()
                    val lastAt by container.updater.lastAt.collectAsStateWithLifecycle()
                    Text(
                        when {
                            updating -> "Mise à jour du catalogue…"
                            lastAt == 0L -> "Pas encore mis à jour depuis cette version."
                            else -> "Dernière mise à jour : ${sinceLabel(lastAt)}"
                        },
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Button(onClick = vm::refreshAll, enabled = !busy && !updating, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Tout mettre à jour") }
                    AutoUpdateChoice()
                }
            }
            PlayerSettingsCard()
            DisplaySettingsCard()
            TmdbSettingsCard()
            DownloadSettingsCard()
            // Indented under the cards' content: at the column edge, "left" from a field above went
            // to this button (further left) instead of the side menu.
            TextButton(onClick = vm::signOut, enabled = !busy, modifier = Modifier.padding(start = 24.dp).tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) {
                Text("Supprimer les identifiants", color = MaterialTheme.colorScheme.error)
            }
        }

        Text(
            "TV2026 est un client générique : il ne fournit aucun contenu ni abonnement. " +
                "Vous êtes responsable de disposer des droits sur les contenus auxquels vous accédez.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun TmdbSettingsCard() {
    val home = appContainer().home
    val hasKey by home.hasTmdbKey.collectAsStateWithLifecycle()
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var key by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf("") }
    var busy by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    var message by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf<String?>(null) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("TMDB : tendances et genres", style = MaterialTheme.typography.titleMedium)
            Text(
                "Affiche dans l'Accueil les films et séries tendance de la semaine présents dans votre catalogue, " +
                    "et permet de filtrer Films et Séries par genre (Action, Comédie…). Créez une clé gratuite sur " +
                    "themoviedb.org (Paramètres › API). Pour trouver les genres, l'app envoie à TMDB le titre et " +
                    "l'année de vos films et séries (ou leur numéro TMDB) ; jamais l'adresse du fournisseur ni vos identifiants.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (hasKey) {
                Text("Clé enregistrée (chiffrée sur l'appareil).")
                androidx.compose.foundation.layout.Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(enabled = !busy, onClick = {
                        busy = true; message = null
                        scope.launch {
                            message = home.refreshTrending(force = true).fold({ "Tendances mises à jour." }, { it.message })
                            busy = false
                        }
                    }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Actualiser") }
                    TextButton(enabled = !busy, onClick = { scope.launch { home.clearTmdbKey(); message = null } }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) {
                        Text("Supprimer la clé", color = MaterialTheme.colorScheme.error)
                    }
                }
            } else {
                val keyField = rememberTvField()
                OutlinedTextField(
                    value = key, onValueChange = { key = it }, singleLine = true,
                    label = { Text("Clé API TMDB") },
                    visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth().tvTextField(keyField), readOnly = keyField.readOnly, keyboardOptions = tvKeyboard(),
                )
                Button(enabled = !busy && key.isNotBlank(), onClick = {
                    busy = true; message = null
                    scope.launch {
                        home.saveTmdbKey(key).fold(
                            { key = ""; message = "Clé valide. Les tendances sont dans l'Accueil ; les genres se préparent en arrière-plan." },
                            { message = it.message ?: "Vérification impossible." },
                        )
                        busy = false
                    }
                }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text(if (busy) "Vérification…" else "Enregistrer") }
            }
            message?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

@Composable
private fun DisplaySettingsCard() {
    val settings = appContainer().settings
    val current by settings.uiMode.collectAsStateWithLifecycle()
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Affichage", style = MaterialTheme.typography.titleMedium)
            io.tv2026.android.core.settings.UiMode.entries.forEach { m ->
                androidx.compose.foundation.layout.Row(
                    Modifier.fillMaxWidth().tvFocus(zoom = 1f).selectable(m == current) { settings.setUiMode(m) },
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                ) {
                    androidx.compose.material3.RadioButton(m == current, onClick = { settings.setUiMode(m) })
                    Text(m.label)
                }
            }
            Text(
                "Automatique : menu latéral et grandes affiches sur Android TV, onglets en bas sur téléphone.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** "il y a 3 h", "il y a 2 j"… */
private fun sinceLabel(at: Long): String {
    val min = ((System.currentTimeMillis() - at) / 60_000).coerceAtLeast(0)
    return when {
        min < 1 -> "à l'instant"
        min < 60 -> "il y a $min min"
        min < 48 * 60 -> "il y a ${min / 60} h"
        else -> "il y a ${min / (24 * 60)} j"
    }
}

@Composable
private fun AutoUpdateChoice() {
    val settings = appContainer().settings
    val current by settings.autoUpdateHours.collectAsStateWithLifecycle()
    Text("Mise à jour automatique", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
    listOf(0 to "Désactivée", 6 to "Toutes les 6 h", 12 to "Toutes les 12 h", 24 to "Toutes les 24 h").forEach { (h, label) ->
        androidx.compose.foundation.layout.Row(
            Modifier.fillMaxWidth().tvFocus(zoom = 1f).selectable(h == current) { settings.setAutoUpdateHours(h) },
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
        ) {
            androidx.compose.material3.RadioButton(h == current, onClick = { settings.setAutoUpdateHours(h) })
            Text(label)
        }
    }
    Text(
        "Pendant que l'application est ouverte, jamais pendant une vidéo.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun PlayerSettingsCard() {
    val settings = appContainer().settings
    val current by settings.player.collectAsStateWithLifecycle()
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Lecteur vidéo", style = MaterialTheme.typography.titleMedium)
            io.tv2026.android.core.player.PlayerKind.entries.forEach { k ->
                androidx.compose.foundation.layout.Row(
                    Modifier.fillMaxWidth().tvFocus(zoom = 1f).selectable(k == current) { settings.setPlayer(k) },
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                ) {
                    androidx.compose.material3.RadioButton(k == current, onClick = { settings.setPlayer(k) })
                    Text(io.tv2026.android.ui.player.engineLabel(k))
                }
            }
            Text(
                "Si une vidéo ne s'affiche pas ou n'a pas de son, essayez l'autre lecteur " +
                    "(bouton en bas à droite pendant la lecture).",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun DownloadSettingsCard() {
    val settings = appContainer().settings
    val wifiOnly by settings.wifiOnly.collectAsStateWithLifecycle()
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Téléchargements", style = MaterialTheme.typography.titleMedium)
            androidx.compose.foundation.layout.Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Wi-Fi uniquement")
                    Text(
                        "Attend un réseau non facturé à l'usage avant de télécharger.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                androidx.compose.material3.Switch(checked = wifiOnly, onCheckedChange = settings::setWifiOnly)
            }
            Text(
                "Les fichiers sont gardés dans l'espace de l'application et supprimés si elle est désinstallée.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun AccountCard(info: AccountInfo) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Compte", style = MaterialTheme.typography.titleMedium)
            Text("Statut : ${info.status.name.lowercase()}")
            Text(
                "Expiration : " + (info.expiresAt?.let {
                    DateFormat.getDateInstance(DateFormat.LONG).format(Date(it * 1000))
                } ?: "illimitée"),
            )
            info.maxConnections?.let { Text("Connexions : ${info.activeConnections ?: 0} / $it") }
        }
    }
}
