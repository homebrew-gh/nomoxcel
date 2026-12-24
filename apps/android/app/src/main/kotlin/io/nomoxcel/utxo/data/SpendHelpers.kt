package io.nomoxcel.utxo.data

/**
 * Legacy spend: lists UTXO ids but no per-output disposal rows. Treated as full disposal of those rows
 * at save time. Used to avoid double-counting.
 */
fun isLegacyFullSpendOfUtxo(utxoId: String, spends: List<Spend>): Boolean =
    spends.any { spend -> utxoId in spend.utxoIds && spend.utxoDisposals.isNullOrEmpty() }

/** True if this UTXO may be selected for a new spend (has balance and is not stuck in legacy-only state). */
fun canSelectUtxoForSpend(utxo: Utxo, spends: List<Spend>): Boolean =
    utxo.amountSats > 0L && !isLegacyFullSpendOfUtxo(utxo.id, spends)

/** Holdings for "current" summary: positive balance, excluding legacy double-count rows. */
fun utxosHeldForCurrentSummary(utxos: List<Utxo>, spends: List<Spend>): List<Utxo> =
    utxos.filter { canSelectUtxoForSpend(it, spends) }

/**
 * The sats the app shows as yours: every sat held. A coin's amount is already what arrived, so its fee
 * isn't taken off a second time (SCHEMA Q6).
 */
fun spendableSatsFromUtxos(utxos: List<Utxo>): Long = utxos.sumOf { it.amountSats }

/** One coin's part of a sale. [lots] are the lots sold, or a fair share of the ones it had. */
data class SpendPart(val utxo: Utxo, val sats: Long, val basisUsd: Double, val lots: List<SpendLot>) {
    fun isIn(filter: SummaryFilter): Boolean =
        (filter.fundIds.isEmpty() || utxo.fundId in filter.fundIds) && (filter.walletIds.isEmpty() || utxo.walletId in filter.walletIds)
}

/** A sale by the coins it came from, as they were when it was recorded: they may be gone by now. */
fun spendParts(spend: Spend): List<SpendPart> {
    val was = spend.sources.associateBy { it.utxo.id }
    spend.utxoDisposals?.let { disposals ->
        return disposals.mapNotNull { d ->
            val coin = was[d.utxoId] ?: return@mapNotNull null
            val lots = d.lots.ifEmpty { shareOfLots(coin, d.satsDisposed) }
            SpendPart(coin.utxo, d.satsDisposed, d.costBasisUsd ?: lots.sumOf { it.basisUsd }, lots)
        }
    }
    // An old sale that only named its coins: its sats are shared out by their sizes.
    val weights = spend.sources.sumOf { it.utxo.amountSats.coerceAtLeast(1L) }
    var left = spend.totalSats
    return spend.sources.mapIndexed { i, coin ->
        val sats = if (i == spend.sources.lastIndex) left
        else spend.totalSats.toBigInteger().multiply(coin.utxo.amountSats.coerceAtLeast(1L).toBigInteger()).divide(weights.toBigInteger()).toLong().also { left -= it }
        val lots = shareOfLots(coin, sats)
        SpendPart(coin.utxo, sats, lots.sumOf { it.basisUsd }, lots)
    }
}

private fun shareOfLots(coin: CoinAsItWas, sats: Long): List<SpendLot> {
    val had = coin.lots.sumOf { it.sats }
    if (had <= 0L) return emptyList()
    val share = sats.toDouble() / had
    return coin.lots.map { it.copy(sats = Math.round(it.sats * share), basisUsd = it.basisUsd * share) }
}

/** The moves that brought a coin where it is, latest first. */
fun movesBehind(utxoId: String, transfers: List<Transfer>): List<Transfer> {
    val madeBy = HashMap<String, Transfer>()
    for (t in transfers) listOfNotNull(t.destination, t.change).forEach { madeBy[it.utxo.id] = t }
    val out = LinkedHashSet<Transfer>()
    val look = ArrayDeque(listOf(utxoId))
    while (look.isNotEmpty()) {
        val t = madeBy[look.removeFirst()] ?: continue
        if (out.add(t)) t.sources.forEach { look.add(it.utxo.id) }
    }
    return out.sortedByDescending { it.date }
}
