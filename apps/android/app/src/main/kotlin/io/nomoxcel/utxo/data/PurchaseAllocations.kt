package io.nomoxcel.utxo.data

/** One purchase slice allocated to a group (may be partial). */
data class GroupPurchaseSlice(
    val purchase: Purchase,
    /** Sats received in the linked UTXO from this purchase. */
    val receivedSats: Long,
    /** Network fees (sats) consumed from this purchase on this assignment. */
    val feesSats: Long = 0L,
)

data class UnassignedPurchase(
    val purchase: Purchase,
    val unassignedSats: Long,
)

data class ReceivedAllocationInput(
    val purchaseId: String,
    val sats: Long,
)

data class GrossAllocationInput(
    val purchaseId: String,
    /** Total sats taken from this purchase (received in UTXO + this purchase's fee share). */
    val grossSats: Long,
)

/**
 * Split gross sats taken from each purchase into the sats that land in the UTXO
 * (received) and the network fee consumed from that purchase. Fees are split in
 * proportion to the gross sats taken from each purchase.
 *
 * received = gross − feeShare, so sum(received) = sum(gross) − totalFees, which
 * equals the actual on-chain UTXO amount.
 */
fun splitGrossWithFees(
    gross: List<GrossAllocationInput>,
    totalFeesSats: Long,
): List<PurchaseAllocation> {
    val withFees = attributeFeesProportionally(
        gross.map { ReceivedAllocationInput(it.purchaseId, it.grossSats) },
        totalFeesSats,
    )
    return withFees.map { allocation ->
        val fee = (allocation.feesSats ?: 0L).coerceAtLeast(0L)
        PurchaseAllocation(
            purchaseId = allocation.purchaseId,
            sats = (allocation.sats - fee).coerceAtLeast(0L),
            feesSats = fee,
        )
    }
}

fun attributeFeesProportionally(
    received: List<ReceivedAllocationInput>,
    totalFeesSats: Long,
): List<PurchaseAllocation> {
    val normalized = received.filter { it.sats > 0L }
    val fees = totalFeesSats.coerceAtLeast(0L)
    if (normalized.isEmpty()) return emptyList()
    if (fees == 0L) {
        return normalized.map { PurchaseAllocation(purchaseId = it.purchaseId, sats = it.sats, feesSats = 0L) }
    }
    val totalReceived = normalized.sumOf { it.sats }
    if (totalReceived <= 0L) {
        return normalized.map { PurchaseAllocation(purchaseId = it.purchaseId, sats = it.sats, feesSats = 0L) }
    }
    var assignedFees = 0L
    return normalized.mapIndexed { index, row ->
        val feeShare = if (index == normalized.lastIndex) {
            fees - assignedFees
        } else {
            kotlin.math.floor(fees.toDouble() * row.sats.toDouble() / totalReceived.toDouble()).toLong()
                .also { assignedFees += it }
        }
        PurchaseAllocation(purchaseId = row.purchaseId, sats = row.sats, feesSats = feeShare)
    }
}

fun resolveGroupAllocations(
    group: PurchaseGroup,
    purchasesById: Map<String, Purchase>,
): List<GroupPurchaseSlice> {
    val explicit = group.allocations
    if (!explicit.isNullOrEmpty()) {
        return explicit.mapNotNull { allocation ->
            if (allocation.sats <= 0L) return@mapNotNull null
            val purchase = purchasesById[allocation.purchaseId] ?: return@mapNotNull null
            GroupPurchaseSlice(
                purchase = purchase,
                receivedSats = allocation.sats,
                feesSats = (allocation.feesSats ?: 0L).coerceAtLeast(0L),
            )
        }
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
            if (slice.purchase.id == purchaseId) {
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
    return (purchase.btcAmountSats - consumed).coerceAtLeast(0L)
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
        resolveGroupAllocations(group, purchasesById).any { it.purchase.id == purchase.id }
    }
    val nextGroupId = containingGroups.singleOrNull()?.id
    return if (purchase.groupId == nextGroupId) purchase else purchase.copy(groupId = nextGroupId)
}

fun syncAllPurchaseGroupIds(
    purchases: List<Purchase>,
    groups: List<PurchaseGroup>,
): List<Purchase> = purchases.map { syncPurchaseGroupId(it, groups) }

data class AssignPurchasesBuildInput(
    val allocations: List<PurchaseAllocation>,
    val amountReceivedSats: Long,
    val feesSats: Long,
    val address: String?,
    val label: String?,
    val receivedAt: String?,
    val walletId: String,
    val fundId: String?,
)

fun buildAssignPurchasesToUtxo(
    allPurchases: List<Purchase>,
    existingGroups: List<PurchaseGroup>,
    input: AssignPurchasesBuildInput,
    timestamp: String,
): AssignPurchasesToUtxoResult {
    val normalizedGross = input.allocations.filter { it.sats > 0L }
    require(normalizedGross.isNotEmpty()) { "No purchase allocations provided" }

    val feesSats = input.feesSats.coerceAtLeast(0L)
    val totalGrossSats = normalizedGross.sumOf { it.sats }
    require(feesSats < totalGrossSats) {
        "Network fees must be less than the total sats taken from purchases"
    }
    val utxoAmountSats = totalGrossSats - feesSats
    require(utxoAmountSats == input.amountReceivedSats) {
        "UTXO amount must equal total sats taken from purchases minus network fees"
    }

    val purchasesById = allPurchases.associateBy { it.id }
    val allocationsWithFees = splitGrossWithFees(
        normalizedGross.map { GrossAllocationInput(it.purchaseId, it.sats) },
        feesSats,
    )

    for (allocation in allocationsWithFees) {
        val purchase = purchasesById[allocation.purchaseId]
            ?: throw IllegalArgumentException("Purchase ${allocation.purchaseId} not found")
        val remaining = unassignedSatsForPurchase(purchase, existingGroups)
        val consumed = allocation.sats + (allocation.feesSats ?: 0L)
        require(consumed <= remaining) {
            "Cannot take $consumed sats from ${purchase.exchange}; only $remaining unassigned"
        }
    }

    val totalReceivedSats = utxoAmountSats
    val totalUsdSpent = allocationsWithFees.sumOf { allocation ->
        val purchase = purchasesById.getValue(allocation.purchaseId)
        allocation.sats * (purchase.btcPriceUsd / 100_000_000.0)
    }
    val costBasisUsdPerBtc =
        if (totalReceivedSats > 0) totalUsdSpent / totalReceivedSats * 100_000_000.0 else 0.0

    val groupId = java.util.UUID.randomUUID().toString()
    val utxoId = "pending#${java.util.UUID.randomUUID()}"
    val purchaseIds = allocationsWithFees.map { it.purchaseId }.distinct()

    val newGroup = PurchaseGroup(
        id = groupId,
        name = "Assigned",
        purchaseIds = purchaseIds,
        allocations = allocationsWithFees,
        createdAt = timestamp,
    )
    val newUtxo = Utxo(
        id = utxoId,
        txid = "pending",
        vout = 0,
        amountSats = input.amountReceivedSats,
        label = input.label?.takeIf { it.isNotBlank() },
        walletId = input.walletId,
        address = input.address?.takeIf { it.isNotBlank() },
        costBasisUsd = costBasisUsdPerBtc,
        feesSats = feesSats,
        groupId = groupId,
        receivedAt = input.receivedAt?.takeIf { it.isNotBlank() },
        fundId = input.fundId?.takeIf { it.isNotBlank() },
    )
    val updatedPurchases = syncAllPurchaseGroupIds(allPurchases, existingGroups + newGroup)
    return AssignPurchasesToUtxoResult(
        utxoId = utxoId,
        newUtxo = newUtxo,
        newGroup = newGroup,
        purchases = updatedPurchases,
    )
}
