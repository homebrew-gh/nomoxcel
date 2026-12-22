package io.nomoxcel.utxo.data

/**
 * Cost basis in USD for a UTXO lot (total for [Utxo.amountSats]).
 * Matches [io.nomoxcel.utxo.ui.utxoCostBasisUsd] — kept in data layer for repository spend logic.
 */
fun utxoCostBasisUsdTotal(utxo: Utxo, purchases: List<Purchase>, groups: List<PurchaseGroup> = emptyList()): Double =
    utxoCostBasisUsdTotal(utxo, purchasesByGroupId(purchases, groups))

fun utxoCostBasisUsdTotal(utxo: Utxo, purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>): Double {
    val gid = utxo.groupId
    if (gid != null) {
        val groupSlices = purchasesByGroupId[gid]
        if (!groupSlices.isNullOrEmpty()) {
            val groupTotalSats = groupSlices.sumOf { it.receivedSats }
            if (groupTotalSats > 0L) {
                val groupTotalUsd = groupSlices.sumOf {
                    it.receivedSats * (it.purchase.btcPriceUsd / 100_000_000.0)
                }
                val proportional = utxo.amountSats * (groupTotalUsd / groupTotalSats)
                return minOf(proportional, groupTotalUsd)
            }
        }
    }
    utxo.costBasisUsd?.let { perBtc ->
        if (perBtc > 0 && utxo.amountSats > 0) {
            return (utxo.amountSats / 100_000_000.0) * perBtc
        }
    }
    return 0.0
}

/** Total USD invested across UTXOs from linked purchase allocations (matches UMoXcel web Summary). */
fun investedUsdFromUtxos(
    utxos: List<Utxo>,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
): Double = utxos.sumOf { utxoCostBasisUsdTotal(it, purchasesByGroupId) }

/** Purchase slice proportional to a UTXO's share of its group (merged by purchase id). */
data class SummaryPurchaseSlice(
    val purchase: Purchase,
    val receivedSats: Double,
    val feesSats: Double = 0.0,
)

fun proportionalSummaryPurchaseSlices(
    utxos: List<Utxo>,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
): List<SummaryPurchaseSlice> {
    val aggregated = LinkedHashMap<String, SummaryPurchaseSlice>()
    for (utxo in utxos) {
        val groupId = utxo.groupId ?: continue
        val groupSlices = purchasesByGroupId[groupId] ?: continue
        val groupTotalSats = groupSlices.sumOf { it.receivedSats }
        if (groupTotalSats <= 0L) continue
        val share = utxo.amountSats.toDouble() / groupTotalSats.toDouble()
        for (slice in groupSlices) {
            val receivedSats = slice.receivedSats.toDouble() * share
            if (receivedSats <= 0.0) continue
            val existing = aggregated[slice.purchase.id]
            if (existing != null) {
                aggregated[slice.purchase.id] = existing.copy(
                    receivedSats = existing.receivedSats + receivedSats,
                    feesSats = existing.feesSats + slice.feesSats.toDouble() * share,
                )
            } else {
                aggregated[slice.purchase.id] = SummaryPurchaseSlice(
                    purchase = slice.purchase,
                    receivedSats = receivedSats,
                    feesSats = slice.feesSats.toDouble() * share,
                )
            }
        }
    }
    return aggregated.values.filter { it.receivedSats > 0.0 }
}

fun investedUsdFromSummarySlices(slices: List<SummaryPurchaseSlice>): Double =
    slices.sumOf { it.receivedSats * (it.purchase.btcPriceUsd / 100_000_000.0) }

/** Synthetic purchase rows sized to allocated sats (for volume-weighted return metrics). */
fun purchasesFromSummarySlices(slices: List<SummaryPurchaseSlice>): List<Purchase> =
    slices.map { slice ->
        slice.purchase.copy(btcAmountSats = kotlin.math.round(slice.receivedSats).toLong())
    }

fun costBasisUsdForDisposedSats(
    utxo: Utxo,
    purchases: List<Purchase>,
    amountBefore: Long,
    satsDisposed: Long,
    groups: List<PurchaseGroup> = emptyList(),
): Double {
    if (amountBefore <= 0L || satsDisposed <= 0L) return 0.0
    val totalBefore = utxoCostBasisUsdTotal(utxo.copy(amountSats = amountBefore), purchases, groups)
    return totalBefore * (satsDisposed.toDouble() / amountBefore.toDouble())
}
