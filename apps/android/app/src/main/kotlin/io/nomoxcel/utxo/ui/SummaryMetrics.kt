package io.nomoxcel.utxo.ui

import java.time.Instant
import java.util.Locale
import kotlin.math.pow
import kotlin.math.round

private const val MS_PER_DAY = 86_400_000.0
private const val DAYS_PER_YEAR = 365.25

/** What a lot cost, and when it was bought. */
data class CostFlow(val at: Instant?, val usd: Double)

/**
 * The yearly return: the one rate at which every purchase, each growing from its own day, makes up
 * today's value. Under a year it would blow a few weeks up into a year, so then there is none.
 * Returns it with the days since the first purchase, as the web app does.
 */
fun computeCagrPct(currentValueUsd: Double?, flows: List<CostFlow>, asOfMs: Long = System.currentTimeMillis()): Pair<Double?, Double?> {
    if (currentValueUsd == null || currentValueUsd <= 0 || flows.isEmpty() || flows.any { it.at == null }) return null to null
    val paid = flows.map { it.usd to maxOf(0.0, (asOfMs - it.at!!.toEpochMilli()) / MS_PER_DAY / DAYS_PER_YEAR) }
    val spanDays = round(paid.maxOf { it.second } * DAYS_PER_YEAR)
    if (spanDays < 365) return null to spanDays
    fun worth(growth: Double) = paid.sumOf { (usd, years) -> usd * growth.pow(years) }
    var low = 0.0
    var high = 2.0
    if (worth(low) >= currentValueUsd) return null to spanDays
    while (worth(high) < currentValueUsd) high *= 2
    repeat(100) {
        val mid = (low + high) / 2
        if (worth(mid) < currentValueUsd) low = mid else high = mid
    }
    return (high - 1) * 100 to spanDays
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
