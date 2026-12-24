package io.nomoxcel.utxo.data

import io.nomoxcel.utxo.ui.CostFlow
import io.nomoxcel.utxo.ui.computeCagrPct
import kotlin.math.roundToLong

/** Which coins the Summary counts. An empty set means all of them. */
data class SummaryFilter(val fundIds: Set<String> = emptySet(), val walletIds: Set<String> = emptySet(), val year: String? = null) {
    val scoped get() = fundIds.isNotEmpty() || walletIds.isNotEmpty()
}

/** An archived wallet is out of the way unless it still holds something. */
fun filterableWallets(wallets: List<Wallet>, utxos: List<Utxo>): List<Wallet> = wallets.filter { w -> w.archivedAt == null || utxos.any { it.walletId == w.id } }

data class SummaryMetrics(
    val totalSats: Long,
    val investedUsd: Double,
    val avgUsdPerBtc: Double?,
    val purchaseCount: Int,
    val networkFeesSats: Long,
    val utxoCount: Int,
    val currentValueUsd: Double?,
    val cagrPct: Double?,
    val cagrSpanDays: Double?,
) {
    val unrealizedPlUsd: Double? get() = currentValueUsd?.let { it - investedUsd }
    val returnPct: Double? get() = unrealizedPlUsd?.takeIf { investedUsd > 0 }?.let { it / investedUsd * 100.0 }
}

/**
 * The Summary's figures for the coins given. With a year, only the part of them bought that year. This is
 * the web app's arithmetic, and both are held to `docs/vectors/summary.json` (rule N6).
 */
fun computeSummary(
    utxos: List<Utxo>,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
    filter: SummaryFilter,
    btcPriceUsd: Double?,
): SummaryMetrics {
    val coins = filterUtxosForSummary(utxos, filter.fundIds, filter.walletIds)
    val slices = proportionalSummaryPurchaseSlices(coins, purchasesByGroupId)
        .let { all -> if (filter.year == null) all else all.filter { it.purchase.purchaseDate.startsWith(filter.year) } }
    val sats = if (filter.year == null) spendableSatsFromUtxos(coins).toDouble() else slices.sumOf { it.receivedSats }
    val invested = if (filter.year == null) investedUsdFromUtxos(coins, purchasesByGroupId) else investedUsdFromSummarySlices(slices)
    val value = btcPriceUsd?.let { sats * (it / 100_000_000.0) }
    val flows = if (filter.year == null) {
        coins.flatMap { buildTaxLotsForUtxo(it, purchasesByGroupId) }.filter { it.basisUsd > 0 }.map { CostFlow(it.acquiredAt, it.basisUsd) }
    } else {
        slices.map { CostFlow(parseTaxDateToInstant(it.purchase.purchaseDate), investedUsdFromSummarySlices(listOf(it))) }
    }
    val (cagr, span) = computeCagrPct(value, flows)
    return SummaryMetrics(
        totalSats = sats.roundToLong(),
        investedUsd = invested,
        avgUsdPerBtc = if (sats > 0) invested / sats * 100_000_000.0 else null,
        purchaseCount = slices.size,
        networkFeesSats = if (filter.year == null) coins.sumOf { it.feesSats ?: 0L } else 0L,
        utxoCount = coins.size,
        currentValueUsd = value,
        cagrPct = cagr,
        cagrSpanDays = span,
    )
}

/** What was sold, of the coins a filter covers. */
data class SalesMetrics(val sats: Long, val basisUsd: Double, val proceedsUsd: Double) {
    val profitUsd get() = proceedsUsd - basisUsd
    val returnPct: Double? get() = if (basisUsd > 0) profitUsd / basisUsd * 100.0 else null
}

/** Sales in the filter's year, or in every year without one. A sale's fees are shared by the sats sold. */
fun computeSales(spends: List<Spend>, filter: SummaryFilter): SalesMetrics {
    var sats = 0L
    var basis = 0.0
    var proceeds = 0.0
    for (s in spends) {
        if (filter.year != null && s.spendDate?.startsWith(filter.year) != true) continue
        val net = s.totalSats * (s.sellPriceUsd / 100_000_000.0) - (s.saleFeesUsd ?: 0.0)
        val parts = spendParts(s)
        // A sale that names no coins still counts while nothing is filtered.
        if (parts.isEmpty() && !filter.scoped) { sats += s.totalSats; proceeds += net }
        for (p in parts) {
            if (!p.isIn(filter)) continue
            sats += p.sats
            basis += p.basisUsd
            if (s.totalSats > 0) proceeds += net * p.sats / s.totalSats
        }
    }
    return SalesMetrics(sats, basis, proceeds)
}
