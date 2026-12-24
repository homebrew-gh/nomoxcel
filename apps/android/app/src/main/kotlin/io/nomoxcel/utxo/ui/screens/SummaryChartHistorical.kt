package io.nomoxcel.utxo.ui.screens

import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.filterUtxosForSummary
import io.nomoxcel.utxo.data.SummaryFilter
import io.nomoxcel.utxo.data.buildTaxLotsForUtxo
import io.nomoxcel.utxo.data.spendParts
import io.nomoxcel.utxo.ui.byGroupId
import io.nomoxcel.utxo.ui.approximateMainnetBlockInstant
import io.nomoxcel.utxo.ui.parseDateToInstant

/** How USD value over time is derived from BTC price samples. */
enum class SummaryChartValueMode {
    /** Same sats at every date × BTC/USD (what you hold now for this filter). */
    ConstantStack,
    /** What was held on each date × BTC/USD on it: see [buildScopedSatsEvents]. */
    HistoricalHoldings,
}

/**
 * Fund/wallet (and optional year for labels only). Historical replay always uses the full scoped timeline;
 * the year chip only changes the constant-stack total on Summary, not which events replay.
 */
data class SummaryChartFilterContext(
    val selectedYear: String?,
    val selectedFundIds: Set<String>,
    val selectedWalletIds: Set<String>,
    val purchases: List<Purchase>,
    val utxos: List<Utxo>,
    val spends: List<Spend>,
    val purchaseGroups: List<PurchaseGroup> = emptyList(),
)

data class ChartPlotPoint(
    val timestampMillis: Long,
    val usdValue: Double,
    /** Sats the curve represents at this time (constant mode = same every point). */
    val stackSatsAtTime: Long,
)

/**
 * Build plot points aligned to [prices], plus per-point sats for the scrubber.
 */
fun buildChartPlotPoints(
    prices: List<BtcUsdHistoryPoint>,
    mode: SummaryChartValueMode,
    constantStackSats: Long,
    ctx: SummaryChartFilterContext,
): List<ChartPlotPoint> {
    if (prices.isEmpty()) return emptyList()
    val sortedPrices = prices.sortedBy { it.timestampMillis }
    return when (mode) {
        SummaryChartValueMode.ConstantStack -> {
            sortedPrices.map { p ->
                val usd = constantStackSats * (p.priceUsdPerBtc / 100_000_000.0)
                ChartPlotPoint(p.timestampMillis, usd, constantStackSats)
            }
        }
        SummaryChartValueMode.HistoricalHoldings -> {
            val events = buildScopedSatsEvents(ctx)
            mergeEventsToPlot(sortedPrices, events)
        }
    }
}

private data class SatsEvent(val tMillis: Long, val deltaSats: Long)

/**
 * Sats arrive on the day each lot of them was bought, whichever coin they are in by now, and leave on the
 * day they were sold. A coin that was sold is known from its sale, so nothing is missing once it's gone.
 * A coin is in a fund or wallet by where it is now, or where it was when it was sold.
 */
private fun buildScopedSatsEvents(ctx: SummaryChartFilterContext): List<SatsEvent> {
    val purchasesByGroupId = ctx.purchases.byGroupId(ctx.purchaseGroups)
    val events = ArrayList<SatsEvent>()
    for (u in filterUtxosForSummary(ctx.utxos, ctx.selectedFundIds, ctx.selectedWalletIds)) {
        for (lot in buildTaxLotsForUtxo(u, purchasesByGroupId)) {
            val t = lot.acquiredAt ?: approximateMainnetBlockInstant(u.blockHeight) ?: continue
            events.add(SatsEvent(t.toEpochMilli(), lot.sats))
        }
    }
    val filter = SummaryFilter(ctx.selectedFundIds, ctx.selectedWalletIds)
    for (s in ctx.spends) {
        val sold = parseDateToInstant(s.spendDate)?.toEpochMilli() ?: continue
        for (part in spendParts(s)) {
            if (!part.isIn(filter)) continue
            for (lot in part.lots) {
                val bought = parseDateToInstant(lot.acquiredAt)?.toEpochMilli() ?: continue
                events.add(SatsEvent(minOf(bought, sold), lot.sats))
                events.add(SatsEvent(sold, -lot.sats))
            }
        }
    }
    return events.sortedBy { it.tMillis }
}

private fun mergeEventsToPlot(
    sortedPrices: List<BtcUsdHistoryPoint>,
    events: List<SatsEvent>,
): List<ChartPlotPoint> {
    var i = 0
    var balance = 0L
    val out = ArrayList<ChartPlotPoint>(sortedPrices.size)
    for (p in sortedPrices) {
        val t = p.timestampMillis
        while (i < events.size && events[i].tMillis <= t) {
            balance += events[i].deltaSats
            i++
        }
        val usd = balance * (p.priceUsdPerBtc / 100_000_000.0)
        out.add(ChartPlotPoint(t, usd, balance))
    }
    return out
}

/** The day before the first sats of a filter arrived, or five years ago when none have a date. */
fun chartHistoryStartMillis(ctx: SummaryChartFilterContext): Long =
    (buildScopedSatsEvents(ctx).firstOrNull()?.tMillis ?: (System.currentTimeMillis() - 5L * 365L * DAY_MILLIS)) - DAY_MILLIS

private const val DAY_MILLIS = 86_400_000L
