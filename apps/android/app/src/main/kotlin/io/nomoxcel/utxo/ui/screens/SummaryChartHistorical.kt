package io.nomoxcel.utxo.ui.screens

import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.filterUtxosForSummary
import io.nomoxcel.utxo.data.noUtxoScopeFilter
import io.nomoxcel.utxo.data.spendChartSatsDelta
import io.nomoxcel.utxo.ui.byGroupId
import io.nomoxcel.utxo.ui.chartHistoryAcquisitionInstant
import io.nomoxcel.utxo.ui.parseDateToInstant

/** How USD value over time is derived from BTC price samples. */
enum class SummaryChartValueMode {
    /** Same sats at every date × BTC/USD (what you hold now for this filter). */
    ConstantStack,
    /**
     * Replay scoped UTXOs (add each output's sats on its acquisition time: received_at, purchase group date,
     * or block-height estimate) and spends touching scoped UTXOs (remove on spend date), then × BTC/USD.
     */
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
 * Each UTXO in fund/wallet scope adds its [Utxo.amountSats] at [chartHistoryAcquisitionInstant]
 * (earliest of received_at and linked purchase dates, else block-height estimate).
 * Spends that reference scoped UTXOs subtract those outputs on the spend date.
 * Fund/wallet filtering matches Summary metrics ([Utxo.fundId] / [Utxo.walletId]).
 *
 * Spent UTXOs removed from relay data won't subtract here — replay is best-effort from current UTXO list + spends.
 */
private fun buildScopedSatsEvents(ctx: SummaryChartFilterContext): List<SatsEvent> {
    val utxosForMetrics = filterUtxosForSummary(
        ctx.utxos,
        ctx.selectedFundIds,
        ctx.selectedWalletIds,
    )
    val utxoById = utxosForMetrics.associateBy { it.id }
    val purchasesByGroupId = ctx.purchases.byGroupId(ctx.purchaseGroups)

    val events = ArrayList<SatsEvent>(utxosForMetrics.size + ctx.spends.size)

    for (u in utxosForMetrics) {
        val t = chartHistoryAcquisitionInstant(u, purchasesByGroupId)?.toEpochMilli() ?: continue
        events.add(SatsEvent(t, u.amountSats))
    }

    for (s in ctx.spends) {
        val delta = spendChartSatsDelta(s, utxoById)
        if (delta <= 0L) continue
        val t = parseDateToInstant(s.spendDate)?.toEpochMilli() ?: continue
        events.add(SatsEvent(t, -delta))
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

/** Do not load price history before this instant (~5 years; wall-clock millis, no calendar edge cases). */
private fun chartHistoryFloorMillis(): Long =
    System.currentTimeMillis() - 5L * 365L * 86_400_000L

/**
 * Earliest time to load BTC/USD history for the active chart scope: min of scoped purchase dates,
 * [chartHistoryAcquisitionInstant] for each scoped UTXO (received_at vs linked purchases vs block height), and spend dates, minus one day.
 * Capped so we never request more than ~5 years of history. If nothing parses, falls back to that same floor.
 * UTXOs without received_at / purchase group still contribute via [chartHistoryAcquisitionInstant] (block height estimate).
 */
fun chartHistoryStartMillis(ctx: SummaryChartFilterContext): Long {
    return runCatching {
        val utxosForMetrics = filterUtxosForSummary(
            ctx.utxos,
            ctx.selectedFundIds,
            ctx.selectedWalletIds,
        )
        val noUtxoScopeFilter = noUtxoScopeFilter(ctx.selectedFundIds, ctx.selectedWalletIds)
        val groupIdsInScope = utxosForMetrics.mapNotNull { it.groupId }.toSet()
        val utxoById = utxosForMetrics.associateBy { it.id }
        val purchasesByGroupId = ctx.purchases.byGroupId(ctx.purchaseGroups)

        val purchasesScoped = if (noUtxoScopeFilter) {
            ctx.purchases
        } else {
            ctx.purchases.filter { it.groupId != null && it.groupId in groupIdsInScope }
        }

        var minT = Long.MAX_VALUE
        for (p in purchasesScoped) {
            parseDateToInstant(p.purchaseDate)?.toEpochMilli()?.let { t -> minT = minOf(minT, t) }
        }
        for (u in utxosForMetrics) {
            chartHistoryAcquisitionInstant(u, purchasesByGroupId)?.toEpochMilli()?.let { t -> minT = minOf(minT, t) }
        }
        for (s in ctx.spends) {
            val utxosInSpend = s.utxoIds.mapNotNull { utxoById[it] }
            if (utxosInSpend.isEmpty()) continue
            parseDateToInstant(s.spendDate)?.toEpochMilli()?.let { t -> minT = minOf(minT, t) }
        }
        val floor = chartHistoryFloorMillis()
        val raw = if (minT == Long.MAX_VALUE) {
            floor
        } else {
            minT - 86_400_000L
        }
        maxOf(raw, floor)
    }.getOrElse {
        chartHistoryFloorMillis()
    }
}

/** Global BTC/USD history start: oldest UTXO time among [utxos] (dates or block-height estimate), capped at ~5 years. */
fun globalUtxoHistoryStartMillis(
    utxos: List<Utxo>,
    purchases: List<Purchase>,
    purchaseGroups: List<PurchaseGroup> = emptyList(),
): Long {
    return runCatching {
        val purchasesByGroupId = purchases.byGroupId(purchaseGroups)
        var minT = Long.MAX_VALUE
        for (u in utxos) {
            chartHistoryAcquisitionInstant(u, purchasesByGroupId)?.toEpochMilli()?.let { t -> minT = minOf(minT, t) }
        }
        val floor = chartHistoryFloorMillis()
        val raw = if (minT == Long.MAX_VALUE) {
            floor
        } else {
            minT - 86_400_000L
        }
        maxOf(raw, floor)
    }.getOrElse {
        chartHistoryFloorMillis()
    }
}
