package io.nomoxcel.utxo.data

/** One purchase slice allocated to a group (may be partial). */
data class GroupPurchaseSlice(
    val purchase: Purchase,
    /** Sats received in the linked UTXO from this purchase. */
    val receivedSats: Long,
    /** Network fees (sats) consumed from this purchase on this assignment. */
    val feesSats: Long = 0L,
    /** A basis typed in by hand, with no purchase behind it; [purchase] only stands in for one. */
    val isFallback: Boolean = false,
    val basisUsdTotal: Double? = null,
)

data class UnassignedPurchase(
    val purchase: Purchase,
    val unassignedSats: Long,
)

fun resolveGroupAllocations(
    group: PurchaseGroup,
    purchasesById: Map<String, Purchase>,
): List<GroupPurchaseSlice> {
    val explicit = group.allocations
    if (!explicit.isNullOrEmpty()) {
        val slices = ArrayList<GroupPurchaseSlice>(explicit.size)
        for (allocation in explicit) {
            if (allocation.sats <= 0L) continue
            val fees = (allocation.feesSats ?: 0L).coerceAtLeast(0L)
            val purchase = allocation.purchaseId?.let { purchasesById[it] }
            if (purchase != null) {
                slices += GroupPurchaseSlice(purchase, allocation.sats, fees)
            } else if (allocation.purchaseId == null && allocation.isFallback) {
                val basis = allocation.basisUsdTotal ?: 0.0
                val standIn = Purchase(
                    id = "fallback:${group.id}:${slices.size}",
                    exchange = "Manual basis",
                    purchaseDate = allocation.acquiredAt ?: group.createdAt ?: "1970-01-01T00:00:00Z",
                    btcAmountSats = allocation.sats,
                    btcPriceUsd = basis / allocation.sats * 100_000_000.0,
                )
                slices += GroupPurchaseSlice(standIn, allocation.sats, fees, isFallback = true, basisUsdTotal = basis)
            }
        }
        return slices
    }
    return group.purchaseIds.mapNotNull { purchaseId ->
        val purchase = purchasesById[purchaseId] ?: return@mapNotNull null
        if (purchase.btcAmountSats <= 0L) return@mapNotNull null
        GroupPurchaseSlice(purchase, purchase.btcAmountSats, feesSats = 0L)
    }
}

fun consumedSatsForPurchase(
    purchaseId: String,
    groups: List<PurchaseGroup>,
    purchasesById: Map<String, Purchase>,
): Long {
    var total = 0L
    for (group in groups) {
        for (slice in resolveGroupAllocations(group, purchasesById)) {
            if (!slice.isFallback && slice.purchase.id == purchaseId) {
                total += slice.receivedSats + slice.feesSats
            }
        }
    }
    return total
}

fun unassignedSatsForPurchase(
    purchase: Purchase,
    groups: List<PurchaseGroup>,
): Long {
    val purchasesById = mapOf(purchase.id to purchase)
    val consumed = consumedSatsForPurchase(purchase.id, groups, purchasesById)
    if (consumed == 0L && purchase.groupId != null) return 0L
    return (purchase.btcAmountSats - consumed - purchase.usedElsewhereSats).coerceAtLeast(0L)
}

fun unassignedPurchases(
    purchases: List<Purchase>,
    groups: List<PurchaseGroup>,
): List<UnassignedPurchase> =
    purchases
        .map { purchase -> UnassignedPurchase(purchase, unassignedSatsForPurchase(purchase, groups)) }
        .filter { it.unassignedSats > 0L }
        .sortedBy { it.purchase.purchaseDate }

fun purchasesByGroupId(
    purchases: List<Purchase>,
    groups: List<PurchaseGroup> = emptyList(),
): Map<String, List<GroupPurchaseSlice>> {
    val purchasesById = purchases.associateBy { it.id }
    val map = LinkedHashMap<String, MutableList<GroupPurchaseSlice>>()
    for (group in groups) {
        val slices = resolveGroupAllocations(group, purchasesById)
        if (slices.isNotEmpty()) map[group.id] = slices.toMutableList()
    }
    for (purchase in purchases) {
        val groupId = purchase.groupId ?: continue
        if (map.containsKey(groupId)) continue
        map.getOrPut(groupId) { ArrayList() }.add(
            GroupPurchaseSlice(purchase, purchase.btcAmountSats, feesSats = 0L),
        )
    }
    return map
}

fun syncPurchaseGroupId(
    purchase: Purchase,
    groups: List<PurchaseGroup>,
): Purchase {
    if (unassignedSatsForPurchase(purchase, groups) > 0L) {
        return if (purchase.groupId == null) purchase else purchase.copy(groupId = null)
    }
    val purchasesById = mapOf(purchase.id to purchase)
    val containingGroups = groups.filter { group ->
        resolveGroupAllocations(group, purchasesById).any { !it.isFallback && it.purchase.id == purchase.id }
    }
    val nextGroupId = containingGroups.singleOrNull()?.id
    return if (purchase.groupId == nextGroupId) purchase else purchase.copy(groupId = nextGroupId)
}

fun syncAllPurchaseGroupIds(
    purchases: List<Purchase>,
    groups: List<PurchaseGroup>,
): List<Purchase> = purchases.map { syncPurchaseGroupId(it, groups) }
