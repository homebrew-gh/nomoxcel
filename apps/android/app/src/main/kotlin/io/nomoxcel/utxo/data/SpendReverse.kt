package io.nomoxcel.utxo.data

/** Parse `txid#vout` style ids; falls back to `pending` / `0` if malformed. */
fun parseUtxoOutpointFromId(utxoId: String): Pair<String, Int> {
    val i = utxoId.lastIndexOf('#')
    if (i <= 0 || i >= utxoId.length - 1) return Pair("pending", 0)
    val txid = utxoId.substring(0, i)
    val vout = utxoId.substring(i + 1).toIntOrNull() ?: 0
    return Pair(txid, vout)
}

/**
 * Undo a spend's effect on the UTXO list: add [UtxoDisposal.satsDisposed] back to existing rows,
 * or re-insert a minimal [Utxo] when the output was fully removed.
 */
fun reverseSpendOnUtxos(spend: Spend, utxos: List<Utxo>): Result<List<Utxo>> {
    val disposals = spend.utxoDisposals
    if (disposals.isNullOrEmpty()) {
        return Result.failure(
            IllegalArgumentException("Cannot delete or reverse a spend without per-UTXO disposals."),
        )
    }
    val additionById = disposals.associate { it.utxoId to it.satsDisposed }
    val handledIds = mutableSetOf<String>()
    val restored = mutableListOf<Utxo>()
    for (u in utxos) {
        val add = additionById[u.id] ?: 0L
        if (add > 0L) {
            restored.add(u.copy(amountSats = u.amountSats + add))
            handledIds.add(u.id)
        } else {
            restored.add(u)
        }
    }
    for (d in disposals) {
        if (d.utxoId !in handledIds) {
            val (txid, vout) = parseUtxoOutpointFromId(d.utxoId)
            restored.add(
                Utxo(
                    id = d.utxoId,
                    txid = txid,
                    vout = vout,
                    amountSats = d.satsDisposed,
                ),
            )
        }
    }
    return Result.success(restored)
}
