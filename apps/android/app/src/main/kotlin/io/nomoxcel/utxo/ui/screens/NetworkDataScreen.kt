package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.BitcoinNetworkService
import io.nomoxcel.utxo.data.BitcoinNetworkStats
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.coinsMinedBy
import io.nomoxcel.utxo.data.server.HighestPrice
import io.nomoxcel.utxo.data.Utxo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

private val btcPriceFormat = DecimalFormat("#,##0.00", DecimalFormatSymbols.getInstance(Locale.US))
private val athDateFormat = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)

@Composable
fun NetworkDataScreen(
    utxos: List<Utxo>,
    purchases: List<Purchase>,
    purchaseGroups: List<PurchaseGroup>,
    fetchBtcHistory: suspend (minStartTimeMillis: Long) -> List<BtcUsdHistoryPoint>?,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    /** The price in the top bar, which comes from the person's own server. */
    priceUsd: Double? = null,
    highest: suspend () -> HighestPrice? = { null },
) {
    val service = remember { BitcoinNetworkService() }
    var stats by remember { mutableStateOf<BitcoinNetworkStats?>(null) }
    var statsLoading by remember { mutableStateOf(true) }
    var statsError by remember { mutableStateOf<String?>(null) }
    var statsRefreshKey by remember { mutableStateOf(0) }

    val historyStartMs = remember(utxos, purchases, purchaseGroups) { chartHistoryStartMillis(SummaryChartFilterContext(null, emptySet(), emptySet(), purchases, utxos, emptyList(), purchaseGroups)) }
    var priceHistoryLoading by remember { mutableStateOf(true) }
    var priceHistoryError by remember { mutableStateOf<String?>(null) }
    var priceHistory by remember { mutableStateOf<List<BtcUsdHistoryPoint>?>(null) }
    var top by remember { mutableStateOf<HighestPrice?>(null) }
    LaunchedEffect(priceUsd) { top = highest() }
    var showAthDaysSince by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(statsRefreshKey) {
        while (true) {
            val fetched = withContext(Dispatchers.IO) { service.fetchNetworkStats() }
            stats = fetched
            statsLoading = false
            statsError = if (fetched.hasData()) null else "Block height, fees and hashrate could not be loaded. They come from mempool.space, so this phone needs the internet for them."
            delay(60_000)
        }
    }

    LaunchedEffect(historyStartMs) {
        priceHistoryLoading = true
        priceHistoryError = null
        priceHistory = null
        val h = withContext(Dispatchers.IO) { fetchBtcHistory(historyStartMs) }
        if (h.isNullOrEmpty()) {
            priceHistoryError = if (h == null) {
                "No price history on this phone yet. It comes from your server; try again when it can be reached."
            } else {
                "No price data returned."
            }
        } else {
            priceHistory = h
        }
        priceHistoryLoading = false
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(PaddingValues(16.dp))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "Network Stats",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary
            )
            androidx.compose.material3.TextButton(onClick = onDismiss) {
                Text("Close")
            }
        }
        Spacer(modifier = Modifier.height(16.dp))

        // Today can be higher than any whole day kept so far.
        val record = priceUsd?.takeIf { it > (top?.usd ?: 0.0) }?.let { HighestPrice(it, LocalDate.now(ZoneOffset.UTC)) } ?: top
        val athDaysSince = record?.let { ChronoUnit.DAYS.between(it.day, LocalDate.now(ZoneOffset.UTC)).coerceAtLeast(0) }
        Text(
            text = priceUsd?.let { "$${btcPriceFormat.format(it)}" } ?: "—",
            style = MaterialTheme.typography.headlineLarge,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(24.dp))

        if (statsLoading && stats == null) {
            CircularProgressIndicator(
                modifier = Modifier
                    .align(Alignment.CenterHorizontally)
                    .padding(vertical = 12.dp),
                color = MaterialTheme.colorScheme.primary,
                trackColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
            )
            Spacer(modifier = Modifier.height(12.dp))
        }
        if (statsError != null) {
            Text(
                text = statsError!!,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(bottom = 8.dp)
            )
            androidx.compose.material3.TextButton(
                onClick = {
                    statsLoading = true
                    statsError = null
                    statsRefreshKey++
                },
                modifier = Modifier.padding(bottom = 8.dp)
            ) {
                Text("Retry")
            }
        }

        NetworkStatRow("Sats / USD", priceUsd?.takeIf { it > 0 }?.let { 100_000_000.0 / it }?.let { String.format(Locale.US, "%,.0f", it) } ?: "—")
        NetworkStatRow("Market cap (USD)", stats?.blockHeight?.let { h -> priceUsd?.let { it * coinsMinedBy(h) / 1e12 } }?.let { String.format(Locale.US, "%.2f T", it) } ?: "—")
        NetworkStatRow("Highest daily price", record?.let { "$${btcPriceFormat.format(it.usd)}" } ?: "—")
        NetworkStatRow(
            label = if (showAthDaysSince) "Days since highest price" else "Date of highest price",
            value = if (showAthDaysSince) {
                athDaysSince?.let { String.format(Locale.US, "%,d days", it) } ?: "—"
            } else {
                record?.day?.format(athDateFormat) ?: "—"
            },
            onClick = record?.let { { showAthDaysSince = !showAthDaysSince } }
        )
        NetworkStatRow("Block height", stats?.blockHeight?.let { String.format(Locale.US, "%,d", it) } ?: "—")
        NetworkStatRow("Mempool tx count", stats?.mempoolTxCount?.let { String.format(Locale.US, "%,d", it) } ?: "—")
        NetworkStatRow("Fee (high priority)", stats?.feeHighPrioritySatsPerVb?.let { String.format(Locale.US, "%d sats/vB", it) } ?: "—")
        NetworkStatRow("Fee (low priority)", stats?.feeLowPrioritySatsPerVb?.let { String.format(Locale.US, "%d sats/vB", it) } ?: "—")
        NetworkStatRow(
            "Difficulty retarget",
            stats?.difficultyRetargetProgressPercent?.let {
                val heightPart = stats?.nextRetargetHeight?.let { h -> " · block ${String.format(Locale.US, "%,d", h)}" } ?: ""
                String.format(Locale.US, "%.1f%%%s", it, heightPart)
            } ?: "—"
        )
        NetworkStatRow("Mining hashrate", stats?.hashrateEhS?.let { String.format(Locale.US, "%.2f EH/s", it) } ?: "—")

        Spacer(modifier = Modifier.height(28.dp))
        Text(
            text = "BTC / USD history",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "Daily prices from your server, since your oldest coin was bought. Tap or drag the chart to inspect a date.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(14.dp))

        when {
            priceHistoryLoading -> {
                CircularProgressIndicator(
                    modifier = Modifier
                        .align(Alignment.CenterHorizontally)
                        .padding(vertical = 24.dp),
                    color = MaterialTheme.colorScheme.primary,
                    trackColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                )
            }
            priceHistoryError != null -> {
                Text(
                    text = priceHistoryError!!,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error
                )
            }
            priceHistory != null && priceHistory!!.size >= 2 -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                        .padding(horizontal = 12.dp, vertical = 10.dp)
                ) {
                    BtcSpotPriceChart(points = priceHistory!!)
                }
            }
            else -> {
                Text(
                    text = "Not enough data to draw the chart.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        Spacer(modifier = Modifier.height(16.dp))
    }
}

@Composable
private fun NetworkStatRow(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
            contentColor = MaterialTheme.colorScheme.onSurface
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                text = value,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}
