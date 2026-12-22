package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ShowChart
import androidx.compose.material3.FilterChip
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.spendMetricSlices
import io.nomoxcel.utxo.data.spendableSatsFromUtxos
import io.nomoxcel.utxo.data.utxosHeldForCurrentSummary
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.ui.SatsText
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import io.nomoxcel.utxo.data.filterUtxosForSummary
import io.nomoxcel.utxo.data.investedUsdFromSummarySlices
import io.nomoxcel.utxo.data.investedUsdFromUtxos
import io.nomoxcel.utxo.data.noUtxoScopeFilter
import io.nomoxcel.utxo.data.proportionalSummaryPurchaseSlices
import io.nomoxcel.utxo.data.purchasesFromSummarySlices
import io.nomoxcel.utxo.data.summarySelectionLabel
import io.nomoxcel.utxo.ui.formatHoldPeriod
import io.nomoxcel.utxo.ui.formatSignedPercent
import io.nomoxcel.utxo.ui.returnMetricsForPurchases
import io.nomoxcel.utxo.ui.byGroupId
import kotlin.math.roundToLong
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.text.NumberFormat
import java.util.Locale

/** Scope for summary: Current = unspent UTXOs only; All Time = all purchases ever. */
private enum class SummaryScope { Current, AllTime }

/**
 * Summary metrics per APPLICATION_DESIGN.md §3.
 * Total BTC (sats) = spendable balance (UTXO amount minus on-chain fees).
 * Network fees remain visible separately for tax. Year filter uses purchase totals for tax.
 */
@Composable
fun SummaryScreen(
    purchases: List<Purchase>,
    utxos: List<Utxo>,
    spends: List<Spend>,
    funds: List<Fund>,
    wallets: List<Wallet>,
    purchaseGroups: List<PurchaseGroup>,
    btcPriceUsd: Double?,
    fetchBtcHistory: suspend (minStartTimeMillis: Long) -> List<BtcUsdHistoryPoint>?,
    modifier: Modifier = Modifier
) {
    var selectedScope by remember { mutableStateOf(SummaryScope.Current) }
    var selectedFundIds by remember { mutableStateOf(setOf<String>()) }
    var selectedWalletIds by remember { mutableStateOf(setOf<String>()) }
    var selectedYear by remember { mutableStateOf<String?>(null) }
    var showFilters by remember { mutableStateOf(false) }
    var showValueChart by remember { mutableStateOf(false) }

    val availableYears = remember(purchases, utxos, spends) {
        val years = mutableSetOf<String>()
        purchases.forEach { p -> p.purchaseDate.take(4).takeIf { it.length == 4 }?.let { years.add(it) } }
        utxos.forEach { u -> u.receivedAt?.take(4)?.takeIf { it.length == 4 }?.let { years.add(it) } }
        spends.forEach { s -> s.spendDate?.take(4)?.takeIf { it.length == 4 }?.let { years.add(it) } }
        years.sortedDescending()
    }

    val chartStackSats = remember(
        selectedScope,
        selectedFundIds,
        selectedWalletIds,
        selectedYear,
        purchases,
        utxos,
        spends
    ) {
        summaryChartStackSats(
            selectedScope = selectedScope,
            selectedYear = selectedYear,
            selectedFundIds = selectedFundIds,
            selectedWalletIds = selectedWalletIds,
            purchases = purchases,
            utxos = utxos,
            spends = spends
        )
    }

    val chartFilterLabel = remember(
        selectedScope,
        selectedFundIds,
        selectedWalletIds,
        selectedYear,
        funds,
        wallets
    ) {
        summaryChartFilterLabel(
            selectedScope = selectedScope,
            selectedYear = selectedYear,
            selectedFundIds = selectedFundIds,
            selectedWalletIds = selectedWalletIds,
            funds = funds,
            wallets = wallets
        )
    }

    val chartFilterContext = remember(
        selectedYear,
        selectedFundIds,
        selectedWalletIds,
        purchases,
        utxos,
        spends,
        purchaseGroups,
    ) {
        SummaryChartFilterContext(
            selectedYear = selectedYear,
            selectedFundIds = selectedFundIds,
            selectedWalletIds = selectedWalletIds,
            purchases = purchases,
            utxos = utxos,
            spends = spends,
            purchaseGroups = purchaseGroups,
        )
    }

    val chartHistoryStartMs = remember(chartFilterContext) {
        chartHistoryStartMillis(chartFilterContext)
    }

    Box(modifier = modifier.fillMaxSize()) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(PaddingValues(16.dp))
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "Summary",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary
            )
            OutlinedButton(onClick = { showFilters = !showFilters }) {
                Text(if (showFilters) "Hide filters" else "Filter")
            }
        }
        if (showFilters) {
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = "Scope",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Row(
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                FilterChip(
                    selected = selectedScope == SummaryScope.Current,
                    onClick = { selectedScope = SummaryScope.Current },
                    label = { Text("Current") }
                )
                FilterChip(
                    selected = selectedScope == SummaryScope.AllTime,
                    onClick = { selectedScope = SummaryScope.AllTime },
                    label = { Text("All Time") }
                )
            }
            Text(
                text = "Fund",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Row(
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                FilterChip(
                    selected = selectedFundIds.isEmpty(),
                    onClick = { selectedFundIds = emptySet() },
                    label = { Text("All") }
                )
                funds.forEach { f ->
                    FilterChip(
                        selected = f.id in selectedFundIds,
                        onClick = {
                            selectedFundIds = toggleSummaryFilterSelection(selectedFundIds, f.id)
                        },
                        label = { Text(f.name) }
                    )
                }
            }
            Text(
                text = "Wallet",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Row(
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                FilterChip(
                    selected = selectedWalletIds.isEmpty(),
                    onClick = { selectedWalletIds = emptySet() },
                    label = { Text("All") }
                )
                wallets.forEach { w ->
                    FilterChip(
                        selected = w.id in selectedWalletIds,
                        onClick = {
                            selectedWalletIds = toggleSummaryFilterSelection(selectedWalletIds, w.id)
                        },
                        label = { Text(w.name) }
                    )
                }
            }
            if (wallets.isEmpty()) {
                Text(
                    text = "No wallets yet. Add wallets in Settings to filter by wallet.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Text(
                text = "Year",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Row(
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                FilterChip(
                    selected = selectedYear == null,
                    onClick = { selectedYear = null },
                    label = { Text("All") }
                )
                availableYears.forEach { y ->
                    FilterChip(
                        selected = selectedYear == y,
                        onClick = { selectedYear = y },
                        label = { Text(y) }
                    )
                }
            }
        }
        Spacer(modifier = Modifier.height(16.dp))

        // Precompute groupId → purchases once per `purchases` change. The spend P/L loop below
        // calls `spendMetricSlices` per spend and used to rebuild this filter inside the
        // `utxoCostBasisUsdTotal` helper for every spend disposal.
        val purchasesByGroupId = remember(purchases, purchaseGroups) { purchases.byGroupId(purchaseGroups) }

        key(selectedScope, selectedFundIds, selectedWalletIds, selectedYear) {
            val utxosForMetrics = filterUtxosForSummary(utxos, selectedFundIds, selectedWalletIds)
            val utxoById = utxosForMetrics.associateBy { it.id }
            val scopeFilterActive = !noUtxoScopeFilter(selectedFundIds, selectedWalletIds)
            val pricePerSat = btcPriceUsd?.let { it / 100_000_000.0 } ?: 0.0

            if (selectedYear != null) {
                val year = selectedYear!!
                val spendsInYear = spends.filter { s ->
                    s.spendDate?.startsWith(year) == true &&
                        (!scopeFilterActive || s.utxoIds.any { it in utxoById })
                }
                if (spendsInYear.isNotEmpty()) {
                    var satsSpentInYear = 0L
                    var costBasisSpends = 0.0
                    var proceedsSpends = 0.0
                    for (s in spendsInYear) {
                        val slices = spendMetricSlices(s, utxoById, purchasesByGroupId)
                        if (slices.isEmpty()) continue
                        val totalSatsSpend = s.totalSats
                        val netProceeds = s.totalSats * (s.sellPriceUsd / 100_000_000.0) - (s.saleFeesUsd ?: 0.0)
                        for (sl in slices) {
                            satsSpentInYear += sl.satsDisposed
                            costBasisSpends += sl.costBasisUsd
                            val share = if (totalSatsSpend > 0) sl.satsDisposed.toDouble() / totalSatsSpend else 0.0
                            proceedsSpends += netProceeds * share
                        }
                    }
                    val plSpends = proceedsSpends - costBasisSpends
                    val returnPctSpends = if (costBasisSpends > 0) (plSpends / costBasisSpends) * 100.0 else null
                    Text(
                        text = "Spends in $year",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(vertical = 8.dp)
                    )
                    MetricCardSats(label = "Sats spent", value = satsSpentInYear)
                    MetricCard(label = "Cost basis of spends (USD)", value = formatUsd(costBasisSpends))
                    MetricCard(
                        label = "P/L of spends (USD)",
                        value = formatUsd(plSpends),
                        valueColor = if (plSpends < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32)
                    )
                    MetricCard(
                        label = "Return % of spends",
                        value = returnPctSpends?.let { formatPercent(it) } ?: "—",
                        valueColor = returnPctSpends?.let { if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32) }
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                }
                // Year filter: purchase dollars from UTXO allocations in this year.
                val slicesFromYear = proportionalSummaryPurchaseSlices(utxosForMetrics, purchasesByGroupId)
                    .filter { it.purchase.purchaseDate.startsWith(year) }
                val purchasesFromYear = purchasesFromSummarySlices(slicesFromYear)
                val totalSatsBoughtYear = slicesFromYear.sumOf { it.receivedSats.roundToLong() }
                val totalUsdYear = investedUsdFromSummarySlices(slicesFromYear)
                val unspentCostBasisAvgPerBtc =
                    if (totalSatsBoughtYear > 0) totalUsdYear * 100_000_000.0 / totalSatsBoughtYear else 0.0
                val unspentCurrentValue = btcPriceUsd?.let { totalSatsBoughtYear * (it / 100_000_000.0) }
                val unspentPl = unspentCurrentValue?.let { it - totalUsdYear }
                val unspentReturnPct = when {
                    totalUsdYear <= 0 -> null
                    unspentPl != null -> (unspentPl / totalUsdYear) * 100.0
                    else -> null
                }
                val returnMetrics = returnMetricsForPurchases(
                    purchasesFromYear,
                    totalUsdYear,
                    unspentCurrentValue,
                )
                Text(
                    text = "Purchases in $year",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(vertical = 8.dp)
                )
                MetricCardSats(label = "Sats purchased", value = totalSatsBoughtYear)
                MetricCard(
                    label = "Current value (USD)",
                    value = unspentCurrentValue?.let { formatUsd(it) } ?: "—"
                )
                MetricCard(label = "Invested (USD)", value = formatUsd(totalUsdYear))
                MetricCard(label = "Avg buy price ($/BTC)", value = formatUsd(unspentCostBasisAvgPerBtc))
                MetricCard(
                    label = "Unrealized P/L",
                    labelDetail = unspentReturnPct?.let { "${formatSignedPercent(it)} total return" },
                    value = unspentPl?.let { formatUsd(it) } ?: "—",
                    detail = if (unspentReturnPct == null) "Mark-to-market vs purchase lots" else null,
                    valueColor = unspentPl?.let { if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32) }
                )
                MetricCard(
                    label = "CAGR",
                    value = formatSignedPercent(returnMetrics.cagrPct),
                    detail = returnMetrics.cagrSpanDays?.let {
                        "Since first purchase · ${formatHoldPeriod(it)}"
                    } ?: if (btcPriceUsd != null) "Purchase lots in active filter" else "BTC price unavailable",
                    valueColor = returnMetrics.cagrPct?.let {
                        if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32)
                    }
                )
            } else if (selectedScope == SummaryScope.Current) {
                val unspentUtxos = utxosHeldForCurrentSummary(utxosForMetrics, spends)
                val networkFeesSats = unspentUtxos.sumOf { it.feesSats ?: 0L }
                val spendableSats = spendableSatsFromUtxos(unspentUtxos)
                val scopedSlices = proportionalSummaryPurchaseSlices(unspentUtxos, purchasesByGroupId)
                val purchasesInScope = purchasesFromSummarySlices(scopedSlices)
                val investedUsd = investedUsdFromUtxos(unspentUtxos, purchasesByGroupId)
                val grossSatsHeld = unspentUtxos.sumOf { it.amountSats }
                val costBasisAvgPerBtc =
                    if (grossSatsHeld > 0) investedUsd * 100_000_000.0 / grossSatsHeld else 0.0
                val currentValueUsd = if (btcPriceUsd != null) spendableSats * pricePerSat else null
                val unrealizedPlUsd = currentValueUsd?.let { it - investedUsd }
                val returnPct = when {
                    investedUsd <= 0 -> null
                    unrealizedPlUsd != null -> (unrealizedPlUsd / investedUsd) * 100.0
                    else -> null
                }
                val returnMetrics = returnMetricsForPurchases(
                    purchasesInScope,
                    investedUsd,
                    currentValueUsd,
                )

                MetricCardSats(label = "Spendable sats", value = spendableSats)
                MetricCard(
                    label = "Current value (USD)",
                    value = currentValueUsd?.let { formatUsd(it) } ?: "—"
                )
                MetricCard(label = "Invested (USD)", value = formatUsd(investedUsd))
                MetricCard(label = "Avg buy price ($/BTC)", value = formatUsd(costBasisAvgPerBtc))
                MetricCard(
                    label = "Unrealized P/L",
                    labelDetail = returnPct?.let { "${formatSignedPercent(it)} total return" },
                    value = unrealizedPlUsd?.let { formatUsd(it) } ?: "—",
                    detail = if (returnPct == null) "Mark-to-market vs purchase lots" else null,
                    valueColor = unrealizedPlUsd?.let { if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32) }
                )
                MetricCard(
                    label = "CAGR",
                    value = formatSignedPercent(returnMetrics.cagrPct),
                    detail = returnMetrics.cagrSpanDays?.let {
                        "Since first purchase · ${formatHoldPeriod(it)}"
                    } ?: if (btcPriceUsd != null) "Purchase lots in active filter" else "BTC price unavailable",
                    valueColor = returnMetrics.cagrPct?.let {
                        if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32)
                    }
                )
                MetricCardSats(label = "Network fees (sats)", value = networkFeesSats)
            } else {
                val scopedSlices = proportionalSummaryPurchaseSlices(utxosForMetrics, purchasesByGroupId)
                val purchasesFiltered = purchasesFromSummarySlices(scopedSlices)
                val spendableSatsAllTime = spendableSatsFromUtxos(utxosForMetrics)
                val investedUsdAllTime = investedUsdFromUtxos(utxosForMetrics, purchasesByGroupId)
                val grossSatsHeldAllTime = utxosForMetrics.sumOf { it.amountSats }
                val costBasisAvgPerBtcAllTime =
                    if (grossSatsHeldAllTime > 0) investedUsdAllTime * 100_000_000.0 / grossSatsHeldAllTime else 0.0
                val satsSpent = if (scopeFilterActive) {
                    spends.filter { s -> s.utxoIds.any { it in utxoById } }.sumOf { it.totalSats }
                } else {
                    spends.sumOf { it.totalSats }
                }
                val networkFeesSatsAllTime = utxosForMetrics.sumOf { it.feesSats ?: 0L }
                val currentValueUsd = if (btcPriceUsd != null) spendableSatsAllTime * pricePerSat else null
                val unrealizedPlUsd = currentValueUsd?.let { it - investedUsdAllTime }
                val returnPct = when {
                    investedUsdAllTime <= 0 -> null
                    unrealizedPlUsd != null -> (unrealizedPlUsd / investedUsdAllTime) * 100.0
                    else -> null
                }
                val returnMetrics = returnMetricsForPurchases(
                    purchasesFiltered,
                    investedUsdAllTime,
                    currentValueUsd,
                )

                MetricCardSats(label = "Spendable sats", value = spendableSatsAllTime)
                MetricCard(
                    label = "Current value (USD)",
                    value = currentValueUsd?.let { formatUsd(it) } ?: "—"
                )
                MetricCard(label = "Invested (USD)", value = formatUsd(investedUsdAllTime))
                MetricCard(label = "Avg buy price ($/BTC)", value = formatUsd(costBasisAvgPerBtcAllTime))
                MetricCard(
                    label = "Unrealized P/L",
                    labelDetail = returnPct?.let { "${formatSignedPercent(it)} total return" },
                    value = unrealizedPlUsd?.let { formatUsd(it) } ?: "—",
                    detail = if (returnPct == null) "Mark-to-market vs purchase lots" else null,
                    valueColor = unrealizedPlUsd?.let { if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32) }
                )
                MetricCard(
                    label = "CAGR",
                    value = formatSignedPercent(returnMetrics.cagrPct),
                    detail = returnMetrics.cagrSpanDays?.let {
                        "Since first purchase · ${formatHoldPeriod(it)}"
                    } ?: if (btcPriceUsd != null) "Purchase lots in active filter" else "BTC price unavailable",
                    valueColor = returnMetrics.cagrPct?.let {
                        if (it < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32)
                    }
                )
                MetricCardSats(label = "Sats spent", value = satsSpent)
                MetricCardSats(label = "Network fees (sats)", value = networkFeesSatsAllTime)
            }
        }
    }

    if (chartStackSats > 0L) {
        SmallFloatingActionButton(
            onClick = { showValueChart = true },
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(16.dp),
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary
        ) {
            Icon(
                imageVector = Icons.Outlined.ShowChart,
                contentDescription = "Show stack value history chart"
            )
        }
    }

    if (showValueChart && chartStackSats > 0L) {
        SummaryValueChartDialog(
            constantStackSats = chartStackSats,
            filterSummary = chartFilterLabel,
            filterContext = chartFilterContext,
            chartHistoryStartMillis = chartHistoryStartMs,
            fetchBtcHistory = fetchBtcHistory,
            onDismiss = { showValueChart = false }
        )
    }
    }
}

/**
 * Sats used for the value chart: spendable sats for Current/All Time; purchase sats when a year is selected.
 */
private fun summaryChartStackSats(
    selectedScope: SummaryScope,
    selectedYear: String?,
    selectedFundIds: Set<String>,
    selectedWalletIds: Set<String>,
    purchases: List<Purchase>,
    utxos: List<Utxo>,
    spends: List<Spend>,
): Long {
    val utxosForMetrics = filterUtxosForSummary(utxos, selectedFundIds, selectedWalletIds)
    val scopeFilterActive = !noUtxoScopeFilter(selectedFundIds, selectedWalletIds)

    if (selectedYear != null) {
        val year = selectedYear
        val groupIdsInScope = utxosForMetrics.mapNotNull { it.groupId }.toSet()
        val purchasesFromYear = if (!scopeFilterActive) {
            purchases.filter { it.purchaseDate.startsWith(year) }
        } else {
            purchases.filter {
                it.groupId != null && it.groupId in groupIdsInScope && it.purchaseDate.startsWith(year)
            }
        }
        return purchasesFromYear.sumOf { it.btcAmountSats }
    }

    return when (selectedScope) {
        SummaryScope.Current -> {
            spendableSatsFromUtxos(utxosHeldForCurrentSummary(utxosForMetrics, spends))
        }
        SummaryScope.AllTime -> spendableSatsFromUtxos(utxosForMetrics)
    }
}

private fun summaryChartFilterLabel(
    selectedScope: SummaryScope,
    selectedYear: String?,
    selectedFundIds: Set<String>,
    selectedWalletIds: Set<String>,
    funds: List<Fund>,
    wallets: List<Wallet>,
): String {
    val fundNames = funds.associate { it.id to it.name }
    val walletNames = wallets.associate { it.id to it.name }
    val fundPart = summarySelectionLabel(selectedFundIds, fundNames, "All funds")
    val walletPart = summarySelectionLabel(selectedWalletIds, walletNames, "All wallets")
    val scopePart = when {
        selectedYear != null -> "Purchases in $selectedYear"
        selectedScope == SummaryScope.Current -> "Current (unspent)"
        else -> "All time"
    }
    return "$scopePart · $fundPart · $walletPart"
}

private fun toggleSummaryFilterSelection(current: Set<String>, id: String): Set<String> =
    if (id in current) current - id else current + id

@Composable
private fun MetricCard(
    label: String,
    value: String,
    labelDetail: String? = null,
    detail: String? = null,
    valueColor: Color? = null,
    modifier: Modifier = Modifier
) {
    // Animation removed: the cards live inside a `key(...)` block that recreates them on every
    // filter change, so the `LaunchedEffect(Unit){visible=true}` self-trigger replayed the
    // fade/slide animation on every filter toggle. Render directly instead.
    val mono = LocalMonoTypography.current
    GlowCard(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (labelDetail != null) {
                        Text(
                            text = labelDetail,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Text(
                    text = value,
                    style = mono.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = valueColor ?: MaterialTheme.colorScheme.primary
                )
            }
            if (detail != null) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun MetricCardSats(
    label: String,
    value: Long,
    modifier: Modifier = Modifier
) {
    GlowCard(modifier = modifier) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            SatsText(
                value = value,
                style = LocalMonoTypography.current.titleMedium,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}

private val integerFormat = NumberFormat.getIntegerInstance(Locale.US)
private val usdFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))

private fun formatInteger(value: Long): String = integerFormat.format(value)

private fun formatUsd(value: Double): String {
    val formatted = usdFormat.format(kotlin.math.abs(value))
    return if (value < 0) "-$$formatted" else "$$formatted"
}

private fun formatPercent(value: Double): String = "${usdFormat.format(value)}%"
