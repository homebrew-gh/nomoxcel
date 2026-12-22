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
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.SavingsGoal
import io.nomoxcel.utxo.data.SavingsGoalProgress
import io.nomoxcel.utxo.data.SavingsGoalScope
import io.nomoxcel.utxo.data.SavingsGoalTargetUnit
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.computeFundHoldingsBreakdown
import io.nomoxcel.utxo.data.computeSavingsGoalProgress
import io.nomoxcel.utxo.data.computeWalletHoldingsBreakdown
import io.nomoxcel.utxo.data.createSavingsGoal
import io.nomoxcel.utxo.data.spendableSatsFromUtxos
import io.nomoxcel.utxo.data.unspentUtxos
import io.nomoxcel.utxo.ui.formatSatsString
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale

private val usdFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))

private fun formatUsd(value: Double?): String =
    if (value == null) "—" else usdFormat.format(value)

private fun formatPct(value: Double?): String =
    if (value == null || value.isNaN()) "—" else "${minOf(999.0, value).let { "%.1f".format(it) }}%"

@Composable
fun SavingsGoalsScreen(
    funds: List<Fund>,
    wallets: List<Wallet>,
    utxos: List<Utxo>,
    spends: List<Spend>,
    savingsGoals: List<SavingsGoal>,
    spotUsd: Double?,
    saving: Boolean,
    onSaveGoals: (List<SavingsGoal>) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val heldUtxos = remember(utxos, spends) { unspentUtxos(utxos, spends) }
    val goalProgress = remember(savingsGoals, utxos, spends, spotUsd, funds, wallets) {
        savingsGoals.map { computeSavingsGoalProgress(it, utxos, spends, spotUsd, funds, wallets) }
    }
    val fundBreakdown = remember(utxos, spends, funds, spotUsd) {
        computeFundHoldingsBreakdown(utxos, spends, funds, spotUsd)
    }
    val walletBreakdown = remember(utxos, spends, wallets, spotUsd) {
        computeWalletHoldingsBreakdown(utxos, spends, wallets, spotUsd)
    }

    var name by remember { mutableStateOf("") }
    var scope by remember { mutableStateOf(SavingsGoalScope.Overall) }
    var fundId by remember { mutableStateOf("") }
    var walletId by remember { mutableStateOf("") }
    var targetUnit by remember { mutableStateOf(SavingsGoalTargetUnit.Usd) }
    var targetStr by remember { mutableStateOf("") }
    var formError by remember { mutableStateOf<String?>(null) }

    val fundsWithUtxos = remember(funds, heldUtxos) {
        val ids = heldUtxos.mapNotNull { it.fundId?.trim() }.filter { it.isNotEmpty() }.toSet()
        funds.filter { it.id in ids }
    }
    val walletsWithUtxos = remember(wallets, heldUtxos) {
        val ids = heldUtxos.mapNotNull { it.walletId?.trim() }.filter { it.isNotEmpty() }.toSet()
        wallets.filter { it.id in ids }
    }

    val scrollState = rememberScrollState()
    Column(modifier = modifier.fillMaxSize()) {
        ToolScreenHeader(title = "Savings Goals", onBack = onBack)

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp),
        ) {
            if (heldUtxos.isEmpty()) {
                Text(
                    "No unspent UTXOs. Import or assign UTXOs before tracking savings goals.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
                return@Column
            }

            val totalSats = spendableSatsFromUtxos(heldUtxos)
            OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                Column(Modifier.padding(12.dp)) {
                    Text("Total unspent", style = MaterialTheme.typography.labelMedium)
                    Text(formatSatsString(totalSats) + " sats", style = LocalMonoTypography.current.titleMedium)
                    if (spotUsd != null) {
                        Text(formatUsd(totalSats * (spotUsd / 100_000_000.0)), style = MaterialTheme.typography.bodySmall)
                    }
                    Text(
                        "${savingsGoals.size} goals · ${heldUtxos.size} UTXOs",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (goalProgress.isNotEmpty()) {
                Spacer(Modifier.height(16.dp))
                Text("Your goals", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                goalProgress.forEach { row ->
                    GoalProgressCard(
                        row = row,
                        saving = saving,
                        onDelete = { onSaveGoals(savingsGoals.filter { it.id != row.goal.id }) },
                    )
                    Spacer(Modifier.height(8.dp))
                }
            }

            Spacer(Modifier.height(16.dp))
            OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Add a goal", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("Goal name") },
                        singleLine = true,
                    )
                    Text("Scope", style = MaterialTheme.typography.labelMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = scope == SavingsGoalScope.Overall,
                            onClick = { scope = SavingsGoalScope.Overall },
                            label = { Text("Overall") },
                        )
                        FilterChip(
                            selected = scope == SavingsGoalScope.Fund,
                            onClick = { scope = SavingsGoalScope.Fund },
                            label = { Text("Fund") },
                        )
                        FilterChip(
                            selected = scope == SavingsGoalScope.Wallet,
                            onClick = { scope = SavingsGoalScope.Wallet },
                            label = { Text("Wallet") },
                        )
                    }
                    if (scope == SavingsGoalScope.Fund) {
                        Text("Fund", style = MaterialTheme.typography.labelMedium)
                        fundsWithUtxos.forEach { fund ->
                            FilterChip(
                                selected = fundId == fund.id,
                                onClick = { fundId = fund.id },
                                label = { Text(fund.name) },
                            )
                        }
                    }
                    if (scope == SavingsGoalScope.Wallet) {
                        Text("Wallet", style = MaterialTheme.typography.labelMedium)
                        walletsWithUtxos.forEach { wallet ->
                            FilterChip(
                                selected = walletId == wallet.id,
                                onClick = { walletId = wallet.id },
                                label = { Text(wallet.name) },
                            )
                        }
                    }
                    Text("Target unit", style = MaterialTheme.typography.labelMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = targetUnit == SavingsGoalTargetUnit.Usd,
                            onClick = { targetUnit = SavingsGoalTargetUnit.Usd },
                            label = { Text("USD") },
                        )
                        FilterChip(
                            selected = targetUnit == SavingsGoalTargetUnit.Btc,
                            onClick = { targetUnit = SavingsGoalTargetUnit.Btc },
                            label = { Text("BTC") },
                        )
                    }
                    OutlinedTextField(
                        value = targetStr,
                        onValueChange = { targetStr = it.filter { c -> c.isDigit() || c == '.' } },
                        modifier = Modifier.fillMaxWidth(),
                        label = {
                            Text(if (targetUnit == SavingsGoalTargetUnit.Usd) "Target (USD)" else "Target (BTC)")
                        },
                        singleLine = true,
                    )
                    formError?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    Button(
                        onClick = {
                            formError = null
                            val targetValue = targetStr.toDoubleOrNull()
                            if (name.isBlank()) formError = "Enter a goal name."
                            else if (targetValue == null || targetValue <= 0) formError = "Enter a valid target amount."
                            else if (scope == SavingsGoalScope.Fund && fundId.isBlank()) formError = "Select a fund."
                            else if (scope == SavingsGoalScope.Wallet && walletId.isBlank()) formError = "Select a wallet."
                            else {
                                val goal = createSavingsGoal(
                                    name = name,
                                    scope = scope,
                                    fundId = if (scope == SavingsGoalScope.Fund) fundId else null,
                                    walletId = if (scope == SavingsGoalScope.Wallet) walletId else null,
                                    targetUnit = targetUnit,
                                    targetValue = targetValue,
                                )
                                onSaveGoals(savingsGoals + goal)
                                name = ""
                                targetStr = ""
                            }
                        },
                        enabled = !saving,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(if (saving) "Saving…" else "Save goal")
                    }
                }
            }

            if (fundBreakdown.isNotEmpty() || walletBreakdown.isNotEmpty()) {
                Spacer(Modifier.height(16.dp))
                if (fundBreakdown.isNotEmpty()) {
                    HoldingsBreakdown(title = "By fund", rows = fundBreakdown)
                    Spacer(Modifier.height(12.dp))
                }
                if (walletBreakdown.isNotEmpty()) {
                    HoldingsBreakdown(title = "By wallet", rows = walletBreakdown)
                }
            }
            Spacer(Modifier.height(32.dp))
        }
    }
}

@Composable
private fun GoalProgressCard(row: SavingsGoalProgress, saving: Boolean, onDelete: () -> Unit) {
    val barPct = ((row.pctComplete ?: 0.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
    OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
        Column(Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top,
            ) {
                Column {
                    Text(row.goal.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    Text(
                        "${row.scopeLabel} · ${row.utxoCount} UTXO(s)",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TextButton(onClick = onDelete, enabled = !saving) { Text("Remove") }
            }
            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(formatPct(row.pctComplete), style = LocalMonoTypography.current.bodyMedium, fontWeight = FontWeight.SemiBold)
                Text(
                    "${if (row.goal.targetUnit == SavingsGoalTargetUnit.Usd) formatUsd(row.currentUsd) else formatSatsString(row.currentSats) + " sats"} / " +
                        if (row.goal.targetUnit == SavingsGoalTargetUnit.Usd) formatUsd(row.targetUsd) else "${row.goal.targetValue} BTC",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            LinearProgressIndicator(progress = { barPct }, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
            if (row.isComplete) {
                Text("Complete", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

@Composable
private fun HoldingsBreakdown(
    title: String,
    rows: List<io.nomoxcel.utxo.data.HoldingBreakdownRow>,
) {
    val maxSats = rows.maxOfOrNull { it.sats }?.coerceAtLeast(1L) ?: 1L
    OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
        Column(Modifier.padding(12.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            rows.forEach { row ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(row.label, style = MaterialTheme.typography.bodySmall)
                    Text(
                        "${formatSatsString(row.sats)}${row.usd?.let { " · ${formatUsd(it)}" } ?: ""}",
                        style = LocalMonoTypography.current.bodySmall,
                    )
                }
                LinearProgressIndicator(
                    progress = { row.sats.toFloat() / maxSats },
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                )
            }
        }
    }
}
