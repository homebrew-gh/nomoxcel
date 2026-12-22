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
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.StateTaxMethod
import io.nomoxcel.utxo.data.TaxImpactCalculatorResult
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.TaxTerm
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.formatRatePct
import io.nomoxcel.utxo.data.fundDisplayName
import io.nomoxcel.utxo.data.hasCustomTaxRates
import io.nomoxcel.utxo.data.hasMdStateBracketEstimate
import io.nomoxcel.utxo.data.isTaxProfileComplete
import io.nomoxcel.utxo.data.niitThresholdLabel
import io.nomoxcel.utxo.data.parseTaxDateToInstant
import io.nomoxcel.utxo.data.runTaxImpactCalculator
import io.nomoxcel.utxo.data.unspentUtxos
import io.nomoxcel.utxo.data.unspentUtxosInFund
import io.nomoxcel.utxo.data.usStateName
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.data.purchasesByGroupId
import io.nomoxcel.utxo.ui.formatSatsString
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

private enum class SourceMode { Fund, Custom }

private val usdFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))

private fun formatUsd(value: Double): String = usdFormat.format(
    if (value.isNaN() || value.isInfinite()) 0.0 else value.coerceAtLeast(0.0),
)

private fun effectiveRate(tax: Double, base: Double): String =
    if (base <= 0 || tax <= 0) "0%" else "${(tax / base * 100).toInt()}%"

@Composable
fun TaxImpactCalculatorScreen(
    funds: List<Fund>,
    utxos: List<Utxo>,
    purchases: List<Purchase>,
    purchaseGroups: List<PurchaseGroup>,
    spends: List<Spend>,
    taxProfile: TaxProfile?,
    defaultBtcPriceUsd: Double?,
    onOpenTaxProfile: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var saleDateStr by remember {
        mutableStateOf(LocalDate.now(ZoneOffset.UTC).format(DateTimeFormatter.ISO_LOCAL_DATE))
    }
    var sourceMode by remember { mutableStateOf(SourceMode.Fund) }
    var selectedFundId by remember { mutableStateOf<String?>(null) }
    var selectedUtxoIds by remember { mutableStateOf(setOf<String>()) }
    var amountSatsStr by remember { mutableStateOf("") }
    var priceUsdStr by remember { mutableStateOf(defaultBtcPriceUsd?.let { usdFormat.format(it) } ?: "") }
    var result by remember { mutableStateOf<TaxImpactCalculatorResult?>(null) }
    var formError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(defaultBtcPriceUsd) {
        if (defaultBtcPriceUsd != null && priceUsdStr.isEmpty()) {
            priceUsdStr = usdFormat.format(defaultBtcPriceUsd)
        }
    }

    val profileReady = isTaxProfileComplete(taxProfile)
    val purchasesByGroup = remember(purchases, purchaseGroups) { purchasesByGroupId(purchases, purchaseGroups) }
    val heldUtxos = remember(utxos, spends) { unspentUtxos(utxos, spends) }
    val fundsWithUtxos = remember(funds, heldUtxos) {
        val ids = heldUtxos.mapNotNull { it.fundId?.trim() }.filter { it.isNotEmpty() }.toSet()
        funds.filter { it.id in ids }
    }
    val activeFundId = selectedFundId ?: fundsWithUtxos.firstOrNull()?.id
    val poolUtxos = remember(sourceMode, activeFundId, selectedUtxoIds, utxos, spends) {
        when (sourceMode) {
            SourceMode.Fund -> if (activeFundId != null) unspentUtxosInFund(activeFundId, utxos, spends) else emptyList()
            SourceMode.Custom -> heldUtxos.filter { it.id in selectedUtxoIds }
        }
    }
    val maxPoolSats = poolUtxos.sumOf { it.amountSats }
    val utxosByFund = remember(heldUtxos) {
        heldUtxos.groupBy { it.fundId?.trim().orEmpty() }
    }

    val scrollState = rememberScrollState()
    Column(modifier = modifier.fillMaxSize()) {
        ToolScreenHeader(title = "Tax Impact Calculator", onBack = onBack)

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp),
        ) {
            if (!profileReady) {
                OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("Set up your Tax Profile first — filing status, income, and state sync to your relay.")
                        TextButton(onClick = onOpenTaxProfile) { Text("Open Tax Profile") }
                    }
                }
            } else {
                OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                    Column(Modifier.padding(12.dp)) {
                        Text(
                            "Using Tax Profile: ${taxProfile!!.filingStatus.let { if (it.name == "MarriedJoint") "Married filing jointly" else "Single" }} · ${usStateName(taxProfile.state)}",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        TextButton(onClick = onOpenTaxProfile) { Text("Edit profile") }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = saleDateStr,
                onValueChange = { saleDateStr = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Sale / disposal date") },
                singleLine = true,
            )

            Spacer(Modifier.height(12.dp))
            Text("Funding source", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = sourceMode == SourceMode.Fund,
                    onClick = { sourceMode = SourceMode.Fund },
                    label = { Text("Whole fund") },
                )
                FilterChip(
                    selected = sourceMode == SourceMode.Custom,
                    onClick = { sourceMode = SourceMode.Custom },
                    label = { Text("Pick UTXOs") },
                )
            }

            when (sourceMode) {
                SourceMode.Fund -> {
                    if (fundsWithUtxos.isEmpty()) {
                        Text("No funds with unspent UTXOs.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    } else {
                        fundsWithUtxos.forEach { fund ->
                            val fundSats = unspentUtxosInFund(fund.id, utxos, spends).sumOf { it.amountSats }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(
                                    selected = activeFundId == fund.id,
                                    onClick = { selectedFundId = fund.id },
                                )
                                Text(fund.name, modifier = Modifier.weight(1f))
                                Text(formatSatsString(fundSats), style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                SourceMode.Custom -> {
                    utxosByFund.forEach { (fundKey, fundUtxos) ->
                        val label = if (fundKey.isEmpty()) "Unassigned fund" else fundDisplayName(fundKey, funds)
                        Text(label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                        Row {
                            TextButton(onClick = { selectedUtxoIds = selectedUtxoIds + fundUtxos.map { it.id }.toSet() }) {
                                Text("Select all")
                            }
                            TextButton(onClick = {
                                val ids = fundUtxos.map { it.id }.toSet()
                                selectedUtxoIds = selectedUtxoIds - ids
                            }) { Text("Clear") }
                        }
                        fundUtxos.forEach { utxo ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(
                                    checked = utxo.id in selectedUtxoIds,
                                    onCheckedChange = { checked ->
                                        selectedUtxoIds = if (checked) selectedUtxoIds + utxo.id else selectedUtxoIds - utxo.id
                                    },
                                )
                                Text(
                                    utxo.label?.takeIf { it.isNotBlank() } ?: utxo.id.take(8) + "…",
                                    modifier = Modifier.weight(1f),
                                    style = MaterialTheme.typography.bodySmall,
                                )
                                Text(formatSatsString(utxo.amountSats), style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                    Text(
                        "${selectedUtxoIds.size} UTXO(s) · ${formatSatsString(maxPoolSats)} in pool",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            Spacer(Modifier.height(12.dp))
            OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                Column(Modifier.padding(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Amount to spend (sats)", style = MaterialTheme.typography.labelMedium)
                        TextButton(
                            onClick = { amountSatsStr = maxPoolSats.toString() },
                            enabled = maxPoolSats > 0,
                        ) { Text("All (${formatSatsString(maxPoolSats)})") }
                    }
                    OutlinedTextField(
                        value = amountSatsStr,
                        onValueChange = { amountSatsStr = it.filter { c -> c.isDigit() } },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text("Hypothetical BTC price (USD)", style = MaterialTheme.typography.labelMedium)
                        defaultBtcPriceUsd?.let { spot ->
                            TextButton(onClick = { priceUsdStr = usdFormat.format(spot) }) {
                                Text("Use spot")
                            }
                        }
                    }
                    OutlinedTextField(
                        value = priceUsdStr,
                        onValueChange = { priceUsdStr = it.filter { c -> c.isDigit() || c == '.' } },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                }
            }

            formError?.let {
                Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }

            Spacer(Modifier.height(12.dp))
            Button(
                onClick = {
                    formError = null
                    val profile = taxProfile
                    if (profile == null || !profileReady) {
                        formError = "Set up your Tax Profile before calculating."
                        return@Button
                    }
                    val requestedSats = amountSatsStr.toLongOrNull()
                    val price = priceUsdStr.replace(",", "").toDoubleOrNull()
                    val saleDate = parseTaxDateToInstant(saleDateStr)
                    if (requestedSats == null || requestedSats <= 0) {
                        formError = "Enter a positive amount in sats."
                        return@Button
                    }
                    if (price == null || price <= 0) {
                        formError = "Enter a positive BTC price in USD."
                        return@Button
                    }
                    if (saleDate == null) {
                        formError = "Enter a valid sale date (YYYY-MM-DD)."
                        return@Button
                    }
                    if (sourceMode == SourceMode.Fund && activeFundId == null) {
                        formError = "Choose a fund with unspent UTXOs."
                        return@Button
                    }
                    if (sourceMode == SourceMode.Custom && selectedUtxoIds.isEmpty()) {
                        formError = "Select at least one UTXO."
                        return@Button
                    }
                    val sourceLabel = when (sourceMode) {
                        SourceMode.Fund -> fundDisplayName(activeFundId, funds)
                        SourceMode.Custom -> "${selectedUtxoIds.size} UTXO(s)"
                    }
                    result = runTaxImpactCalculator(
                        poolUtxos = poolUtxos,
                        requestedSats = requestedSats,
                        pricePerBtcUsd = price,
                        saleDate = saleDate,
                        saleDateLabel = saleDateStr,
                        purchasesByGroupId = purchasesByGroup,
                        taxProfile = profile,
                        sourceLabel = sourceLabel,
                    ) ?: run {
                        formError = "Could not run the calculator with the current inputs."
                        null
                    }
                },
                enabled = profileReady,
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Calculate") }

            result?.let { r -> TaxImpactResults(r) }
            Spacer(Modifier.height(32.dp))
        }
    }
}

@Composable
private fun TaxImpactResults(r: TaxImpactCalculatorResult) {
    val mono = LocalMonoTypography.current
    val te = r.taxEstimate
    val netAfterTax = r.totalProceedsUsd - kotlin.math.abs(te.totalTax)
    val showMdSurtaxRow = r.stateLabel == "MD" && r.applyMdCapGainsSurtax

    Spacer(Modifier.height(16.dp))
    Text(
        "Estimates only. Federal uses 2026 brackets. Consult a tax professional.",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    GlowCard {
        Column(Modifier.padding(16.dp)) {
            Text("Funding source: ${r.sourceLabel}", color = MaterialTheme.colorScheme.primary)
            Text("Filing: ${r.filingStatusLabel} · Sale date: ${r.saleDate}", style = MaterialTheme.typography.bodySmall)
            if (r.totalSelectedSats < r.requestedSats) {
                Text(
                    "Insufficient UTXOs. Only ${formatSatsString(r.totalSelectedSats)} available.",
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (r.containsFallbackEstimates) {
                Text(
                    "Some sats use fallback UTXO-level basis/date.",
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Spacer(Modifier.height(8.dp))
            Text("Total sale (gross proceeds)", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            Text(formatUsd(r.totalProceedsUsd), style = mono.titleLarge)
            Spacer(Modifier.height(12.dp))
            Text("Tax breakdown", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            Text("Federal (LTCG) (${effectiveRate(te.federalLtcgTax, r.taxableLongTermUsd)}): ${formatUsd(te.federalLtcgTax)}", style = mono.bodyMedium)
            Text("Federal (STCG) (${effectiveRate(te.federalStcgTax, r.taxableShortTermUsd)}): ${formatUsd(te.federalStcgTax)}", style = mono.bodyMedium)
            Text("Federal (NIIT) (3.8%): ${formatUsd(te.niit)}", style = mono.bodyMedium)
            if (showMdSurtaxRow) {
                Text("MD cap gains surtax (2%): ${formatUsd(te.mdCapGainsSurtax)}", style = mono.bodyMedium)
            }
            if (te.stateTax > 0 || te.stateTaxMethod == StateTaxMethod.MdBrackets) {
                Text("${te.stateRateLabel}: ${formatUsd(te.stateTax)}", style = mono.bodyMedium)
            }
            te.localRatePct?.let {
                Text("${te.localRateLabel ?: "Local"} ($it%): ${formatUsd(te.localTax)}", style = mono.bodyMedium)
            }
            Text("Total estimated tax: ${formatUsd(kotlin.math.abs(te.totalTax))}", style = mono.bodyMedium, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(12.dp))
            Text("Net after taxes (spendable)", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            Text(formatUsd(netAfterTax), style = mono.titleLarge)
            Spacer(Modifier.height(12.dp))
            Text("Selected UTXOs (tax-advantageous order)", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            r.selectedUtxos.forEach { row ->
                val label = row.utxo.label?.takeIf { it.isNotBlank() } ?: row.utxo.id.take(8) + "…"
                Text("$label · ${formatSatsString(row.usedSats)} · ${row.termLabel}", style = mono.bodySmall)
                val gainSign = if (row.gainUsd >= 0) "+" else "-"
                Text("Basis: ${formatUsd(row.costBasisPerBtcUsd)}/BTC · $gainSign${formatUsd(kotlin.math.abs(row.gainUsd))}", style = mono.bodySmall)
            }
        }
    }
}
