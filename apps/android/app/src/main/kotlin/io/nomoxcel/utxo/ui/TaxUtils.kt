package io.nomoxcel.utxo.ui

import io.nomoxcel.utxo.data.GroupPurchaseSlice
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.buildTaxLotsForUtxo
import io.nomoxcel.utxo.data.isLongTermOn
import io.nomoxcel.utxo.data.purchasesByGroupId
import io.nomoxcel.utxo.data.utxoCostBasisUsdTotal
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

/**
 * Hot-path parser for the dominant date formats produced by this app:
 *  - ISO-8601 instants with `T` (e.g. `2024-03-15T00:00:00Z`, `Instant.now().toString()`)
 *  - Plain `YYYY-MM-DD` (10 chars, e.g. spend dates after `take(10)`)
 *
 * These two cases cover essentially every value flowing through the UI sort comparators
 * and per-row cost-basis calls. Returning early without `runCatching` (which builds a
 * `Result` and a lambda even on success) saves measurable work in inner loops.
 */
private fun fastIsoOrNull(raw: String): Instant? {
    if (raw.length < 10) return null
    if (raw[4] != '-' || raw[7] != '-') return null
    val y = raw.substring(0, 4).toIntOrNull() ?: return null
    val m = raw.substring(5, 7).toIntOrNull() ?: return null
    val d = raw.substring(8, 10).toIntOrNull() ?: return null
    if (raw.length > 10 && raw[10] == 'T') {
        return try { Instant.parse(raw) } catch (_: Throwable) { null }
    }
    if (raw.length == 10) {
        return try {
            LocalDate.of(y, m, d).atStartOfDay(ZoneOffset.UTC).toInstant()
        } catch (_: Throwable) {
            null
        }
    }
    return null
}

/** Parse date string to Instant at start of day UTC, or null. Supports ISO-8601, YYYY-MM-DD, YYYY/MM/DD, MM/DD/YYYY, and lenient variants. */
fun parseDateToInstant(s: String?): Instant? {
    val raw = s?.trim() ?: return null
    if (raw.isBlank()) return null
    fastIsoOrNull(raw)?.let { return it }
    runCatching { Instant.parse(raw) }.getOrNull()?.let { return it }
    runCatching { LocalDate.parse(raw).atStartOfDay(ZoneOffset.UTC).toInstant() }.getOrNull()?.let { return it }
    if (raw.length >= 10) {
        val dateOnly = raw.take(10)
        runCatching { LocalDate.parse(dateOnly).atStartOfDay(ZoneOffset.UTC).toInstant() }.getOrNull()?.let { return it }
        runCatching {
            LocalDate.parse(dateOnly, DateTimeFormatter.ofPattern("yyyy/MM/dd"))
                .atStartOfDay(ZoneOffset.UTC).toInstant()
        }.getOrNull()?.let { return it }
    }
    val patterns = listOf(
        "yyyy-MM-dd",
        "yyyy-M-d",
        "yyyy/MM/dd",
        "yyyy/M/d",
        "MM/dd/yyyy",
        "M/d/yyyy",
        "MM-dd-yyyy",
        "M-d-yyyy",
    )
    for (pattern in patterns) {
        runCatching {
            LocalDate.parse(raw, DateTimeFormatter.ofPattern(pattern))
                .atStartOfDay(ZoneOffset.UTC).toInstant()
        }.getOrNull()?.let { return it }
    }
    return null
}

/** Map of group id → allocated purchase slices for that group. */
typealias PurchasesByGroupId = Map<String, List<GroupPurchaseSlice>>

/**
 * Build a groupId → allocated slices index used by the per-UTXO helpers below.
 * Pass [groups] when available so partial allocations are respected.
 */
fun List<Purchase>.byGroupId(groups: List<PurchaseGroup> = emptyList()): PurchasesByGroupId =
    purchasesByGroupId(this, groups)

/**
 * Rough confirmation time for [height] on Bitcoin mainnet (genesis time + height × long-run average interval).
 * For charts only, never for how long something was held.
 */
fun approximateMainnetBlockInstant(height: Int?): Instant? {
    val h = height ?: return null
    if (h < 0 || h > 2_000_000) return null
    val genesisUnixSec = 1231006505L
    val avgSecPerBlock = 555L
    return Instant.ofEpochSecond(genesisUnixSec + h.toLong() * avgSecPerBlock)
}

/** How much of a coin has been held for more than a year, by the lots in it. */
data class HoldingPeriod(val longSats: Long, val totalSats: Long, /** Days until all of it has; null when a lot has no date. */ val daysUntilAll: Long?) {
    val isLong get() = totalSats > 0 && longSats == totalSats
    val isMixed get() = longSats in 1 until totalSats
}

fun holdingPeriod(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId, today: LocalDate = LocalDate.now(ZoneOffset.UTC)): HoldingPeriod {
    val now = today.atStartOfDay(ZoneOffset.UTC).toInstant()
    val lots = buildTaxLotsForUtxo(utxo, purchasesByGroupId)
    val days = lots.map { l -> l.acquiredAt?.let { 366L - ChronoUnit.DAYS.between(it.atOffset(ZoneOffset.UTC).toLocalDate(), today) } }
    return HoldingPeriod(
        longSats = lots.filter { isLongTermOn(it.acquiredAt, now) }.sumOf { it.sats },
        totalSats = lots.sumOf { it.sats },
        daysUntilAll = if (days.any { it == null }) null else days.filterNotNull().maxOrNull()?.coerceAtLeast(0L),
    )
}

/**
 * Total cost basis in USD for this UTXO.
 * Prefers group-purchase-derived cost basis when purchases are linked (most accurate).
 * Falls back to stored cost_basis_usd ($/BTC, converted to total) when no group purchases exist.
 */
fun utxoCostBasisUsd(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Double =
    utxoCostBasisUsdTotal(utxo, purchases, groups)

fun utxoCostBasisUsd(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId): Double =
    utxoCostBasisUsdTotal(utxo, purchasesByGroupId)

fun utxoCostBasisPerBtc(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Double =
    utxoCostBasisPerBtc(utxo, purchases.byGroupId(groups))

fun utxoCostBasisPerBtc(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId): Double {
    val gid = utxo.groupId
    if (gid != null) {
        val groupSlices = purchasesByGroupId[gid]
        if (!groupSlices.isNullOrEmpty()) {
            val totalUsd = groupSlices.sumOf { it.receivedSats * (it.purchase.btcPriceUsd / 100_000_000.0) }
            val totalSats = groupSlices.sumOf { it.receivedSats }
            if (totalSats > 0) return totalUsd / totalSats * 100_000_000.0
        }
    }
    return utxo.costBasisUsd ?: 0.0
}
