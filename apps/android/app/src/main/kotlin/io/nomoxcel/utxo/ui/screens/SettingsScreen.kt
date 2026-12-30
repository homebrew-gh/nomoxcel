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
import androidx.compose.material3.AlertDialog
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
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.Wallet
import java.text.DateFormat
import java.util.Date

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
    address: String,
    person: String,
    npubs: List<String>,
    lastSyncedMs: Long,
    problem: String?,
    /** Changes on this phone that the server doesn't have yet. */
    waiting: Int,
    themeMode: String,
    onThemeModeChange: (String) -> Unit,
    pinLockEnabled: Boolean,
    onPinLockEnabledChange: (Boolean) -> Unit,
    hasPinSet: Boolean,
    onSetPinClick: () -> Unit,
    dataRetentionMinutes: Int,
    onDataRetentionMinutesChange: (Int) -> Unit,
    onClearCachedDataNow: () -> Unit,
    hasOldFiles: Boolean,
    onRemoveOldFiles: () -> Unit,
    wallets: List<Wallet>,
    onAddWallet: (name: String) -> Unit,
    funds: List<Fund>,
    onAddFund: (name: String) -> Unit,
    onChangeAddress: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier
) {
    var newWalletName by rememberSaveable { mutableStateOf("") }
    var walletError by rememberSaveable { mutableStateOf<String?>(null) }
    var newFundName by rememberSaveable { mutableStateOf("") }
    var fundError by rememberSaveable { mutableStateOf<String?>(null) }
    val clipboard = LocalClipboardManager.current
    var askLogout by remember { mutableStateOf(false) }
    var askRemoveOld by remember { mutableStateOf(false) }

    if (askLogout) {
        Ask(
            title = "Log out?",
            text = if (waiting > 0) "$waiting change${if (waiting == 1) "" else "s"} on this phone never reached your server and will be lost. The rest is safe on your server."
            else "The records are taken off this phone. They stay on your server.",
            yes = "Log out",
            onYes = onLogout,
            onDismiss = { askLogout = false }
        )
    }
    if (askRemoveOld) {
        Ask(
            title = "Remove the old key?",
            text = "The old version of this app kept a Nostr secret key, your relay addresses or changes it hadn't sent. If a key was made in that app and you never saved it anywhere else, this is its last copy.",
            yes = "Remove",
            onYes = { askRemoveOld = false; onRemoveOldFiles() },
            onDismiss = { askRemoveOld = false }
        )
    }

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
                "This phone keeps a copy of your records so that you can read them away from your server. " +
                    "The copy is encrypted with a key that can't leave this phone. If you would rather not " +
                    "have it here, pick how long after you leave the app it is removed. It is fetched " +
                    "again the next time the server can be reached.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "Remove the copy after",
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
            Text("Remove the copy now")
        }
        Spacer(modifier = Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "Server",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Text(text = address, style = MaterialTheme.typography.bodyMedium)
        Text(
            text = "Signed in as $person. " + (problem ?: if (lastSyncedMs > 0) "Up to date at ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(lastSyncedMs))}." else "Not reached yet since the app opened.") +
                (if (waiting > 0) " $waiting change${if (waiting == 1) "" else "s"} still to send." else ""),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Text(
            text = "After changing the address you sign in again. Everything on this phone stays, also what still has to be sent.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        OutlinedButton(onClick = onChangeAddress, modifier = Modifier.fillMaxWidth()) { Text("Change address") }
        npubs.forEach { npub ->
            Spacer(modifier = Modifier.height(12.dp))
            Text(text = "Your Nostr key (npub)", style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            Text(text = npub, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
            TextButton(onClick = { clipboard.setText(AnnotatedString(npub)) }) { Text("Copy npub") }
        }
        if (hasOldFiles) {
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "The old version of this app left its Nostr key or relay settings on this phone. This version doesn't use them.",
                style = MaterialTheme.typography.bodySmall
            )
            OutlinedButton(onClick = { askRemoveOld = true }, modifier = Modifier.fillMaxWidth()) { Text("Remove old key") }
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
                text = if (w.archivedAt == null) w.name else "${w.name} (archived)",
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
            onClick = { askLogout = true },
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

@Composable
private fun Ask(title: String, text: String, yes: String, onYes: () -> Unit, onDismiss: () -> Unit) = AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(title) },
    text = { Text(text) },
    confirmButton = { TextButton(onClick = onYes) { Text(yes, color = MaterialTheme.colorScheme.error) } },
    dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
)
