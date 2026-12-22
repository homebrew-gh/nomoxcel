package io.nomoxcel.utxo.ui

import io.nomoxcel.utxo.data.Purchase
import kotlin.math.pow
import java.util.Locale

private const val MS_PER_DAY = 86_400_000.0
private const val DAYS_PER_YEAR = 365.25

data class SummaryReturnMetrics(
    val cagrPct: Double?,
    val cagrSpanDays: Double?,
)

fun computeCagrPct(
    currentValueUsd: Double?,
    investedUsd: Double,
    purchases: List<Purchase>,
    asOfMs: Long = System.currentTimeMillis(),
): Pair<Double?, Double?> {
    if (currentValueUsd == null || investedUsd <= 0 || purchases.isEmpty()) return null to null
    var earliest: Long? = null
    for (purchase in purchases) {
        val purchaseMs = parseDateToInstant(purchase.purchaseDate)?.toEpochMilli() ?: continue
        if (earliest == null || purchaseMs < earliest) earliest = purchaseMs
    }
    val firstMs = earliest ?: return null to null
    val spanDays = maxOf(1.0, (asOfMs - firstMs) / MS_PER_DAY)
    val years = spanDays / DAYS_PER_YEAR
    val growthFactor = currentValueUsd / investedUsd
    if (growthFactor <= 0) return null to spanDays
    val cagrPct = (growthFactor.pow(1.0 / years) - 1.0) * 100.0
    return cagrPct to spanDays
}

fun returnMetricsForPurchases(
    purchases: List<Purchase>,
    investedUsd: Double,
    currentValueUsd: Double?,
): SummaryReturnMetrics {
    val (cagrPct, cagrSpanDays) = computeCagrPct(currentValueUsd, investedUsd, purchases)
    return SummaryReturnMetrics(cagrPct, cagrSpanDays)
}

fun formatSignedPercent(value: Double?): String {
    if (value == null || value.isNaN()) return "—"
    val sign = if (value >= 0) "+" else ""
    return "$sign${String.format(Locale.US, "%.1f", value)}%"
}

fun formatHoldPeriod(days: Double): String {
    val years = days / DAYS_PER_YEAR
    return when {
        years >= 1 -> String.format(Locale.US, "%.1f yr", years)
        days >= 30 -> "${kotlin.math.round(days / 30)} mo"
        else -> "${kotlin.math.round(days)} d"
    }
}
