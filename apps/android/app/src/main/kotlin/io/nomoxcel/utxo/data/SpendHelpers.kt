package io.nomoxcel.utxo.data

/**
 * Legacy spend: lists UTXO ids but no per-output disposal rows. Treated as full disposal of those rows
 * at save time (UTXO list was not updated). Used to avoid double-counting until data is repaired.
 */
fun isLegacyFullSpendOfUtxo(utxoId: String, spends: List<Spend>): Boolean =
    spends.any { spend -> utxoId in spend.utxoIds && spend.utxoDisposals.isNullOrEmpty() }

/** True if this UTXO may be selected for a new spend (has balance and is not stuck in legacy-only state). */
fun canSelectUtxoForSpend(utxo: Utxo, spends: List<Spend>): Boolean =
    utxo.amountSats > 0L && !isLegacyFullSpendOfUtxo(utxo.id, spends)

/** Holdings for "current" summary: positive balance, excluding legacy double-count rows. */
fun utxosHeldForCurrentSummary(utxos: List<Utxo>, spends: List<Spend>): List<Utxo> =
    utxos.filter { u -> u.amountSats > 0L && !isLegacyFullSpendOfUtxo(u.id, spends) }

/** Sats available to spend: each UTXO output amount minus its on-chain fees. */
fun spendableSatsFromUtxos(utxos: List<Utxo>): Long =
    utxos.sumOf { u -> (u.amountSats - (u.feesSats ?: 0L)).coerceAtLeast(0L) }

/** Per-UTXO sats removed for chart replay (scoped UTXOs). */
fun spendChartSatsEventsPerUtxo(spend: Spend, utxoById: Map<String, Utxo>): List<Pair<String, Long>> {
    if (spend.utxoIds.isEmpty()) return emptyList()
    val inScope = spend.utxoIds.filter { it in utxoById }
    if (inScope.isEmpty()) return emptyList()
    if (!spend.utxoDisposals.isNullOrEmpty()) {
        return spend.utxoDisposals.mapNotNull { d ->
            if (d.utxoId in utxoById) d.utxoId to d.satsDisposed else null
        }
    }
    val weights = inScope.map { id -> utxoById[id]!!.amountSats.coerceAtLeast(1L) }
    val sumW = weights.sum().toDouble()
    if (sumW <= 0) return emptyList()
    val out = ArrayList<Pair<String, Long>>(inScope.size)
    var allocated = 0L
    for (i in inScope.indices) {
        val id = inScope[i]
        val share = if (i == inScope.lastIndex) {
            (spend.totalSats - allocated).coerceAtLeast(0L)
        } else {
            kotlin.math.floor(spend.totalSats.toDouble() * weights[i] / sumW).toLong().also { allocated += it }
        }
        out.add(id to share)
    }
    return out
}

/** Total sats subtracted on this spend date for scoped chart replay. */
fun spendChartSatsDelta(spend: Spend, utxoById: Map<String, Utxo>): Long =
    spendChartSatsEventsPerUtxo(spend, utxoById).sumOf { it.second }

data class SpendMetricSlice(val utxoId: String, val satsDisposed: Long, val costBasisUsd: Double)

fun spendMetricSlices(
    spend: Spend,
    utxoById: Map<String, Utxo>,
    purchases: List<Purchase>,
    groups: List<PurchaseGroup> = emptyList(),
): List<SpendMetricSlice> =
    spendMetricSlices(spend, utxoById, purchasesByGroupId(purchases, groups))

fun spendMetricSlices(
    spend: Spend,
    utxoById: Map<String, Utxo>,
    purchasesByGroupId: Map<String, List<GroupPurchaseSlice>>,
): List<SpendMetricSlice> {
    if (spend.utxoDisposals.isNullOrEmpty()) {
        val inScope = spend.utxoIds.filter { it in utxoById }
        if (inScope.isEmpty()) return emptyList()
        val weights = inScope.map { id -> utxoById[id]!!.amountSats.coerceAtLeast(1L) }
        val sumW = weights.sum().toDouble()
        if (sumW <= 0) return emptyList()
        var allocated = 0L
        val slices = ArrayList<SpendMetricSlice>(inScope.size)
        for (i in inScope.indices) {
            val id = inScope[i]
            val u = utxoById[id]!!
            val sats = if (i == inScope.lastIndex) (spend.totalSats - allocated).coerceAtLeast(0L)
            else kotlin.math.floor(spend.totalSats.toDouble() * weights[i] / sumW).toLong().also { allocated += it }
            val basis = if (u.amountSats > 0) {
                utxoCostBasisUsdTotal(u, purchasesByGroupId) * (sats.toDouble() / u.amountSats.toDouble())
            } else 0.0
            slices.add(SpendMetricSlice(id, sats, basis))
        }
        return slices
    }
    return spend.utxoDisposals.mapNotNull { d ->
        if (d.utxoId !in utxoById) return@mapNotNull null
        val basis = d.costBasisUsd
            ?: utxoById[d.utxoId]!!.let { u ->
                if (u.amountSats > 0) {
                    utxoCostBasisUsdTotal(u, purchasesByGroupId) * (d.satsDisposed.toDouble() / u.amountSats.toDouble())
                } else 0.0
            }
        SpendMetricSlice(d.utxoId, d.satsDisposed, basis)
    }
}
