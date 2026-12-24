package io.nomoxcel.utxo.data

import kotlin.math.floor
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit

private const val SATS_PER_BTC = 100_000_000.0

enum class TaxTerm { ShortTerm, LongTerm }

data class TaxLotSlice(
    val utxoId: String,
    val purchaseId: String?,
    val acquiredAt: Instant?,
    val sats: Long,
    val basisUsd: Double,
    val isFallbackEstimate: Boolean,
) {
    val basisPerSatUsd: Double
        get() = if (sats > 0L) basisUsd / sats.toDouble() else 0.0
}

data class DispositionSlice(
    val utxoId: String,
    val purchaseId: String?,
    val acquiredAt: Instant?,
    val satsDisposed: Long,
    val proceedsUsd: Double,
    val basisUsd: Double,
    val gainUsd: Double,
    val term: TaxTerm,
    val isFallbackEstimate: Boolean,
)

data class NetCapitalGains(
    val taxableShortTermUsd: Double,
    val taxableLongTermUsd: Double,
    val netCapitalGainUsd: Double,
)

fun parseTaxDateToInstant(raw: String?): Instant? {
    val value = raw?.trim()?.takeIf { it.isNotBlank() } ?: return null
    runCatching { Instant.parse(value) }.getOrNull()?.let { return it }
    runCatching { LocalDate.parse(value.take(10)).atStartOfDay(ZoneOffset.UTC).toInstant() }.getOrNull()?.let { return it }
    return null
}

private fun utcDay(at: Instant): LocalDate = at.atOffset(ZoneOffset.UTC).toLocalDate()

/** Held for more than a year: 366 whole days, counted by date and not by hour. */
fun isLongTermOn(acquiredAt: Instant?, saleDate: Instant): Boolean {
    val acquired = acquiredAt ?: return false
    return ChronoUnit.DAYS.between(utcDay(acquired), utcDay(saleDate)) >= 366L
}

fun buildTaxLotsForUtxo(
    utxo: Utxo,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
): List<TaxLotSlice> {
    if (utxo.amountSats <= 0L) return emptyList()

    val groupSlices = utxo.groupId
        ?.let { purchasesByGroupId[it] }
        ?.filter { it.receivedSats > 0L }
        ?.sortedWith(
            compareBy<GroupPurchaseSlice> { parseTaxDateToInstant(it.purchase.purchaseDate) ?: Instant.EPOCH }
                .thenBy { it.purchase.id },
        )

    if (!groupSlices.isNullOrEmpty()) {
        val totalPurchasedSats = groupSlices.sumOf { it.receivedSats }
        if (totalPurchasedSats > 0L) {
            val backedSats = minOf(utxo.amountSats, totalPurchasedSats)
            val lots = ArrayList<TaxLotSlice>(groupSlices.size + 1)
            var allocatedSats = 0L
            for ((index, slice) in groupSlices.withIndex()) {
                val sats = if (index == groupSlices.lastIndex) {
                    backedSats - allocatedSats
                } else {
                    // In doubles, as the server and the web app do it: on a very large coin that can put one
                    // sat in the next lot, and it has to be the same lot everywhere (rule N6).
                    floor(backedSats.toDouble() * slice.receivedSats.toDouble() / totalPurchasedSats.toDouble())
                        .toLong()
                        .also { allocatedSats += it }
                }
                if (sats <= 0L) continue
                val basis = if (slice.isFallback && slice.basisUsdTotal != null) {
                    slice.basisUsdTotal * (sats.toDouble() / slice.receivedSats.toDouble())
                } else {
                    sats * (slice.purchase.btcPriceUsd / SATS_PER_BTC)
                }
                lots.add(
                    TaxLotSlice(
                        utxoId = utxo.id,
                        purchaseId = if (slice.isFallback) null else slice.purchase.id,
                        acquiredAt = parseTaxDateToInstant(slice.purchase.purchaseDate),
                        sats = sats,
                        basisUsd = basis,
                        isFallbackEstimate = slice.isFallback,
                    ),
                )
            }
            val unbackedSats = utxo.amountSats - backedSats
            if (unbackedSats > 0L) {
                lots.add(fallbackTaxLot(utxo.copy(amountSats = unbackedSats), basisUsd = 0.0))
            }
            return lots
        }
    }

    return listOf(fallbackTaxLot(utxo, utxoCostBasisUsdTotal(utxo, purchasesByGroupId)))
}

fun selectDispositionSlicesTaxOptimal(
    utxos: List<Utxo>,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
    requestedSats: Long,
    salePriceUsdPerBtc: Double,
    saleDate: Instant,
): List<DispositionSlice> {
    if (requestedSats <= 0L || salePriceUsdPerBtc <= 0.0) return emptyList()
    val pricePerSat = salePriceUsdPerBtc / SATS_PER_BTC
    val lots = utxos
        .flatMap { buildTaxLotsForUtxo(it, purchasesByGroupId) }
        .filter { it.sats > 0L }
        .sortedWith(
            compareByDescending<TaxLotSlice> { isLongTermOn(it.acquiredAt, saleDate) }
                .thenByDescending { it.basisPerSatUsd },
        )

    val selected = ArrayList<DispositionSlice>()
    var remaining = requestedSats
    for (lot in lots) {
        if (remaining <= 0L) break
        val take = minOf(remaining, lot.sats)
        val basisUsed = lot.basisUsd * (take.toDouble() / lot.sats.toDouble())
        val proceeds = take * pricePerSat
        val term = if (isLongTermOn(lot.acquiredAt, saleDate)) TaxTerm.LongTerm else TaxTerm.ShortTerm
        selected.add(
            DispositionSlice(
                utxoId = lot.utxoId,
                purchaseId = lot.purchaseId,
                acquiredAt = lot.acquiredAt,
                satsDisposed = take,
                proceedsUsd = proceeds,
                basisUsd = basisUsed,
                gainUsd = proceeds - basisUsed,
                term = term,
                isFallbackEstimate = lot.isFallbackEstimate,
            ),
        )
        remaining -= take
    }
    return selected
}

fun netCapitalGains(shortTermGainUsd: Double, longTermGainUsd: Double): NetCapitalGains {
    val net = shortTermGainUsd + longTermGainUsd
    if (net <= 0.0) return NetCapitalGains(0.0, 0.0, 0.0)
    return when {
        shortTermGainUsd >= 0.0 && longTermGainUsd >= 0.0 ->
            NetCapitalGains(shortTermGainUsd, longTermGainUsd, net)
        shortTermGainUsd >= 0.0 ->
            NetCapitalGains(net, 0.0, net)
        else ->
            NetCapitalGains(0.0, net, net)
    }
}

private fun fallbackTaxLot(utxo: Utxo, basisUsd: Double): TaxLotSlice =
    TaxLotSlice(
        utxoId = utxo.id,
        purchaseId = null,
        acquiredAt = parseTaxDateToInstant(utxo.receivedAt),
        sats = utxo.amountSats,
        basisUsd = if (basisUsd.isFinite()) basisUsd.coerceAtLeast(0.0) else 0.0,
        isFallbackEstimate = true,
    )
