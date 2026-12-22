package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.RelayUrlValidator
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.Wallet

/**
 * Choices offered for the data-retention picker. The integer is minutes, except for
 * [SecurePrefs.DATA_RETENTION_NEVER] which disables auto-clear entirely.
 */
private data class RetentionChoice(val minutes: Int, val label: String)

private val retentionChoices: List<RetentionChoice> = listOf(
    RetentionChoice(SecurePrefs.DATA_RETENTION_NEVER, "Never"),
    RetentionChoice(5, "5 min"),
    RetentionChoice(15, "15 min"),
    RetentionChoice(60, "1 hour"),
    RetentionChoice(60 * 24, "1 day"),
    RetentionChoice(60 * 24 * 7, "1 week"),
)

@Composable
fun SettingsScreen(
    relayUrls: List<String>,
    onSaveRelays: (List<String>) -> Unit,
    relayInsecureTls: Boolean,
    onRelayInsecureTlsChange: (Boolean) -> Unit,
    themeMode: String,
    onThemeModeChange: (String) -> Unit,
    pinLockEnabled: Boolean,
    onPinLockEnabledChange: (Boolean) -> Unit,
    hasPinSet: Boolean,
    onSetPinClick: () -> Unit,
    dataRetentionMinutes: Int,
    onDataRetentionMinutesChange: (Int) -> Unit,
    onClearCachedDataNow: () -> Unit,
    wallets: List<Wallet>,
    onAddWallet: (name: String) -> Unit,
    funds: List<Fund>,
    onAddFund: (name: String) -> Unit,
    onChangeRelay: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier
) {
    var newWalletName by rememberSaveable { mutableStateOf("") }
    var walletError by rememberSaveable { mutableStateOf<String?>(null) }
    var newFundName by rememberSaveable { mutableStateOf("") }
    var fundError by rememberSaveable { mutableStateOf<String?>(null) }
    var newRelayInput by rememberSaveable { mutableStateOf("") }
    var relayInputError by rememberSaveable { mutableStateOf<String?>(null) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(24.dp)
    ) {
        Text(
            text = "Settings",
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(20.dp))

        Text(
            text = "Appearance",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text = "Theme",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterChip(
                selected = themeMode == "light",
                onClick = { onThemeModeChange("light") },
                label = { Text("Light") }
            )
            FilterChip(
                selected = themeMode == "dark",
                onClick = { onThemeModeChange("dark") },
                label = { Text("Dark") }
            )
            FilterChip(
                selected = themeMode == "system",
                onClick = { onThemeModeChange("system") },
                label = { Text("System") }
            )
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "App lock",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text = "Require a PIN when you open the app (not your device PIN).",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
        ) {
            Text(
                text = "Require PIN when app opens",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface
            )
            Switch(
                checked = pinLockEnabled,
                onCheckedChange = { enabled ->
                    if (enabled && !hasPinSet) {
                        onSetPinClick()
                    } else {
                        onPinLockEnabledChange(enabled)
                    }
                }
            )
        }
        if (pinLockEnabled || hasPinSet) {
            Spacer(modifier = Modifier.height(8.dp))
            Button(
                onClick = onSetPinClick,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(if (hasPinSet) "Change PIN" else "Set PIN")
            }
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        // --- Privacy / auto-clear -------------------------------------------------------------
        Text(
            text = "Privacy",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text =
                "Purchase, UTXO, and spend data is never permanently stored on this device. " +
                    "Pick how long the in-memory copy is kept after you leave the app. When the " +
                    "window expires the data is wiped and re-fetched from the relay on the next " +
                    "open. Your login is unaffected.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "Auto-clear cached data after",
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurface
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            retentionChoices.forEach { choice ->
                FilterChip(
                    selected = dataRetentionMinutes == choice.minutes,
                    onClick = { onDataRetentionMinutesChange(choice.minutes) },
                    label = { Text(choice.label) }
                )
            }
        }
        Spacer(modifier = Modifier.height(12.dp))
        OutlinedButton(
            onClick = onClearCachedDataNow,
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.outlinedButtonColors(
                contentColor = MaterialTheme.colorScheme.error
            )
        ) {
            Text("Clear cached data now")
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "Relays",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text =
                "The first relay is your primary (used for reads). Writes are sent to all listed relays. " +
                    "Only wss:// is allowed.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))

        if (relayUrls.isEmpty()) {
            Text(
                text = "No relays configured.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        } else {
            relayUrls.forEachIndexed { index, url ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f, fill = true)) {
                        if (index == 0) {
                            AssistChip(
                                onClick = { },
                                label = { Text("Primary", style = MaterialTheme.typography.labelSmall) },
                                colors = AssistChipDefaults.assistChipColors(
                                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                                    labelColor = MaterialTheme.colorScheme.onPrimaryContainer
                                )
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                        }
                        Text(
                            text = url,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                    TextButton(
                        onClick = {
                            onSaveRelays(relayUrls.filterIndexed { i, _ -> i != index })
                            relayInputError = null
                        },
                        enabled = relayUrls.size > 1
                    ) {
                        Text(
                            text = "Remove",
                            color = if (relayUrls.size > 1) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            }
                        )
                    }
                }
            }
            if (relayUrls.size == 1) {
                Text(
                    text = "Add another relay before removing this one.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f, fill = true)) {
                Text(
                    text = "Trust self-signed LAN TLS",
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text =
                        "Enable for self-hosted relays on your LAN or VPN that use a private " +
                            "certificate (e.g. Start9). Only use with relays you control.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Switch(
                checked = relayInsecureTls,
                onCheckedChange = onRelayInsecureTlsChange
            )
        }
        Spacer(modifier = Modifier.height(12.dp))
        OutlinedTextField(
            value = newRelayInput,
            onValueChange = {
                newRelayInput = it
                relayInputError = null
            },
            label = { Text("Add a relay") },
            placeholder = { Text("wss://relay.example.com") },
            singleLine = true,
            isError = relayInputError != null,
            supportingText = relayInputError?.let { { Text(it) } },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(8.dp))
        Button(
            onClick = {
                val candidate = newRelayInput.trim()
                val err = RelayUrlValidator.errorMessage(candidate)
                if (err != null) {
                    relayInputError = err
                    return@Button
                }
                if (relayUrls.contains(candidate)) {
                    relayInputError = "Relay already in list"
                    return@Button
                }
                onSaveRelays(relayUrls + candidate)
                newRelayInput = ""
                relayInputError = null
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Add relay")
        }
        Spacer(modifier = Modifier.height(8.dp))
        OutlinedButton(onClick = onChangeRelay, modifier = Modifier.fillMaxWidth()) {
            Text("Configure relays (advanced)")
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "Wallet config",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text = "Wallets appear in the UTXO tab. Add a wallet below.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        wallets.forEach { w ->
            Text(
                text = w.name,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface
            )
        }
        if (wallets.isEmpty()) {
            Text(
                text = "No wallets yet.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Spacer(modifier = Modifier.height(12.dp))
        OutlinedTextField(
            value = newWalletName,
            onValueChange = { newWalletName = it; walletError = null },
            label = { Text("Wallet name") },
            placeholder = { Text("e.g. Cold storage") },
            singleLine = true,
            isError = walletError != null,
            supportingText = walletError?.let { { Text(it) } },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(8.dp))
        Button(
            onClick = {
                val name = newWalletName.trim()
                if (name.isBlank()) {
                    walletError = "Enter a wallet name"
                } else {
                    onAddWallet(name)
                    newWalletName = ""
                    walletError = null
                }
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Add wallet")
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "Funds",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text = "Funds let you group UTXOs (e.g. Emergency Fund, House Fund). Assign them on the UTXO tab; filter summary by fund.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        funds.forEach { f ->
            Text(
                text = f.name,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface
            )
        }
        if (funds.isEmpty()) {
            Text(
                text = "No funds yet.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Spacer(modifier = Modifier.height(12.dp))
        OutlinedTextField(
            value = newFundName,
            onValueChange = { newFundName = it; fundError = null },
            label = { Text("Fund name") },
            placeholder = { Text("e.g. Emergency Fund") },
            singleLine = true,
            isError = fundError != null,
            supportingText = fundError?.let { { Text(it) } },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(8.dp))
        Button(
            onClick = {
                val name = newFundName.trim()
                if (name.isBlank()) {
                    fundError = "Enter a fund name"
                } else {
                    onAddFund(name)
                    newFundName = ""
                    fundError = null
                }
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Add fund")
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        Button(
            onClick = onLogout,
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer
            )
        ) {
            Text("Log out")
        }
    }
}
