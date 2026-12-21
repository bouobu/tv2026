package io.tv2026.android.ui.common

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier

/** Search box at the top of a filter list (Films, Séries, Direct): narrows its genres and categories, typed or spoken. */
@Composable
fun FilterSearchField(query: String, onQuery: (String) -> Unit) {
    val field = rememberTvField()
    val tv = LocalTvMode.current
    val clear: @Composable () -> Unit = {
        if (query.isNotEmpty()) IconButton(onClick = { onQuery("") }, modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.1f)) { Icon(Icons.Default.Clear, "Effacer") }
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            query, onQuery, Modifier.weight(1f).tvTextField(field), readOnly = field.readOnly,
            singleLine = true, keyboardOptions = tvKeyboard(), placeholder = { Text("Rechercher") },
            leadingIcon = { Icon(Icons.Default.Search, null) },
            // On TV the buttons sit next to the field, where the remote can reach them.
            trailingIcon = if (tv) null else ({ Row { clear(); VoiceSearchButton("Quelle catégorie ?", onQuery) } }),
        )
        if (tv) { clear(); VoiceSearchButton("Quelle catégorie ?", onQuery) }
    }
}
