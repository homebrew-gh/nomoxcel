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
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.SalesMetrics
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.SummaryFilter
import io.nomoxcel.utxo.data.SummaryMetrics
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.computeSales
import io.nomoxcel.utxo.data.computeSummary
import io.nomoxcel.utxo.data.filterableWallets
import io.nomoxcel.utxo.data.summarySelectionLabel
import io.nomoxcel.utxo.data.utxosHeldForCurrentSummary
import io.nomoxcel.utxo.ui.GlowCard
import io.nomoxcel.utxo.ui.SatsText
import io.nomoxcel.utxo.ui.byGroupId
import io.nomoxcel.utxo.ui.formatHoldPeriod
import io.nomoxcel.utxo.ui.formatSignedPercent
import io.nomoxcel.utxo.ui.theme.LocalMonoTypography
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale

/** Current is what is held now; All Time adds what was sold. */
private enum class SummaryScope { Current, AllTime }

/**
 * What is held, what it cost and what was sold, for the funds, wallets and year picked. The figures come
 * from SummaryMath, which the web app's arithmetic is held to as well.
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
    loaded: Boolean,
    onAddPurchase: () -> Unit,
    modifier: Modifier = Modifier
) {
    if (purchases.isEmpty() && utxos.isEmpty() && spends.isEmpty()) {
        Column(modifier.verticalScroll(rememberScrollState())) {
            if (loaded) EmptyScreen("Nothing here yet", "Add what you bought and what you paid, and this page shows what it's worth.", "Add a purchase", onAddPurchase) else NotHereYet()
        }
        return
    }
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

    val purchasesByGroupId = remember(purchases, purchaseGroups) { purchases.byGroupId(purchaseGroups) }
    val filter = SummaryFilter(selectedFundIds, selectedWalletIds, selectedYear)
    val heldUtxos = remember(utxos, spends) { utxosHeldForCurrentSummary(utxos, spends) }
    val metrics = remember(filter, heldUtxos, purchasesByGroupId, btcPriceUsd) { computeSummary(heldUtxos, purchasesByGroupId, filter, btcPriceUsd) }
    val sales = remember(filter, spends) { computeSales(spends, filter) }
    val chartStackSats = metrics.totalSats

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
                filterableWallets(wallets, heldUtxos).forEach { w ->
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

        key(selectedScope, selectedFundIds, selectedWalletIds, selectedYear) {
            val year = selectedYear
            if (year != null) {
                if (sales.sats > 0) {
                    SectionTitle("Spends in $year")
                    SalesCards(sales)
                    Spacer(modifier = Modifier.height(16.dp))
                }
                SectionTitle("Purchases in $year")
                HoldingCards("Sats still held", metrics, btcPriceUsd != null)
            } else {
                HoldingCards("Spendable sats", metrics, btcPriceUsd != null)
                MetricCardSats(label = "Network fees (sats)", value = metrics.networkFeesSats)
                if (selectedScope == SummaryScope.AllTime && sales.sats > 0) {
                    Spacer(modifier = Modifier.height(16.dp))
                    SectionTitle("All spends")
                    SalesCards(sales)
                }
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
private fun SectionTitle(text: String) = Text(
    text = text,
    style = MaterialTheme.typography.titleMedium,
    fontWeight = FontWeight.SemiBold,
    color = MaterialTheme.colorScheme.primary,
    modifier = Modifier.padding(vertical = 8.dp)
)

@Composable
private fun gainColor(value: Double): Color = if (value < 0) MaterialTheme.colorScheme.error else Color(0xFF2E7D32)

@Composable
private fun SalesCards(sales: SalesMetrics) {
    MetricCardSats(label = "Sats spent", value = sales.sats)
    MetricCard(label = "Cost basis of spends (USD)", value = formatUsd(sales.basisUsd))
    MetricCard(label = "P/L of spends (USD)", value = formatUsd(sales.profitUsd), valueColor = gainColor(sales.profitUsd))
    MetricCard(label = "Return % of spends", value = sales.returnPct?.let { formatPercent(it) } ?: "—", valueColor = sales.returnPct?.let { gainColor(it) })
}

@Composable
private fun HoldingCards(satsLabel: String, m: SummaryMetrics, hasPrice: Boolean) {
    MetricCardSats(label = satsLabel, value = m.totalSats)
    MetricCard(label = "Current value (USD)", value = m.currentValueUsd?.let { formatUsd(it) } ?: "—")
    MetricCard(label = "Invested (USD)", value = formatUsd(m.investedUsd))
    MetricCard(label = "Avg buy price ($/BTC)", value = m.avgUsdPerBtc?.let { formatUsd(it) } ?: "—")
    MetricCard(
        label = "Unrealized P/L",
        labelDetail = m.returnPct?.let { "${formatSignedPercent(it)} total return" },
        value = m.unrealizedPlUsd?.let { formatUsd(it) } ?: "—",
        detail = if (m.returnPct == null) "Mark-to-market vs purchase lots" else null,
        valueColor = m.unrealizedPlUsd?.let { gainColor(it) }
    )
    MetricCard(
        label = "Yearly return",
        value = formatSignedPercent(m.cagrPct),
        detail = when {
            m.cagrPct != null -> "Each purchase from its own day · first ${formatHoldPeriod(m.cagrSpanDays ?: 0.0)} ago"
            !hasPrice -> "BTC price unavailable"
            (m.cagrSpanDays ?: 365.0) < 365.0 -> "Shown a year after the first purchase"
            else -> "Needs purchases with dates"
        },
        valueColor = m.cagrPct?.let { gainColor(it) }
    )
}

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

private val usdFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))

private fun formatUsd(value: Double): String {
    val formatted = usdFormat.format(kotlin.math.abs(value))
    return if (value < 0) "-$$formatted" else "$$formatted"
}

private fun formatPercent(value: Double): String = "${usdFormat.format(value)}%"
