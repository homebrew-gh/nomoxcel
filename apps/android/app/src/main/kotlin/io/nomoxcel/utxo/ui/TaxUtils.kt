package io.nomoxcel.utxo.ui

import io.nomoxcel.utxo.data.GroupPurchaseSlice
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.Utxo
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

/** Acquisition date for holding period: earliest of UTXO received_at and earliest purchase date in its group. */
fun acquisitionInstant(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Instant? =
    acquisitionInstant(utxo, purchases.byGroupId(groups))

fun acquisitionInstant(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId): Instant? {
    val fromReceived = parseDateToInstant(utxo.receivedAt)
    val gid = utxo.groupId
    val fromGroup = if (gid == null) null else purchasesByGroupId[gid]
        ?.asSequence()
        ?.mapNotNull { parseDateToInstant(it.purchase.purchaseDate) }
        ?.minOrNull()
    return when {
        fromReceived != null && fromGroup != null -> minOf(fromReceived, fromGroup)
        fromReceived != null -> fromReceived
        fromGroup != null -> fromGroup
        else -> null
    }
}

/**
 * Rough confirmation time for [height] on Bitcoin mainnet (genesis time + height × long-run average interval).
 * Biased slightly early so charts request enough history. **Not** for tax holding period — use [acquisitionInstant] there.
 */
fun approximateMainnetBlockInstant(height: Int?): Instant? {
    val h = height ?: return null
    if (h < 0 || h > 2_000_000) return null
    val genesisUnixSec = 1231006505L
    val avgSecPerBlock = 555L
    return Instant.ofEpochSecond(genesisUnixSec + h.toLong() * avgSecPerBlock)
}

/**
 * Earliest instant to anchor chart history for this UTXO: [acquisitionInstant] if known, else block-height estimate.
 */
fun chartHistoryAcquisitionInstant(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Instant? =
    chartHistoryAcquisitionInstant(utxo, purchases.byGroupId(groups))

fun chartHistoryAcquisitionInstant(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId): Instant? {
    acquisitionInstant(utxo, purchasesByGroupId)?.let { return it }
    return approximateMainnetBlockInstant(utxo.blockHeight)
}

/** True if UTXO was acquired more than 1 year ago (IRS: "more than 12 months" = at least 366 days). */
fun isLongTerm(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Boolean =
    isLongTerm(utxo, purchases.byGroupId(groups))

fun isLongTerm(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId): Boolean {
    val acquired = acquisitionInstant(utxo, purchasesByGroupId) ?: return false
    val oneYearAgo = Instant.now().minusSeconds(366L * 24 * 60 * 60)
    return !acquired.isAfter(oneYearAgo)
}

/** Days remaining until this UTXO qualifies for LTCG (366-day threshold). Returns 0 if already LTCG, or null if no acquisition date. */
fun daysUntilLtcg(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Long? =
    daysUntilLtcg(utxo, purchases.byGroupId(groups))

fun daysUntilLtcg(utxo: Utxo, purchasesByGroupId: PurchasesByGroupId): Long? {
    val acquired = acquisitionInstant(utxo, purchasesByGroupId) ?: return null
    val ltcgDate = acquired.plusSeconds(366L * 24 * 60 * 60)
    val now = Instant.now()
    return if (!ltcgDate.isAfter(now)) 0L else ChronoUnit.DAYS.between(now, ltcgDate)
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
