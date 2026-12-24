package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD
import io.nomoxcel.utxo.data.TaxFilingStatus
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.server.decimal
import io.nomoxcel.utxo.data.US_STATES
import io.nomoxcel.utxo.data.filingStatusLabel
import io.nomoxcel.utxo.data.normalizeTaxProfile
import io.nomoxcel.utxo.data.niitThresholdLabel
import io.nomoxcel.utxo.data.parseOptionalRateInput

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaxProfileScreen(
    taxProfile: TaxProfile?,
    saving: Boolean,
    onSaveProfile: (TaxProfile) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var filingStatus by remember { mutableStateOf(TaxFilingStatus.Single) }
    var incomeStr by remember { mutableStateOf("") }
    var state by remember { mutableStateOf("") }
    var stateRateStr by remember { mutableStateOf("") }
    var stateRateLabel by remember { mutableStateOf("") }
    var localRateStr by remember { mutableStateOf("") }
    var localRateLabel by remember { mutableStateOf("") }
    var rateNotes by remember { mutableStateOf("") }
    var applyMdSurtax by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var savedMessage by remember { mutableStateOf<String?>(null) }
    var stateExpanded by remember { mutableStateOf(false) }

    LaunchedEffect(taxProfile) {
        taxProfile ?: return@LaunchedEffect
        filingStatus = taxProfile.filingStatus
        incomeStr = decimal(taxProfile.taxableOrdinaryIncomeUsd)
        state = taxProfile.state
        stateRateStr = taxProfile.stateCapGainsRatePct?.toString() ?: ""
        stateRateLabel = taxProfile.stateRateLabel ?: ""
        localRateStr = taxProfile.localCapGainsRatePct?.toString() ?: ""
        localRateLabel = taxProfile.localRateLabel ?: ""
        rateNotes = taxProfile.rateNotes ?: ""
        applyMdSurtax = taxProfile.applyMdCapGainsSurtax
    }

    val scrollState = rememberScrollState()
    Column(modifier = modifier.fillMaxSize()) {
        ToolScreenHeader(title = "Tax Profile", onBack = onBack)

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Filing status, income, and residence are kept on your server, where only you can see them.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Filing status", style = MaterialTheme.typography.labelMedium)
                    TaxFilingStatus.entries.forEach { status ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            FilterChip(
                                selected = filingStatus == status,
                                onClick = { filingStatus = status },
                                label = { Text(filingStatusLabel(status)) },
                            )
                        }
                    }
                    OutlinedTextField(
                        value = incomeStr,
                        onValueChange = { incomeStr = it.filter { c -> c.isDigit() || c == '.' } },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("Taxable ordinary income (USD)") },
                        singleLine = true,
                    )
                    ExposedDropdownMenuBox(
                        expanded = stateExpanded,
                        onExpandedChange = { stateExpanded = it },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        TextField(
                            value = US_STATES.find { it.first == state }?.second ?: state.ifBlank { "Select state…" },
                            onValueChange = {},
                            readOnly = true,
                            label = { Text("State of residence") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = stateExpanded) },
                            modifier = Modifier.fillMaxWidth().menuAnchor(),
                            colors = ExposedDropdownMenuDefaults.outlinedTextFieldColors(),
                        )
                        DropdownMenu(
                            expanded = stateExpanded,
                            onDismissRequest = { stateExpanded = false },
                        ) {
                            US_STATES.forEach { (code, name) ->
                                DropdownMenuItem(
                                    text = { Text(name) },
                                    onClick = {
                                        state = code
                                        stateExpanded = false
                                    },
                                )
                            }
                        }
                    }
                }
            }

            if (state == "MD") {
                OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = applyMdSurtax, onCheckedChange = { applyMdSurtax = it })
                        Column {
                            Text("Apply MD 2% cap gains surtax", style = MaterialTheme.typography.bodyMedium)
                            Text(
                                "When federal AGI exceeds \$${MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD.toLong()}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            } else if (state.isNotBlank()) {
                OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Optional state/local rates", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        OutlinedTextField(
                            value = stateRateStr,
                            onValueChange = { stateRateStr = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("State cap gains rate (%)") },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = stateRateLabel,
                            onValueChange = { stateRateLabel = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("State rate label") },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = localRateStr,
                            onValueChange = { localRateStr = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Local cap gains rate (%)") },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = localRateLabel,
                            onValueChange = { localRateLabel = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Local rate label") },
                            singleLine = true,
                        )
                    }
                }
            }

            OutlinedTextField(
                value = rateNotes,
                onValueChange = { rateNotes = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Rate notes (optional)") },
            )

            error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            savedMessage?.let { Text(it, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall) }

            Button(
                onClick = {
                    error = null
                    savedMessage = null
                    if (state.isBlank()) {
                        error = "Select your state of residence."
                        return@Button
                    }
                    val stateRate = parseOptionalRateInput(stateRateStr)
                    val localRate = parseOptionalRateInput(localRateStr)
                    if (stateRateStr.isNotBlank() && stateRate == null) {
                        error = "State tax rate must be a number between 0 and 100."
                        return@Button
                    }
                    if (localRateStr.isNotBlank() && localRate == null) {
                        error = "Local tax rate must be a number between 0 and 100."
                        return@Button
                    }
                    val profile = normalizeTaxProfile(
                        filingStatus = filingStatus,
                        taxableOrdinaryIncomeUsd = incomeStr.toDoubleOrNull() ?: 0.0,
                        state = state,
                        stateCapGainsRatePct = stateRate,
                        stateRateLabel = stateRateLabel.ifBlank { null },
                        localCapGainsRatePct = localRate,
                        localRateLabel = localRateLabel.ifBlank { null },
                        rateNotes = rateNotes.ifBlank { null },
                        applyMdCapGainsSurtax = applyMdSurtax,
                    )
                    onSaveProfile(profile)
                    savedMessage = "Tax profile saved."
                },
                enabled = !saving,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (saving) "Saving…" else "Save profile")
            }

            Text(
                "NIIT threshold: ${niitThresholdLabel(filingStatus)}. Estimates only — consult a tax professional.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(32.dp))
        }
    }
}
