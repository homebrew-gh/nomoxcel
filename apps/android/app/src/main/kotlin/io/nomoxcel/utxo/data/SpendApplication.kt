package io.nomoxcel.utxo.data

/**
 * Validates a spend with [Spend.utxoDisposals], attaches USD cost basis per disposal at publication time,
 * and returns the updated UTXO list (fully spent outputs removed; partials keep same id with reduced [Utxo.amountSats]).
 * Remaining sats carry proportional basis via [utxoCostBasisUsdTotal] (unchanged $/BTC; group purchases scale with amount).
 */
fun applySpendToUtxos(
    spendDraft: Spend,
    utxos: List<Utxo>,
    purchases: List<Purchase>,
): Result<Pair<List<Utxo>, Spend>> {
    val disposals = spendDraft.utxoDisposals
    if (disposals.isNullOrEmpty()) {
        return Result.failure(IllegalArgumentException("Each spend must list per-UTXO sats (utxo_disposals)."))
    }
    val sumDisposed = disposals.sumOf { it.satsDisposed }
    if (sumDisposed != spendDraft.totalSats) {
        return Result.failure(IllegalArgumentException("total_sats must equal sum of sats_disposed."))
    }
    val seen = mutableSetOf<String>()
    val enriched = ArrayList<UtxoDisposal>(disposals.size)
    for (d in disposals) {
        if (!seen.add(d.utxoId)) {
            return Result.failure(IllegalArgumentException("Duplicate utxo_id in spend: ${d.utxoId}"))
        }
    }
    val byId = utxos.associateBy { it.id }
    for (d in disposals) {
        val u = byId[d.utxoId] ?: return Result.failure(IllegalArgumentException("Unknown UTXO: ${d.utxoId}"))
        if (d.satsDisposed <= 0L || d.satsDisposed > u.amountSats) {
            return Result.failure(
                IllegalArgumentException("Invalid sats_disposed for ${d.utxoId} (balance ${u.amountSats})."),
            )
        }
        val basisUsd = costBasisUsdForDisposedSats(u, purchases, u.amountSats, d.satsDisposed)
        enriched.add(UtxoDisposal(utxoId = d.utxoId, satsDisposed = d.satsDisposed, costBasisUsd = basisUsd))
    }
    val disposalById = enriched.associateBy { it.utxoId }
    val newUtxos = ArrayList<Utxo>(utxos.size)
    for (u in utxos) {
        val d = disposalById[u.id]
        if (d == null) {
            newUtxos.add(u)
            continue
        }
        val left = u.amountSats - d.satsDisposed
        if (left > 0L) {
            newUtxos.add(u.copy(amountSats = left))
        }
    }
    val finalSpend = spendDraft.copy(
        utxoIds = enriched.map { it.utxoId },
        totalSats = sumDisposed,
        utxoDisposals = enriched,
    )
    return Result.success(newUtxos to finalSpend)
}
