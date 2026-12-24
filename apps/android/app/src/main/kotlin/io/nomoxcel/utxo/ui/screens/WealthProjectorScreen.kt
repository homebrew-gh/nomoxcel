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
import androidx.compose.material3.Text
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
import io.nomoxcel.utxo.data.DcaFrequency
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.purchasesByGroupId
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.WEALTH_PRICE_MODEL_OPTIONS
import io.nomoxcel.utxo.data.WealthPriceModel
import io.nomoxcel.utxo.data.WealthProjectorResult
import io.nomoxcel.utxo.data.defaultCustomCagrPct
import io.nomoxcel.utxo.data.fundDisplayName
import io.nomoxcel.utxo.data.impliedPowerLawCagrPct
import io.nomoxcel.utxo.data.PowerLawBand
import io.nomoxcel.utxo.data.runWealthProjector
import io.nomoxcel.utxo.data.unspentUtxos
import io.nomoxcel.utxo.data.wealthScopeMetrics
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.ui.formatSatsString
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale

private val usdFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))
private val HORIZON_OPTIONS = listOf(10, 20, 30)

private fun formatUsd(value: Double): String = usdFormat.format(value)
private fun formatPercent(value: Double?): String =
    if (value == null || value.isNaN()) "—" else "${if (value >= 0) "+" else ""}${"%.1f".format(value)}%"

@Composable
fun WealthProjectorScreen(
    funds: List<Fund>,
    utxos: List<Utxo>,
    purchases: List<Purchase>,
    purchaseGroups: List<PurchaseGroup>,
    spends: List<Spend>,
    spotUsd: Double?,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var fundId by remember { mutableStateOf<String?>(null) }
    var horizonYears by remember { mutableStateOf(20) }
    var priceModel by remember { mutableStateOf(WealthPriceModel.PowerLawFloor) }
    var customCagrStr by remember { mutableStateOf("") }
    var dcaEnabled by remember { mutableStateOf(false) }
    var dcaUsdStr by remember { mutableStateOf("") }
    var dcaFrequency by remember { mutableStateOf(DcaFrequency.Monthly) }
    var result by remember { mutableStateOf<WealthProjectorResult?>(null) }
    var formError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(spotUsd) {
        if (spotUsd != null && customCagrStr.isEmpty()) {
            customCagrStr = "%.1f".format(defaultCustomCagrPct(spotUsd))
        }
    }

    val purchasesByGroup = remember(purchases, purchaseGroups) { purchasesByGroupId(purchases, purchaseGroups) }
    val heldUtxos = remember(utxos, spends) { unspentUtxos(utxos, spends) }
    val fundsWithUtxos = remember(funds, heldUtxos) {
        val ids = heldUtxos.mapNotNull { it.fundId?.trim() }.filter { it.isNotEmpty() }.toSet()
        funds.filter { it.id in ids }
    }
    val scopeLabel = if (fundId != null) fundDisplayName(fundId, funds) else "All unspent UTXOs"
    val scopePreview = remember(utxos, spends, purchasesByGroup, fundId, spotUsd) {
        if (spotUsd == null) null else wealthScopeMetrics(utxos, spends, purchasesByGroup, fundId, spotUsd)
    }

    val scrollState = rememberScrollState()
    Column(modifier = modifier.fillMaxSize()) {
        ToolScreenHeader(title = "Wealth Projector", onBack = onBack)

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            scopePreview?.takeIf { it.startingSats > 0 }?.let { preview ->
                OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                    Text(
                        "Starting stack: ${formatSatsString(preview.startingSats)} sats · ${formatUsd(preview.currentValueUsd)} at spot" +
                            preview.portfolioCagrPct?.let { " · Portfolio CAGR ${formatPercent(it)}" }.orEmpty(),
                        modifier = Modifier.padding(12.dp),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            } ?: OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                Text(
                    "Assign purchases to UTXOs and record unspent holdings to project from your stack.",
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            OutlinedCard(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.outlinedCardColors()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Scope", style = MaterialTheme.typography.labelMedium)
                    FilterChip(
                        selected = fundId == null,
                        onClick = { fundId = null },
                        label = { Text("All unspent UTXOs") },
                    )
                    fundsWithUtxos.forEach { fund ->
                        FilterChip(
                            selected = fundId == fund.id,
                            onClick = { fundId = fund.id },
                            label = { Text(fund.name) },
                        )
                    }

                    Text("Horizon", style = MaterialTheme.typography.labelMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        HORIZON_OPTIONS.forEach { years ->
                            FilterChip(
                                selected = horizonYears == years,
                                onClick = { horizonYears = years },
                                label = { Text("$years yr") },
                            )
                        }
                    }

                    Text("BTC USD growth model", style = MaterialTheme.typography.labelMedium)
                    WEALTH_PRICE_MODEL_OPTIONS.forEach { option ->
                        FilterChip(
                            selected = priceModel == option.value,
                            onClick = { priceModel = option.value },
                            label = { Text(option.label) },
                        )
                    }
                    Text(
                        WEALTH_PRICE_MODEL_OPTIONS.find { it.value == priceModel }?.description.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    if (priceModel == WealthPriceModel.CustomCagr) {
                        OutlinedTextField(
                            value = customCagrStr,
                            onValueChange = { customCagrStr = it.filter { c -> c.isDigit() || c == '.' || c == '-' } },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Custom annual BTC CAGR (%)") },
                            singleLine = true,
                        )
                    }

                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = dcaEnabled, onCheckedChange = { dcaEnabled = it })
                        Text("Include ongoing DCA")
                    }
                    if (dcaEnabled) {
                        OutlinedTextField(
                            value = dcaUsdStr,
                            onValueChange = { dcaUsdStr = it.filter { c -> c.isDigit() || c == '.' } },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Amount per period (USD)") },
                            singleLine = true,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(
                                selected = dcaFrequency == DcaFrequency.Monthly,
                                onClick = { dcaFrequency = DcaFrequency.Monthly },
                                label = { Text("Monthly") },
                            )
                            FilterChip(
                                selected = dcaFrequency == DcaFrequency.Weekly,
                                onClick = { dcaFrequency = DcaFrequency.Weekly },
                                label = { Text("Weekly") },
                            )
                        }
                    }

                    formError?.let {
                        Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }

                    Button(
                        onClick = {
                            formError = null
                            val spot = spotUsd
                            if (spot == null || spot <= 0) {
                                formError = "BTC spot price is unavailable."
                                return@Button
                            }
                            val metrics = wealthScopeMetrics(utxos, spends, purchasesByGroup, fundId, spot)
                            if (metrics.startingSats <= 0) {
                                formError = "No unspent sats in the selected scope."
                                return@Button
                            }
                            if (priceModel == WealthPriceModel.PortfolioCagr && metrics.portfolioCagrPct == null) {
                                formError = "Portfolio CAGR needs linked purchase history in this scope."
                                return@Button
                            }
                            val customCagr = customCagrStr.toDoubleOrNull() ?: 0.0
                            val dcaUsd = dcaUsdStr.toDoubleOrNull() ?: 0.0
                            if (dcaEnabled && dcaUsd <= 0) {
                                formError = "Enter a positive DCA amount or turn off DCA."
                                return@Button
                            }
                            val next = runWealthProjector(
                                scopeLabel = scopeLabel,
                                startingSats = metrics.startingSats,
                                spotUsd = spot,
                                horizonYears = horizonYears,
                                priceModel = priceModel,
                                customCagrPct = customCagr,
                                portfolioCagrPct = metrics.portfolioCagrPct,
                                portfolioCagrSpanDays = metrics.portfolioCagrSpanDays,
                                dcaUsdPerPeriod = dcaUsd,
                                dcaFrequency = dcaFrequency,
                                dcaEnabled = dcaEnabled,
                            )
                            if (next == null) {
                                formError = "Could not run projection with the current inputs."
                            } else {
                                result = next
                            }
                        },
                        enabled = spotUsd != null,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Project")
                    }
                }
            }

            result?.let { r -> WealthProjectorResults(r) }
            Spacer(Modifier.height(32.dp))
        }
    }
}

@Composable
private fun WealthProjectorResults(r: WealthProjectorResult) {
    val mono = LocalMonoTypography.current
    val showCorridor = r.priceModel == WealthPriceModel.PowerLawFloor ||
        r.priceModel == WealthPriceModel.PowerLawTrend ||
        r.priceModel == WealthPriceModel.PowerLawCeiling ||
        r.priceModel == WealthPriceModel.PortfolioCagr

    GlowCard {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Scope: ${r.scopeLabel}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
            Text(
                "${r.horizonYears}-year horizon · ${WEALTH_PRICE_MODEL_OPTIONS.find { it.value == r.priceModel }?.label}" +
                    r.impliedPriceCagrPct?.let { " · Implied price CAGR ${formatPercent(it)}" }.orEmpty(),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text("Ending stack", style = MaterialTheme.typography.labelMedium)
            Text(formatSatsString(r.endingSats) + " sats", style = mono.titleLarge)
            if (r.totalDcaInvestedUsd > 0) {
                Text("+ ${formatUsd(r.totalDcaInvestedUsd)} DCA invested", style = MaterialTheme.typography.bodySmall)
            }
            Text("Selected model value", style = MaterialTheme.typography.labelMedium)
            Text(formatUsd(r.endingValueUsdSelected), style = mono.titleLarge)
            if (showCorridor) {
                Text("Corridor at horizon", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                Text("Floor: ${formatUsd(r.endingValueUsdFloor)}", style = mono.bodySmall)
                Text("Trend: ${formatUsd(r.endingValueUsdTrend)}", style = mono.bodySmall)
                Text("Ceiling: ${formatUsd(r.endingValueUsdCeiling)}", style = mono.bodySmall)
            }
            Spacer(Modifier.height(8.dp))
            Text("Year-by-year", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            r.rows.forEach { row ->
                Text(
                    "${row.calendarYear}: ${formatSatsString(row.totalSats)} · ${formatUsd(row.valueUsdSelected)}" +
                        if (showCorridor) " (F ${formatUsd(row.valueUsdFloor)} / T ${formatUsd(row.valueUsdTrend)} / C ${formatUsd(row.valueUsdCeiling)})" else "",
                    style = mono.bodySmall,
                )
            }
        }
    }
}
