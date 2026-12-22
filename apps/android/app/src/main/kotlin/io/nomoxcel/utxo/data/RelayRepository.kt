package io.nomoxcel.utxo.data

/**
 * Abstracts read/write of app data to the user's relay(s).
 * Same semantics as Linux: fetch replaceable event by d-tag → decrypt → read/update → encrypt → publish.
 */
interface RelayRepository {
    suspend fun fetchPurchases(): Result<List<Purchase>>
    suspend fun addPurchase(purchase: Purchase): Result<Unit>
    suspend fun updatePurchase(purchase: Purchase): Result<Unit>
    suspend fun deletePurchase(purchaseId: String): Result<Unit>

    suspend fun fetchUtxos(): Result<List<Utxo>>
    suspend fun addUtxo(utxo: Utxo): Result<Unit>
    suspend fun updateUtxo(utxo: Utxo): Result<Unit>
    suspend fun deleteUtxo(utxoId: String): Result<Unit>

    suspend fun fetchWallets(): Result<List<Wallet>>
    suspend fun addWallet(wallet: Wallet): Result<Unit>

    suspend fun fetchFunds(): Result<List<Fund>>
    suspend fun addFund(fund: Fund): Result<Unit>

    suspend fun fetchPurchaseGroups(): Result<List<PurchaseGroup>>

    suspend fun fetchSpends(): Result<List<Spend>>
    suspend fun addSpend(spend: Spend): Result<Unit>
    suspend fun updateSpend(spend: Spend): Result<Unit>
    suspend fun deleteSpend(spendId: String): Result<Unit>

    /**
     * Fetch all app-data lists in a single relay round-trip and decrypt locally / via the signer.
     *
     * This avoids the 6× WebSocket connections (nsec mode) and 6× concurrent signer queries
     * (Amber mode) that fanning out per-list `fetchXxx()` would cause. Each per-list result is
     * independent so a single corrupt/undecryptable d-tag does not blank the other tabs.
     */
    suspend fun fetchAllAppData(): Result<AppDataSnapshot>

    /**
     * Assign purchase sats to a new UTXO: create group with per-purchase allocations, create UTXO,
     * sync group_id on purchases when fully allocated.
     */
    suspend fun assignPurchasesToUtxo(
        allocations: List<PurchaseAllocation>,
        amountReceivedSats: Long,
        feesSats: Long,
        address: String?,
        label: String?,
        receivedAt: String?,
        walletId: String,
        fundId: String? = null,
    ): Result<AssignPurchasesToUtxoResult>

    suspend fun saveTaxProfile(profile: TaxProfile): Result<Unit>
    suspend fun saveSavingsGoals(goals: List<SavingsGoal>): Result<Unit>

    /** Drain queued relay EVENT publishes (nsec: may run in background; Amber: needs foreground signer). */
    suspend fun flushPublishOutbox(): Result<Unit> = Result.success(Unit)
}
