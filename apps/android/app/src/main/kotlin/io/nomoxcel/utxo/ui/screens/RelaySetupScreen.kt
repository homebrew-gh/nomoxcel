package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import io.nomoxcel.utxo.data.RelayOkHttpClient
import io.nomoxcel.utxo.data.RelayUrlValidator
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import kotlin.coroutines.resume

@Composable
fun RelaySetupScreen(
    initialRelayUrls: List<String>,
    relayInsecureTls: Boolean,
    onRelayInsecureTlsChange: (Boolean) -> Unit,
    onRelaySaved: () -> Unit,
    onSaveRelays: (List<String>) -> Unit,
    onCancel: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val initialText = remember(initialRelayUrls) {
        initialRelayUrls.joinToString("\n").ifBlank { "wss://" }
    }
    var relayUrlsText by rememberSaveable { mutableStateOf(initialText) }
    var status by remember { mutableStateOf<RelayStatus>(RelayStatus.Idle) }
    val context = LocalContext.current
    val client = remember(context, relayInsecureTls) {
        RelayOkHttpClient.create(context.applicationContext)
    }

    Surface(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Text(
                text = "Set your relay(s)",
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.primary
            )
            Spacer(modifier = Modifier.height(16.dp))

            Card(
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = "Do not use public relays for sensitive financial information. Use only relays you control or trust. Only wss:// URLs are allowed. Put your primary relay first (used for reads); each line is saved and writes are sent to every listed relay.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp)
                )
            }
            Spacer(modifier = Modifier.height(24.dp))

            OutlinedTextField(
                value = relayUrlsText,
                onValueChange = {
                    relayUrlsText = it
                    if (status is RelayStatus.Error) status = RelayStatus.Idle
                },
                label = { Text("Relay URLs") },
                placeholder = { Text("wss://primary.example.com\nwss://backup.example.com") },
                minLines = 3,
                singleLine = false,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(16.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f, fill = true)) {
                    Text(
                        text = "Self-signed LAN certificate",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Text(
                        text = "Enable for Start9 or other self-hosted relays on your LAN/VPN.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Switch(
                    checked = relayInsecureTls,
                    onCheckedChange = {
                        onRelayInsecureTlsChange(it)
                        if (status is RelayStatus.Error) status = RelayStatus.Idle
                    }
                )
            }
            Spacer(modifier = Modifier.height(16.dp))

            when (val s = status) {
                is RelayStatus.Connecting -> {
                    CircularProgressIndicator(modifier = Modifier.padding(8.dp))
                    Text("Connecting to primary relay…", style = MaterialTheme.typography.bodyMedium)
                }
                is RelayStatus.Success -> {
                    Text(
                        text = "Connected. Relays saved.",
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.bodyLarge
                    )
                }
                is RelayStatus.Error -> {
                    Text(
                        text = s.message,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
                RelayStatus.Idle -> { }
            }
            Spacer(modifier = Modifier.height(24.dp))

            Button(
                onClick = {
                    when (status) {
                        is RelayStatus.Success -> {
                            val list = RelayUrlValidator.relayUrlsFromMultiline(relayUrlsText)
                            onSaveRelays(list)
                            onRelaySaved()
                            return@Button
                        }
                        else -> {
                            RelayUrlValidator.errorMessageForLines(relayUrlsText)?.let { msg ->
                                status = RelayStatus.Error(msg)
                                return@Button
                            }
                            status = RelayStatus.Connecting
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = status !is RelayStatus.Connecting
            ) {
                Text(if (status is RelayStatus.Success) "Continue" else "Connect and save")
            }
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = {
                    RelayUrlValidator.errorMessageForLines(relayUrlsText)?.let { msg ->
                        status = RelayStatus.Error(msg)
                        return@OutlinedButton
                    }
                    val list = RelayUrlValidator.relayUrlsFromMultiline(relayUrlsText)
                    onSaveRelays(list)
                    onRelaySaved()
                },
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("Save and continue (skip connection test)")
            }
            if (onCancel != null) {
                Spacer(modifier = Modifier.height(8.dp))
                OutlinedButton(onClick = onCancel, modifier = Modifier.fillMaxWidth()) {
                    Text("Cancel")
                }
            }
        }
    }

    LaunchedEffect(status) {
        if (status is RelayStatus.Connecting) {
            RelayUrlValidator.errorMessageForLines(relayUrlsText)?.let { msg ->
                status = RelayStatus.Error(msg)
                return@LaunchedEffect
            }
            val primary = RelayUrlValidator.relayUrlsFromMultiline(relayUrlsText).firstOrNull()
            if (primary == null) {
                status = RelayStatus.Error("Enter at least one valid wss:// URL")
                return@LaunchedEffect
            }
            val result = withTimeoutOrNull(20_000L) { tryConnectRelay(client, primary, relayInsecureTls) }
                ?: RelayStatus.Error("Connection timed out after 20 seconds")
            status = result
            if (result is RelayStatus.Success) {
                onSaveRelays(RelayUrlValidator.relayUrlsFromMultiline(relayUrlsText))
                delay(800)
                onRelaySaved()
            }
        }
    }
}

private sealed class RelayStatus {
    data object Idle : RelayStatus()
    data object Connecting : RelayStatus()
    data object Success : RelayStatus()
    data class Error(val message: String) : RelayStatus()
}

private suspend fun tryConnectRelay(
    client: OkHttpClient,
    url: String,
    relayInsecureTls: Boolean,
): RelayStatus = withContext(Dispatchers.IO) {
    val request = Request.Builder().url(url).build()
    try {
        suspendCancellableCoroutine<RelayStatus> { cont ->
            val listener = object : okhttp3.WebSocketListener() {
                override fun onOpen(webSocket: okhttp3.WebSocket, response: okhttp3.Response) {
                    webSocket.close(1000, null)
                    if (cont.isActive) cont.resume(RelayStatus.Success)
                }
                override fun onFailure(webSocket: okhttp3.WebSocket, t: Throwable, response: okhttp3.Response?) {
                    if (cont.isActive) cont.resume(RelayStatus.Error(formatRelayConnectError(t, relayInsecureTls)))
                }
            }
            client.newWebSocket(request, listener)
            cont.invokeOnCancellation { }
        }
    } catch (e: Exception) {
        RelayStatus.Error(formatRelayConnectError(e, relayInsecureTls))
    }
}

private fun formatRelayConnectError(t: Throwable, relayInsecureTls: Boolean): String {
    val msg = t.message ?: "Unknown error"
    val certFailure = msg.contains("CertPathValidator", ignoreCase = true) ||
        msg.contains("trust anchor", ignoreCase = true) ||
        t.cause?.message?.contains("CertPathValidator", ignoreCase = true) == true
    return if (certFailure && !relayInsecureTls) {
        "Could not connect: $msg. Enable “Self-signed LAN certificate” above for Start9/LAN relays."
    } else {
        "Could not connect: $msg"
    }
}
