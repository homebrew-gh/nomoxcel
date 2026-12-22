package io.nomoxcel.utxo.data

import kotlin.math.log10
import kotlin.math.pow
import java.time.Instant
import java.time.ZoneOffset

private const val MS_PER_DAY = 86_400_000L
private const val DAYS_PER_YEAR = 365.25

const val BITCOIN_GENESIS_MS = 1_230_940_800_000L // 2009-01-03 UTC

const val POWER_LAW_LOG10_A = -16.4488
const val POWER_LAW_EXPONENT_N = 5.6717
const val POWER_LAW_LOG10_SIGMA = 0.3024
const val POWER_LAW_CORRIDOR_SIGMA_MULTIPLIER = 1.5

enum class PowerLawBand { Floor, Trend, Ceiling }

fun daysSinceGenesis(asOfMs: Long): Long =
    maxOf(1L, (asOfMs - BITCOIN_GENESIS_MS) / MS_PER_DAY)

fun powerLawTrendPriceUsd(asOfMs: Long): Double {
    val days = daysSinceGenesis(asOfMs)
    val logPrice = POWER_LAW_LOG10_A + POWER_LAW_EXPONENT_N * log10(days.toDouble())
    return 10.0.pow(logPrice)
}

private fun bandLogMultiplier(band: PowerLawBand): Double = when (band) {
    PowerLawBand.Floor -> -POWER_LAW_CORRIDOR_SIGMA_MULTIPLIER * POWER_LAW_LOG10_SIGMA
    PowerLawBand.Ceiling -> POWER_LAW_CORRIDOR_SIGMA_MULTIPLIER * POWER_LAW_LOG10_SIGMA
    PowerLawBand.Trend -> 0.0
}

fun powerLawBandPriceUsd(asOfMs: Long, band: PowerLawBand): Double {
    val trend = powerLawTrendPriceUsd(asOfMs)
    if (band == PowerLawBand.Trend) return trend
    return trend * 10.0.pow(bandLogMultiplier(band))
}

fun impliedPowerLawCagrPct(fromMs: Long, toMs: Long, band: PowerLawBand = PowerLawBand.Trend): Double? {
    if (toMs <= fromMs) return null
    val p0 = powerLawBandPriceUsd(fromMs, band)
    val p1 = powerLawBandPriceUsd(toMs, band)
    if (p0 <= 0 || p1 <= 0) return null
    val years = (toMs - fromMs).toDouble() / (MS_PER_DAY * DAYS_PER_YEAR)
    if (years <= 0) return null
    return ((p1 / p0).pow(1.0 / years) - 1.0) * 100.0
}

fun cagrProjectedPriceUsd(spotUsd: Double, fromMs: Long, toMs: Long, cagrPct: Double): Double {
    if (toMs <= fromMs || spotUsd <= 0) return spotUsd
    val years = (toMs - fromMs).toDouble() / (MS_PER_DAY * DAYS_PER_YEAR)
    return spotUsd * (1.0 + cagrPct / 100.0).pow(years)
}

fun addMonthsUtc(fromMs: Long, months: Int): Long {
    val instant = Instant.ofEpochMilli(fromMs).atZone(ZoneOffset.UTC)
    return instant.plusMonths(months.toLong()).toInstant().toEpochMilli()
}

fun formatProjectionYear(asOfMs: Long): Int =
    Instant.ofEpochMilli(asOfMs).atZone(ZoneOffset.UTC).year
