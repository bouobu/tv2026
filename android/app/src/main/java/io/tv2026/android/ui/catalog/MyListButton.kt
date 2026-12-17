package io.tv2026.android.ui.catalog

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.tv2026.android.core.db.CatalogKind
import io.tv2026.android.ui.common.appContainer
import io.tv2026.android.ui.common.tvFocus
import kotlinx.coroutines.launch

/** Adds the title to "Ma liste" (first row of Accueil), or takes it out. */
@Composable
fun MyListButton(kind: CatalogKind, id: Long, title: String, image: String?) {
    val list = appContainer().myList
    val inList by remember(kind, id) { list.contains(kind, id) }.collectAsStateWithLifecycle(false)
    val scope = rememberCoroutineScope()
    OutlinedButton(
        onClick = { scope.launch { if (inList) list.remove(kind, id) else list.add(kind, id, title, image) } },
        modifier = Modifier.tvFocus(RoundedCornerShape(50), 1.05f),
    ) {
        Icon(if (inList) Icons.Default.Check else Icons.Default.Add, null)
        Text(if (inList) " Dans ma liste" else " Ma liste")
    }
}
