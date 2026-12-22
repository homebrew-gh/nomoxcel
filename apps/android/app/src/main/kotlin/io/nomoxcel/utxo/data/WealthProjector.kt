package io.nomoxcel.utxo.data

import io.nomoxcel.utxo.ui.computeCagrPct

private const val MS_PER_DAY = 86_400_000L
private const val DAYS_PER_YEAR = 365.25
private const val SATS_PER_BTC = 100_000_000.0

enum class WealthPriceModel {
    PowerLawFloor,
    PowerLawTrend,
    PowerLawCeiling,
    CustomCagr,
    PortfolioCagr,
}

enum class DcaFrequency { Monthly, Weekly }

data class WealthPriceModelOption(
    val value: WealthPriceModel,
    val label: String,
    val description: String,
)

val WEALTH_PRICE_MODEL_OPTIONS = listOf(
    WealthPriceModelOption(
        WealthPriceModel.PowerLawFloor,
        "Power law — conservative floor",
        "Default. Lower corridor band for long-run BTC USD path.",
    ),
    WealthPriceModelOption(
        WealthPriceModel.PowerLawTrend,
        "Power law — trend",
        "Median log-log fit through historical daily closes.",
    ),
    WealthPriceModelOption(
        WealthPriceModel.PowerLawCeiling,
        "Power law — optimistic ceiling",
        "Upper corridor band; past cycle peaks have touched here.",
    ),
    WealthPriceModelOption(
        WealthPriceModel.CustomCagr,
        "Custom BTC CAGR",
        "Constant annual USD appreciation rate you choose.",
    ),
    WealthPriceModelOption(
        WealthPriceModel.PortfolioCagr,
        "Your portfolio CAGR",
        "Values your stack at your historical CAGR. Ongoing DCA buys use the conservative power-law floor price.",
    ),
)

data class WealthProjectorYearRow(
    val yearOffset: Int,
    val calendarYear: Int,
    val totalSats: Long,
    val cumulativeDcaUsd: Double,
    val priceUsdFloor: Double,
    val priceUsdTrend: Double,
    val priceUsdCeiling: Double,
    val valueUsdFloor: Double,
    val valueUsdTrend: Double,
    val valueUsdCeiling: Double,
    val priceUsdSelected: Double,
    val valueUsdSelected: Double,
)

data class WealthProjectorResult(
    val scopeLabel: String,
    val startingSats: Long,
    val startingValueUsd: Double,
    val spotUsd: Double,
    val horizonYears: Int,
    val priceModel: WealthPriceModel,
    val customCagrPct: Double?,
    val portfolioCagrPct: Double?,
    val portfolioCagrSpanDays: Double?,
    val dcaUsdPerPeriod: Double,
    val dcaFrequency: DcaFrequency,
    val totalDcaInvestedUsd: Double,
    val endingSats: Long,
    val impliedPriceCagrPct: Double?,
    val endingPriceUsdSelected: Double,
    val endingValueUsdSelected: Double,
    val endingValueUsdFloor: Double,
    val endingValueUsdTrend: Double,
    val endingValueUsdCeiling: Double,
    val rows: List<WealthProjectorYearRow>,
)

private fun powerLawBandForModel(model: WealthPriceModel): PowerLawBand = when (model) {
    WealthPriceModel.PowerLawCeiling -> PowerLawBand.Ceiling
    WealthPriceModel.PowerLawTrend -> PowerLawBand.Trend
    else -> PowerLawBand.Floor
}

private fun valuationPriceUsd(
    atMs: Long,
    model: WealthPriceModel,
    spotUsd: Double,
    startMs: Long,
    customCagrPct: Double,
    portfolioCagrPct: Double?,
): Double = when (model) {
    WealthPriceModel.PowerLawFloor -> powerLawBandPriceUsd(atMs, PowerLawBand.Floor)
    WealthPriceModel.PowerLawTrend -> powerLawBandPriceUsd(atMs, PowerLawBand.Trend)
    WealthPriceModel.PowerLawCeiling -> powerLawBandPriceUsd(atMs, PowerLawBand.Ceiling)
    WealthPriceModel.CustomCagr -> cagrProjectedPriceUsd(spotUsd, startMs, atMs, customCagrPct)
    WealthPriceModel.PortfolioCagr -> {
        val cagr = portfolioCagrPct ?: return spotUsd
        cagrProjectedPriceUsd(spotUsd, startMs, atMs, cagr)
    }
}

private fun dcaPurchasePriceUsd(
    atMs: Long,
    model: WealthPriceModel,
    spotUsd: Double,
    startMs: Long,
    customCagrPct: Double,
): Double = when (model) {
    WealthPriceModel.PowerLawFloor,
    WealthPriceModel.PowerLawTrend,
    WealthPriceModel.PowerLawCeiling,
    WealthPriceModel.CustomCagr,
    -> valuationPriceUsd(atMs, model, spotUsd, startMs, customCagrPct, null)
    WealthPriceModel.PortfolioCagr -> powerLawBandPriceUsd(atMs, PowerLawBand.Floor)
}

private fun dcaIntervalMs(frequency: DcaFrequency): Long = when (frequency) {
    DcaFrequency.Weekly -> 7 * MS_PER_DAY
    DcaFrequency.Monthly -> ((365.25 / 12) * MS_PER_DAY).toLong()
}

private fun buildRow(
    atMs: Long,
    yearOffset: Int,
    sats: Long,
    cumulativeDcaUsd: Double,
    priceModel: WealthPriceModel,
    spotUsd: Double,
    startMs: Long,
    customCagrPct: Double,
    portfolioCagrPct: Double?,
): WealthProjectorYearRow {
    val priceFloor = powerLawBandPriceUsd(atMs, PowerLawBand.Floor)
    val priceTrend = powerLawBandPriceUsd(atMs, PowerLawBand.Trend)
    val priceCeiling = powerLawBandPriceUsd(atMs, PowerLawBand.Ceiling)
    val priceSelected = valuationPriceUsd(atMs, priceModel, spotUsd, startMs, customCagrPct, portfolioCagrPct)
    val btc = sats / SATS_PER_BTC
    return WealthProjectorYearRow(
        yearOffset = yearOffset,
        calendarYear = formatProjectionYear(atMs),
        totalSats = sats,
        cumulativeDcaUsd = cumulativeDcaUsd,
        priceUsdFloor = priceFloor,
        priceUsdTrend = priceTrend,
        priceUsdCeiling = priceCeiling,
        valueUsdFloor = btc * priceFloor,
        valueUsdTrend = btc * priceTrend,
        valueUsdCeiling = btc * priceCeiling,
        priceUsdSelected = priceSelected,
        valueUsdSelected = btc * priceSelected,
    )
}

fun runWealthProjector(
    scopeLabel: String,
    startingSats: Long,
    spotUsd: Double,
    horizonYears: Int,
    priceModel: WealthPriceModel,
    customCagrPct: Double,
    portfolioCagrPct: Double?,
    portfolioCagrSpanDays: Double?,
    dcaUsdPerPeriod: Double,
    dcaFrequency: DcaFrequency,
    dcaEnabled: Boolean,
    asOfMs: Long = System.currentTimeMillis(),
): WealthProjectorResult? {
    if (startingSats <= 0 || spotUsd <= 0 || horizonYears <= 0) return null
    if (priceModel == WealthPriceModel.PortfolioCagr && portfolioCagrPct == null) return null

    val startMs = asOfMs
    val endMs = startMs + (horizonYears * DAYS_PER_YEAR * MS_PER_DAY).toLong()
    val startingValueUsd = (startingSats / SATS_PER_BTC) * spotUsd

    var sats = startingSats
    var cumulativeDcaUsd = 0.0
    val rows = mutableListOf(
        buildRow(startMs, 0, sats, cumulativeDcaUsd, priceModel, spotUsd, startMs, customCagrPct, portfolioCagrPct),
    )

    var nextDcaMs = if (dcaEnabled && dcaUsdPerPeriod > 0) startMs + dcaIntervalMs(dcaFrequency) else Long.MAX_VALUE
    var nextSnapshotMs = addMonthsUtc(startMs, 12)

    var dayMs = startMs + MS_PER_DAY
    while (dayMs <= endMs) {
        while (nextDcaMs <= dayMs && nextDcaMs <= endMs) {
            val buyPrice = dcaPurchasePriceUsd(nextDcaMs, priceModel, spotUsd, startMs, customCagrPct)
            if (buyPrice > 0) {
                sats += ((dcaUsdPerPeriod / buyPrice) * SATS_PER_BTC).toLong()
                cumulativeDcaUsd += dcaUsdPerPeriod
            }
            nextDcaMs += dcaIntervalMs(dcaFrequency)
        }

        if (dayMs >= nextSnapshotMs || dayMs + MS_PER_DAY > endMs) {
            val yearOffset = maxOf(
                1,
                kotlin.math.round((dayMs - startMs).toDouble() / (DAYS_PER_YEAR * MS_PER_DAY)).toInt(),
            )
            rows.add(
                buildRow(
                    minOf(dayMs, endMs),
                    yearOffset,
                    sats,
                    cumulativeDcaUsd,
                    priceModel,
                    spotUsd,
                    startMs,
                    customCagrPct,
                    portfolioCagrPct,
                ),
            )
            nextSnapshotMs = addMonthsUtc(nextSnapshotMs, 12)
        }
        dayMs += MS_PER_DAY
    }

    val lastRow = rows.last()
    val endingPriceSelected = valuationPriceUsd(endMs, priceModel, spotUsd, startMs, customCagrPct, portfolioCagrPct)

    val impliedPriceCagrPct = when (priceModel) {
        WealthPriceModel.PowerLawFloor,
        WealthPriceModel.PowerLawTrend,
        WealthPriceModel.PowerLawCeiling,
        -> impliedPowerLawCagrPct(startMs, endMs, powerLawBandForModel(priceModel))
        WealthPriceModel.CustomCagr -> customCagrPct
        WealthPriceModel.PortfolioCagr -> portfolioCagrPct
    }

    return WealthProjectorResult(
        scopeLabel = scopeLabel,
        startingSats = startingSats,
        startingValueUsd = startingValueUsd,
        spotUsd = spotUsd,
        horizonYears = horizonYears,
        priceModel = priceModel,
        customCagrPct = if (priceModel == WealthPriceModel.CustomCagr) customCagrPct else null,
        portfolioCagrPct = portfolioCagrPct,
        portfolioCagrSpanDays = portfolioCagrSpanDays,
        dcaUsdPerPeriod = dcaUsdPerPeriod,
        dcaFrequency = dcaFrequency,
        totalDcaInvestedUsd = cumulativeDcaUsd,
        endingSats = sats,
        impliedPriceCagrPct = impliedPriceCagrPct,
        endingPriceUsdSelected = endingPriceSelected,
        endingValueUsdSelected = lastRow.valueUsdSelected,
        endingValueUsdFloor = lastRow.valueUsdFloor,
        endingValueUsdTrend = lastRow.valueUsdTrend,
        endingValueUsdCeiling = lastRow.valueUsdCeiling,
        rows = dedupeProjectorRows(rows),
    )
}

private fun dedupeProjectorRows(rows: List<WealthProjectorYearRow>): List<WealthProjectorYearRow> {
    val byYear = linkedMapOf<Int, WealthProjectorYearRow>()
    for (row in rows) byYear[row.calendarYear] = row
    return byYear.values.toList()
}

fun defaultCustomCagrPct(spotUsd: Double, asOfMs: Long = System.currentTimeMillis()): Double {
    val endMs = asOfMs + (10 * DAYS_PER_YEAR * MS_PER_DAY).toLong()
    return impliedPowerLawCagrPct(asOfMs, endMs, PowerLawBand.Floor) ?: 14.0
}

data class WealthScopeMetrics(
    val startingSats: Long,
    val investedUsd: Double,
    val currentValueUsd: Double,
    val portfolioCagrPct: Double?,
    val portfolioCagrSpanDays: Double?,
)

fun wealthScopeMetrics(
    utxos: List<Utxo>,
    spends: List<Spend>,
    purchases: List<Purchase>,
    fundId: String?,
    spotUsd: Double,
): WealthScopeMetrics {
    val pool = if (fundId != null) unspentUtxosInFund(fundId, utxos, spends) else unspentUtxos(utxos, spends)
    val startingSats = spendableSatsFromUtxos(pool)
    val groupIds = pool.mapNotNull { it.groupId?.trim() }.filter { it.isNotEmpty() }.toSet()
    val scopedPurchases = if (groupIds.isNotEmpty()) {
        purchases.filter { it.groupId != null && it.groupId.trim() in groupIds }
    } else {
        purchases
    }
    val investedUsd = scopedPurchases.sumOf { it.btcAmountSats * (it.btcPriceUsd / SATS_PER_BTC) }
    val currentValueUsd = (startingSats / SATS_PER_BTC) * spotUsd
    val (cagrPct, cagrSpanDays) = computeCagrPct(currentValueUsd, investedUsd, scopedPurchases)
    return WealthScopeMetrics(
        startingSats = startingSats,
        investedUsd = investedUsd,
        currentValueUsd = currentValueUsd,
        portfolioCagrPct = cagrPct,
        portfolioCagrSpanDays = cagrSpanDays,
    )
}
