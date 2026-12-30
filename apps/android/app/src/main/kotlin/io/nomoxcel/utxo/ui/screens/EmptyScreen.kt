package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

/** A screen with nothing on it says what belongs there, and has the one button that adds it. */
@Composable
fun EmptyScreen(title: String, text: String, button: String? = null, onClick: () -> Unit = {}) = Column(
    Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 64.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(12.dp)
) {
    Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    if (text.isNotEmpty()) Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    if (button != null) Button(onClick) { Text(button) }
}

/** Before the first answer from the server, an empty screen would only look like lost records. */
@Composable
fun NotHereYet() = EmptyScreen("Your records aren't on this phone yet", "They come from your server when it can be reached.")
