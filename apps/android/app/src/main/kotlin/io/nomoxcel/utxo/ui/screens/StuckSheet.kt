package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.server.StuckChange
import kotlinx.coroutines.launch

/** Changes made on this phone that the server and the phone don't agree about, each with both sides. */
@Composable
fun StuckSheet(changes: List<StuckChange>, onSettle: suspend (id: String, mine: Boolean) -> String?) {
    val scope = rememberCoroutineScope()
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    fun settle(id: String, mine: Boolean) {
        busy = true
        scope.launch { problem = onSettle(id, mine); busy = false }
    }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("Changes to check", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
        problem?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error) }
        if (changes.isEmpty()) Text("Nothing is left to check.", style = MaterialTheme.typography.bodyMedium)
        changes.forEach { c ->
            OutlinedCard(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(c.name, style = MaterialTheme.typography.titleMedium)
                    Text(c.what, style = MaterialTheme.typography.bodyMedium)
                    c.differences.forEach { d ->
                        Text(d.field, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("Mine: ${d.mine}", style = MaterialTheme.typography.bodyMedium)
                        Text("Theirs: ${d.theirs}", style = MaterialTheme.typography.bodyMedium)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { settle(c.id, true) }, enabled = !busy) { Text(c.keep) }
                        OutlinedButton(onClick = { settle(c.id, false) }, enabled = !busy) { Text(c.drop) }
                    }
                }
            }
        }
    }
}
