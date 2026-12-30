package io.tv2026.android.ui.settings

import io.tv2026.android.ui.common.rememberTvField
import io.tv2026.android.ui.common.tvTextField
import io.tv2026.android.ui.common.tvKeyboard
import io.tv2026.android.ui.common.tvFocus
import io.tv2026.android.ui.common.tvInitialFocus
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
import androidx.compose.foundation.selection.toggleable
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
import io.tv2026.android.core.security.ProviderInfo
import io.tv2026.android.core.sync.ProviderSource
import io.tv2026.android.core.update.UpdateState
import androidx.compose.runtime.remember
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

/**
 * What the form adds after saving a provider whose address the other devices of the
 * household can't read (an underscore or an accent in the server's name): said, not
 * silently left out. [held]: the household has this provider (it holds a record for it),
 * which is what the sync itself goes by. A provider they already have is not theirs to add
 * by hand: they keep it as it was, however many times it is edited here since.
 */
internal fun unsharedAddressNote(url: String, held: Boolean): String = when {
    ProviderSource.validUrl(url) -> ""
    held ->
        " Vos autres appareils ne savent pas lire cette adresse : la modification reste sur cet appareil, et ils gardent ce fournisseur tel qu’ils l’ont."
    else -> " Cette adresse ne peut pas être partagée avec vos autres appareils : ajoutez-y ce fournisseur à la main."
}

class SettingsViewModel(
    private val repo: CatalogRepository,
    private val updater: io.tv2026.android.core.data.CatalogUpdater,
    /** True when the household has this provider (see [unsharedAddressNote]). */
    private val held: suspend (id: Int) -> Boolean = { false },
) : ViewModel() {
    val credentials = repo.credentials
    val providers = repo.providers
    val vodCount = repo.vodCount()
    val seriesCount = repo.seriesCount()
    val liveCount = repo.liveCount()

    private val _state = MutableStateFlow(SettingsUiState())
    val state: StateFlow<SettingsUiState> = _state.asStateFlow()

    // Subscription ends shown under each provider: refreshed each time Réglages opens.
    init { viewModelScope.launch { repo.refreshExpiries() } }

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

    /** [id] null: a new provider. [onDone] after a successful check (closes the form). */
    fun save(id: Int?, name: String, baseUrl: String, username: String, password: String, onDone: () -> Unit) = run("Vérification…") {
        val url = normalizeUrl(baseUrl)
        // Asked before saving: what the household has is about the provider as it was.
        val shared = id != null && held(id)
        val info = repo.saveProvider(id, name, url, username.trim(), password)
        val alone = unsharedAddressNote(url, shared)
        _state.update { it.copy(account = info, message = "Connexion réussie. Lancez « Tout mettre à jour ».$alone") }
        onDone()
    }

    fun test(id: Int, name: String) = run("Test de « $name »…") {
        val info = repo.testConnection(id)
        _state.update { it.copy(account = info, message = "« $name » : connexion OK.") }
    }

    fun remove(id: Int, name: String) = run("Suppression de « $name »…") {
        repo.removeProvider(id)
        _state.update { it.copy(account = null, message = "« $name » supprimé.") }
    }

    fun setMain(id: Int, name: String) = run("Regroupement des versions…") {
        repo.setMainProvider(id)
        _state.update { it.copy(message = "« $name » est le fournisseur principal.") }
    }

    fun refreshAll() = run("Mise à jour…") {
        _state.update { it.copy(busy = "Films, séries et chaînes…") }
        val r = updater.updateAll()
        _state.update {
            val done = "${r.films} films, ${r.series} séries, ${r.channels} chaînes mis à jour."
            if (r.failed.isEmpty()) it.copy(message = done)
            else it.copy(error = "$done Injoignable : ${r.failed.joinToString(", ")} (son catalogue précédent est gardé).")
        }
    }

    private fun normalizeUrl(raw: String): String {
        val t = raw.trim().trimEnd('/')
        // The scheme in lower case: what the other devices of the household accept.
        return if (t.startsWith("http://", true) || t.startsWith("https://", true)) ProviderSource.lowerScheme(t) else "http://$t"
    }
}

@Composable
fun SettingsScreen() {
    val container = appContainer()
    val vm: SettingsViewModel = viewModel(factory = factory { SettingsViewModel(container.catalog, container.updater, container.sync::holdsProvider) })
    val creds by vm.credentials.collectAsStateWithLifecycle()
    val state by vm.state.collectAsStateWithLifecycle()
    val vod by vm.vodCount.collectAsStateWithLifecycle(0)
    val series by vm.seriesCount.collectAsStateWithLifecycle(0)
    val live by vm.liveCount.collectAsStateWithLifecycle(0)

    val busy = state.busy != null

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Réglages", style = MaterialTheme.typography.headlineSmall)

        ProvidersCard(vm, busy)
        HouseholdCard()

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
                    Button(onClick = vm::refreshAll, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Tout mettre à jour") }
                    AutoUpdateChoice()
                }
            }
            PlayerSettingsCard()
            DisplaySettingsCard()
            TmdbSettingsCard()
            DownloadSettingsCard()
        }
        AppUpdateCard()

        Text(
            "Zapp est un client générique : il ne fournit aucun contenu ni abonnement. " +
                "Vous êtes responsable de disposer des droits sur les contenus auxquels vous accédez.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * The providers: each one's name, address and user; edit, test, make main, remove; add one.
 * Their titles share one catalogue (copies grouped as versions).
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ProvidersCard(vm: SettingsViewModel, busy: Boolean) {
    val providers by vm.providers.collectAsStateWithLifecycle()
    /** null: no form; NEW: adding; else the id being edited. */
    var editing by rememberSaveable { mutableStateOf<Int?>(null) }
    var confirmRemove by remember { mutableStateOf<ProviderInfo?>(null) }
    // TV: the form replaces the button that opened it, and goes away when closed: the focus is
    // put on its first field, then back on that button (else it falls to the side menu).
    var refocus by remember { mutableStateOf<Int?>(null) }
    fun close() { refocus = editing; editing = null }
    val pill = androidx.compose.foundation.shape.RoundedCornerShape(50)
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (providers.size > 1) "Fournisseurs Xtream Codes" else "Fournisseur Xtream Codes", style = MaterialTheme.typography.titleMedium)
            if (providers.size > 1) Text(
                "Leurs films et séries forment un seul catalogue ; un titre présent chez plusieurs apparaît une fois, " +
                    "avec ses versions. À qualité égale, la version du fournisseur principal passe en premier.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            providers.forEach { p ->
                if (editing == p.id) {
                    ProviderForm(p, busy, onSave = { n, u, user, pass -> vm.save(p.id, n, u, user, pass) { close() } }, onCancel = { close() })
                    return@forEach
                }
                Column(Modifier.fillMaxWidth().padding(top = 4.dp)) {
                    Text(
                        p.name + if (p.main && providers.size > 1) " · principal" else "",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    Text(
                        "${p.baseUrl.removePrefix("http://").removePrefix("https://")} · ${p.username}",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    p.expiresAt?.let { ExpiryLine(it) }
                    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        TextButton({ editing = p.id }, enabled = editing == null, modifier = Modifier.tvInitialFocus(refocus == p.id) { refocus = null }.tvFocus(pill, 1.05f)) { Text("Modifier") }
                        TextButton({ vm.test(p.id, p.name) }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Tester") }
                        if (!p.main && providers.size > 1) TextButton({ vm.setMain(p.id, p.name) }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Rendre principal") }
                        TextButton({ confirmRemove = p }, modifier = Modifier.tvFocus(pill, 1.05f)) {
                            Text("Supprimer", color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }
            when {
                editing == NEW || providers.isEmpty() -> ProviderForm(
                    null, busy,
                    onSave = { n, u, user, pass -> vm.save(null, n, u, user, pass) { close() } },
                    onCancel = if (providers.isEmpty()) null else ({ close() }),
                    focusFirst = editing == NEW,
                    defaultName = if (providers.isEmpty()) "Fournisseur" else "Fournisseur ${providers.size + 1}",
                )
                editing == null -> OutlinedButton({ editing = NEW }, modifier = Modifier.tvInitialFocus(refocus == NEW) { refocus = null }.tvFocus(pill, 1.05f)) {
                    Text("Ajouter un fournisseur")
                }
            }
        }
    }
    confirmRemove?.let { p ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { confirmRemove = null },
            title = { Text("Supprimer « ${p.name} » ?") },
            text = { Text("Ses identifiants sont effacés et ses films, séries et chaînes retirés du catalogue. Vos téléchargements restent sur l'appareil.") },
            confirmButton = {
                TextButton({ confirmRemove = null; vm.remove(p.id, p.name) }, modifier = Modifier.tvFocus(pill, 1.05f)) {
                    Text("Supprimer", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton({ confirmRemove = null }, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Annuler") } },
        )
    }
}

private const val NEW = -1

/** Add ([p] null) or edit a provider. Editing: an empty password keeps the stored one. */
@Composable
private fun ProviderForm(
    p: ProviderInfo?, busy: Boolean,
    onSave: (name: String, baseUrl: String, username: String, password: String) -> Unit,
    onCancel: (() -> Unit)?,
    defaultName: String = "",
    /** Opened by a button (TV: the focus goes to the first field). */
    focusFirst: Boolean = p != null,
) {
    var name by rememberSaveable(p?.id) { mutableStateOf(p?.name ?: defaultName) }
    var baseUrl by rememberSaveable(p?.id) { mutableStateOf(p?.baseUrl ?: "") }
    var username by rememberSaveable(p?.id) { mutableStateOf(p?.username ?: "") }
    var password by rememberSaveable(p?.id) { mutableStateOf("") }
    val pill = androidx.compose.foundation.shape.RoundedCornerShape(50)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val nameField = rememberTvField()
        OutlinedTextField(
            name, { name = it }, Modifier.fillMaxWidth().tvInitialFocus(focusFirst).tvTextField(nameField), readOnly = nameField.readOnly,
            label = { Text("Nom (affiché dans les versions)") }, singleLine = true, keyboardOptions = tvKeyboard(), enabled = !busy,
        )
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
            label = { Text(if (p == null) "Mot de passe" else "Mot de passe (vide : inchangé)") },
            singleLine = true, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = tvKeyboard(KeyboardOptions(keyboardType = KeyboardType.Password)), enabled = !busy,
        )
        Text(
            "Le mot de passe est chiffré sur l'appareil (Android Keystore).",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val canSave = baseUrl.isNotBlank() && username.isNotBlank() && (p != null || password.isNotEmpty())
            Button(onClick = { onSave(name, baseUrl, username, password); password = "" }, enabled = canSave, modifier = Modifier.tvFocus(pill, 1.05f)) {
                Text("Enregistrer et tester")
            }
            onCancel?.let { OutlinedButton(it, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Annuler") } }
        }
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
                    Button(onClick = {
                        busy = true; message = null
                        scope.launch {
                            message = home.refreshTrending(force = true).fold({ "Tendances mises à jour." }, { it.message })
                            busy = false
                        }
                    }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) { Text("Actualiser") }
                    TextButton(onClick = { scope.launch { message = home.clearTmdbKey().fold({ null }, { it.message }) } }, modifier = Modifier.tvFocus(androidx.compose.foundation.shape.RoundedCornerShape(50), 1.05f)) {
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
                "Automatique : menu latéral et grandes affiches sur Android TV, rubriques en haut sur téléphone.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val tonight by settings.homeTonight.collectAsStateWithLifecycle()
            androidx.compose.foundation.layout.Row(
                Modifier.fillMaxWidth().padding(top = 8.dp).tvFocus(zoom = 1f)
                    .toggleable(tonight, role = androidx.compose.ui.semantics.Role.Switch) { settings.setHomeTonight(it) },
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("« Ce soir à la TV » sur l'Accueil")
                    Text(
                        "Les programmes à venir de vos chaînes favorites et récentes (sur cet appareil).",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                // The row toggles (remote: OK on it); the switch only shows the state.
                androidx.compose.material3.Switch(checked = tonight, onCheckedChange = null)
            }
        }
    }
}

/** "il y a 3 h", "il y a 2 j"… */
internal fun sinceLabel(at: Long): String {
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

/** The app's own updates: installed version, check, download, then Android's installer. */
@Composable
private fun AppUpdateCard() {
    val updater = appContainer().appUpdater
    val state by updater.state.collectAsStateWithLifecycle()
    val pill = androidx.compose.foundation.shape.RoundedCornerShape(50)
    var installFailed by remember { mutableStateOf(false) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Mises à jour", style = MaterialTheme.typography.titleMedium)
            Text("Version installée : ${updater.currentVersion}" + if (updater.official) "" else " (version de test)")
            val s = state
            updateStatus(s)?.let { (text, isError) ->
                Text(text, color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            }
            val pending = when (s) {
                is UpdateState.Available -> s.update
                is UpdateState.Failed -> s.update
                else -> null
            }
            when {
                s is UpdateState.Checking -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                s is UpdateState.Downloading -> {
                    androidx.compose.material3.LinearProgressIndicator(
                        progress = { if (s.total > 0) (s.done.toFloat() / s.total).coerceIn(0f, 1f) else 0f },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedButton(updater::cancel, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Annuler") }
                }
                s is UpdateState.Ready -> Button(
                    onClick = { installFailed = !updater.install() }, modifier = Modifier.tvFocus(pill, 1.05f),
                ) { Text("Installer") }
                // A test build can't be replaced by a published APK (another signing key).
                pending != null && updater.official -> Button(updater::download, modifier = Modifier.tvFocus(pill, 1.05f)) {
                    Text(if (s is UpdateState.Failed) "Réessayer" else "Télécharger (${sizeLabel(pending.apk.size)})")
                }
                pending != null -> Text(
                    "Cette version de test n'est pas signée comme les versions publiées : Android refuserait la mise à jour. " +
                        "Pour passer à la version publiée, il faut désinstaller celle-ci une fois, puis installer l'APK publié sur " +
                        "github.com/${io.tv2026.android.core.update.UpdateChecker.REPO}/releases.\n" +
                        "Attention : désinstaller efface tout ce que l'app garde sur cet appareil : fournisseurs et mots de passe, " +
                        "reprises, « Vu », Ma liste, chaînes favorites, rappels, réglages, téléchargements et l'appairage de la maison. " +
                        "Un autre appareil de la maison resté installé rend fournisseurs, reprises, « Vu », Ma liste, chaînes favorites " +
                        "et rappels après un nouvel appairage, ainsi que trois réglages (« Seulement en français », clé TMDB, " +
                        "fournisseur principal) ; les autres réglages et les téléchargements sont à refaire.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                else -> OutlinedButton(updater::check, modifier = Modifier.tvFocus(pill, 1.05f)) { Text("Vérifier les mises à jour") }
            }
            if (installFailed && s is UpdateState.Ready) Text(
                "L'installeur d'Android ne s'est pas ouvert sur cet appareil.", color = MaterialTheme.colorScheme.error,
            )
            Text(
                "L'app regarde une fois par jour les versions publiées sur GitHub, sans envoyer aucune donnée vous concernant. " +
                    "Android demande toujours votre accord avant d'installer ; la première fois, il demande aussi " +
                    "d'autoriser Zapp à installer des applications.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** The line under the installed version: text, and whether it is an error. Null: nothing to say. */
internal fun updateStatus(s: UpdateState): Pair<String, Boolean>? = when (s) {
    UpdateState.Idle -> null
    UpdateState.Checking -> "Recherche d'une nouvelle version…" to false
    UpdateState.UpToDate -> "Zapp est à jour." to false
    is UpdateState.Available -> "La version ${s.update.version} est disponible." to false
    is UpdateState.Downloading -> ("Téléchargement de la version ${s.update.version}… " +
        if (s.total > 0) "${(s.done * 100 / s.total).coerceIn(0, 100)} %" else sizeLabel(s.done)) to false
    is UpdateState.Ready -> "La version ${s.update.version} est téléchargée et vérifiée." to false
    is UpdateState.Failed -> s.message to true
}

/** "48 Mo" */
internal fun sizeLabel(bytes: Long): String = "${(bytes + 512 * 1024) / (1024 * 1024)} Mo"

/** "Abonnement : jusqu'au 3 juillet 2027" — in red from two weeks before the end. */
@Composable
private fun ExpiryLine(expiresAt: Long) {
    val text = expiryText(expiresAt, System.currentTimeMillis())
    val soon = expiresAt != ProviderInfo.UNLIMITED && expiresAt * 1000 - System.currentTimeMillis() < EXPIRY_WARNING_MS
    Text(
        text, style = MaterialTheme.typography.bodySmall,
        color = if (soon) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

private const val EXPIRY_WARNING_MS = 14L * 24 * 3600 * 1000

internal fun expiryText(expiresAt: Long, nowMs: Long): String {
    if (expiresAt == ProviderInfo.UNLIMITED) return "Abonnement : sans date de fin"
    val date = DateFormat.getDateInstance(DateFormat.LONG, java.util.Locale.FRENCH).format(Date(expiresAt * 1000))
    val leftMs = expiresAt * 1000 - nowMs
    val days = (leftMs / (24 * 3600 * 1000L)).toInt()
    return when {
        leftMs <= 0 -> "Abonnement expiré le $date"
        days == 0 -> "Abonnement : expire aujourd'hui ($date)"
        leftMs < EXPIRY_WARNING_MS -> "Abonnement : expire dans $days jour${if (days > 1) "s" else ""} ($date)"
        else -> "Abonnement : jusqu'au $date"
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
