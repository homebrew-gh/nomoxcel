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
import io.nomoxcel.utxo.data.Utxo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.Instant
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
    fetchBtcHistory: suspend (minStartTimeMillis: Long) -> List<BtcUsdHistoryPoint>?,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    /**
     * The same price the top bar is showing, sourced from [io.nomoxcel.utxo.data.BtcPriceService]
     * (CoinGecko -> Binance -> on-disk cache). Used as the primary source on this screen so that
     * "tap top-bar price -> see price on detail page" is consistent. The freshly-fetched
     * [BitcoinNetworkStats.btcPriceUsd] from [BitcoinNetworkService] (single, un-cached
     * CoinGecko call) is only used as a fallback for users that opened this screen before any
     * top-bar price had loaded.
     */
    headerBtcPriceUsd: Double? = null,
) {
    val service = remember { BitcoinNetworkService() }
    var stats by remember { mutableStateOf<BitcoinNetworkStats?>(null) }
    var statsLoading by remember { mutableStateOf(true) }
    var statsError by remember { mutableStateOf<String?>(null) }
    var statsRefreshKey by remember { mutableStateOf(0) }

    val historyStartMs = remember(utxos, purchases) { globalUtxoHistoryStartMillis(utxos, purchases) }
    var priceHistoryLoading by remember { mutableStateOf(true) }
    var priceHistoryError by remember { mutableStateOf<String?>(null) }
    var priceHistory by remember { mutableStateOf<List<BtcUsdHistoryPoint>?>(null) }
    var showAthDaysSince by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(statsRefreshKey, headerBtcPriceUsd) {
        while (true) {
            val fetched = withContext(Dispatchers.IO) { service.fetchNetworkStats() }
            stats = fetched
            statsLoading = false
            statsError = networkStatsErrorMessage(fetched, headerBtcPriceUsd)
            delay(30_000)
        }
    }

    LaunchedEffect(historyStartMs) {
        priceHistoryLoading = true
        priceHistoryError = null
        priceHistory = null
        val h = withContext(Dispatchers.IO) { fetchBtcHistory(historyStartMs) }
        if (h.isNullOrEmpty()) {
            priceHistoryError = if (h == null) {
                "Could not load BTC price history. Try again later."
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

        val displayedPrice = headerBtcPriceUsd ?: stats?.btcPriceUsd
        val displayedSatsPerUsd = displayedPrice?.takeIf { it > 0 }?.let { 100_000_000.0 / it }
            ?: stats?.satsPerUsd
        val athDate = remember(stats?.btcAllTimeHighDate) { stats?.btcAllTimeHighDate?.let(::parseAthDate) }
        val athDaysSince = remember(athDate) {
            athDate?.let { ChronoUnit.DAYS.between(it, LocalDate.now(ZoneOffset.UTC)).coerceAtLeast(0) }
        }
        Text(
            text = displayedPrice?.let { "$${btcPriceFormat.format(it)}" } ?: "—",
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

        NetworkStatRow("Sats / USD", displayedSatsPerUsd?.let { String.format(Locale.US, "%,.0f", it) } ?: "—")
        NetworkStatRow("Market cap (USD)", stats?.marketCapUsdTrillions?.let { String.format(Locale.US, "%.2f T", it) } ?: "—")
        NetworkStatRow("All time high price", stats?.btcAllTimeHighUsd?.let { "$${btcPriceFormat.format(it)}" } ?: "—")
        NetworkStatRow(
            label = if (showAthDaysSince) "Days since ATH" else "All time high date",
            value = if (showAthDaysSince) {
                athDaysSince?.let { String.format(Locale.US, "%,d days", it) } ?: "—"
            } else {
                athDate?.format(athDateFormat) ?: "—"
            },
            onClick = athDate?.let { { showAthDaysSince = !showAthDaysSince } }
        )
        NetworkStatRow("Bitcoin in gold (oz/BTC)", stats?.btcPerGoldOz?.let { String.format(Locale.US, "%.4f", it) } ?: "—")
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
            text = "Spot price from cached and network data. Window starts from your oldest UTXO (received date, purchase group, or block height estimate), up to ~5 years back. Tap or drag the chart to inspect a date.",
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

private fun parseAthDate(raw: String): LocalDate? {
    runCatching { LocalDate.ofInstant(Instant.parse(raw), ZoneOffset.UTC) }.getOrNull()?.let { return it }
    return runCatching { LocalDate.parse(raw.take(10)) }.getOrNull()
}

private fun networkStatsErrorMessage(stats: BitcoinNetworkStats, headerBtcPriceUsd: Double?): String? {
    if (stats.hasOnChainData()) return null
    val hasPrice = headerBtcPriceUsd != null || stats.btcPriceUsd != null
    if (hasPrice) {
        return "On-chain stats (block height, fees, hashrate) could not be reached. " +
            "These come from the public internet (mempool.space / blockstream.info), not your Nostr relay. " +
            "If WireGuard sends all traffic through home, check that VPN clients can reach the public internet."
    }
    if (!stats.hasDisplayableData()) {
        return "Could not load network stats. These use public APIs (CoinGecko, mempool.space), " +
            "not your Start9 relay. If WireGuard routes all traffic through home, try split tunneling " +
            "or confirm VPN clients have outbound internet access."
    }
    return null
}
