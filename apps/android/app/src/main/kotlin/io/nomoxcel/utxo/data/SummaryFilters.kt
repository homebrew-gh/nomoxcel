package io.nomoxcel.utxo.data

fun filterUtxosForSummary(
    utxos: List<Utxo>,
    selectedFundIds: Set<String>,
    selectedWalletIds: Set<String>,
): List<Utxo> {
    var result = utxos
    if (selectedFundIds.isNotEmpty()) {
        result = result.filter { it.fundId != null && it.fundId in selectedFundIds }
    }
    if (selectedWalletIds.isNotEmpty()) {
        result = result.filter { it.walletId != null && it.walletId in selectedWalletIds }
    }
    return result
}

fun noUtxoScopeFilter(selectedFundIds: Set<String>, selectedWalletIds: Set<String>): Boolean =
    selectedFundIds.isEmpty() && selectedWalletIds.isEmpty()

fun purchasesInUtxoScope(
    purchases: List<Purchase>,
    utxosForMetrics: List<Utxo>,
    noFilter: Boolean,
): List<Purchase> {
    if (noFilter) return purchases
    val groupIds = utxosForMetrics.mapNotNull { it.groupId }.toSet()
    return purchases.filter { it.groupId != null && it.groupId in groupIds }
}

fun summarySelectionLabel(
    selectedIds: Set<String>,
    namesById: Map<String, String>,
    allLabel: String,
): String = when {
    selectedIds.isEmpty() -> allLabel
    selectedIds.size == 1 -> namesById[selectedIds.first()] ?: allLabel
    else -> {
        val names = selectedIds.mapNotNull { namesById[it] }
        if (names.isNotEmpty()) names.joinToString(", ") else "${selectedIds.size} selected"
    }
}
