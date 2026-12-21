package io.tv2026.android.ui.common

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/** Search box at the top of a filter list (Films, Séries, Direct): narrows its categories. */
@Composable
fun FilterSearchField(query: String, onQuery: (String) -> Unit, placeholder: String = "Chercher une catégorie") {
    val field = rememberTvField()
    OutlinedTextField(
        query, onQuery, Modifier.fillMaxWidth().tvTextField(field), readOnly = field.readOnly,
        singleLine = true, keyboardOptions = tvKeyboard(), placeholder = { Text(placeholder) },
        leadingIcon = { Icon(Icons.Default.Search, null) },
        trailingIcon = if (query.isEmpty()) null else ({ IconButton(onClick = { onQuery("") }) { Icon(Icons.Default.Clear, "Effacer") } }),
    )
}
