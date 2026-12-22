package io.nomoxcel.utxo.data

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.Instant

/**
 * In-memory implementation for UI development. Data is lost on process death.
 * Replace with NostrRelayRepository when NIP-42/NIP-44 sync is implemented.
 */
class StubRelayRepository : RelayRepository {
    private val _purchases = MutableStateFlow<List<Purchase>>(emptyList())
    val purchases: StateFlow<List<Purchase>> = _purchases.asStateFlow()

    private val _utxos = MutableStateFlow<List<Utxo>>(emptyList())
    val utxos: StateFlow<List<Utxo>> = _utxos.asStateFlow()

    private val _wallets = MutableStateFlow<List<Wallet>>(emptyList())
    val wallets: StateFlow<List<Wallet>> = _wallets.asStateFlow()

    private val _funds = MutableStateFlow<List<Fund>>(emptyList())
    val funds: StateFlow<List<Fund>> = _funds.asStateFlow()

    private val _purchaseGroups = MutableStateFlow<List<PurchaseGroup>>(emptyList())
    val purchaseGroups: StateFlow<List<PurchaseGroup>> = _purchaseGroups.asStateFlow()

    private val _spends = MutableStateFlow<List<Spend>>(emptyList())
    val spends: StateFlow<List<Spend>> = _spends.asStateFlow()

    private val _taxProfile = MutableStateFlow<TaxProfile?>(null)
    private val _savingsGoals = MutableStateFlow<List<SavingsGoal>>(emptyList())

    override suspend fun fetchPurchases(): Result<List<Purchase>> {
        delay(150)
        return Result.success(_purchases.value)
    }

    override suspend fun addPurchase(purchase: Purchase): Result<Unit> {
        delay(150)
        _purchases.value = _purchases.value + purchase
        return Result.success(Unit)
    }

    override suspend fun updatePurchase(purchase: Purchase): Result<Unit> {
        delay(150)
        _purchases.value = _purchases.value.map { if (it.id == purchase.id) purchase else it }
        return Result.success(Unit)
    }

    override suspend fun deletePurchase(purchaseId: String): Result<Unit> {
        delay(150)
        _purchases.value = _purchases.value.filter { it.id != purchaseId }
        return Result.success(Unit)
    }

    override suspend fun fetchUtxos(): Result<List<Utxo>> {
        delay(150)
        return Result.success(_utxos.value)
    }

    override suspend fun addUtxo(utxo: Utxo): Result<Unit> {
        delay(150)
        _utxos.value = _utxos.value + utxo
        return Result.success(Unit)
    }

    override suspend fun updateUtxo(utxo: Utxo): Result<Unit> {
        delay(150)
        _utxos.value = _utxos.value.map { if (it.id == utxo.id) utxo else it }
        return Result.success(Unit)
    }

    override suspend fun deleteUtxo(utxoId: String): Result<Unit> {
        delay(150)
        val removed = _utxos.value.find { it.id == utxoId }
        if (removed != null) {
            val groupId = removed.groupId
            _utxos.value = _utxos.value.filter { it.id != utxoId }
            if (groupId != null) {
                _purchaseGroups.value = _purchaseGroups.value.filter { it.id != groupId }
                _purchases.value = _purchases.value.map { p ->
                    if (p.groupId == groupId) p.copy(groupId = null) else p
                }
            }
        }
        return Result.success(Unit)
    }

    override suspend fun fetchWallets(): Result<List<Wallet>> {
        delay(100)
        return Result.success(_wallets.value)
    }

    override suspend fun addWallet(wallet: Wallet): Result<Unit> {
        delay(100)
        _wallets.value = _wallets.value + wallet
        return Result.success(Unit)
    }

    override suspend fun fetchFunds(): Result<List<Fund>> {
        delay(100)
        return Result.success(_funds.value)
    }

    override suspend fun addFund(fund: Fund): Result<Unit> {
        delay(100)
        _funds.value = _funds.value + fund
        return Result.success(Unit)
    }

    override suspend fun fetchSpends(): Result<List<Spend>> {
        delay(100)
        return Result.success(_spends.value)
    }

    override suspend fun addSpend(spend: Spend): Result<Unit> {
        delay(100)
        val (newUtxos, finalSpend) = applySpendToUtxos(spend, _utxos.value, _purchases.value).getOrElse {
            return Result.failure(it)
        }
        _utxos.value = newUtxos
        _spends.value = _spends.value + finalSpend
        return Result.success(Unit)
    }

    override suspend fun updateSpend(spend: Spend): Result<Unit> {
        delay(100)
        val list = _spends.value
        if (list.none { it.id == spend.id }) return Result.failure(IllegalArgumentException("Spend not found"))
        _spends.value = list.map { if (it.id == spend.id) spend else it }
        return Result.success(Unit)
    }

    override suspend fun deleteSpend(spendId: String): Result<Unit> {
        delay(100)
        val spend = _spends.value.find { it.id == spendId }
            ?: return Result.failure(IllegalArgumentException("Spend not found"))
        val restored = reverseSpendOnUtxos(spend, _utxos.value).getOrElse { return Result.failure(it) }
        _utxos.value = restored
        _spends.value = _spends.value.filter { it.id != spendId }
        return Result.success(Unit)
    }

    override suspend fun fetchPurchaseGroups(): Result<List<PurchaseGroup>> {
        delay(100)
        return Result.success(_purchaseGroups.value)
    }

    override suspend fun fetchAllAppData(): Result<AppDataSnapshot> {
        delay(150)
        return Result.success(
            AppDataSnapshot(
                purchases = Result.success(_purchases.value),
                utxos = Result.success(_utxos.value),
                wallets = Result.success(_wallets.value),
                funds = Result.success(_funds.value),
                purchaseGroups = Result.success(_purchaseGroups.value),
                spends = Result.success(_spends.value),
                taxProfile = Result.success(_taxProfile.value),
                savingsGoals = Result.success(_savingsGoals.value),
            ),
        )
    }

    override suspend fun saveTaxProfile(profile: TaxProfile): Result<Unit> {
        delay(100)
        _taxProfile.value = profile
        return Result.success(Unit)
    }

    override suspend fun saveSavingsGoals(goals: List<SavingsGoal>): Result<Unit> {
        delay(100)
        _savingsGoals.value = goals
        return Result.success(Unit)
    }

    override suspend fun assignPurchasesToUtxo(
        allocations: List<PurchaseAllocation>,
        amountReceivedSats: Long,
        feesSats: Long,
        address: String?,
        label: String?,
        receivedAt: String?,
        walletId: String,
        fundId: String?,
    ): Result<AssignPurchasesToUtxoResult> {
        delay(200)
        val purchases = _purchases.value
        val now = Instant.now().toString()
        val built = runCatching {
            buildAssignPurchasesToUtxo(
                allPurchases = purchases,
                existingGroups = _purchaseGroups.value,
                input = AssignPurchasesBuildInput(
                    allocations = allocations,
                    amountReceivedSats = amountReceivedSats,
                    feesSats = feesSats,
                    address = address,
                    label = label,
                    receivedAt = receivedAt,
                    walletId = walletId,
                    fundId = fundId,
                ),
                timestamp = now,
            )
        }.getOrElse { return Result.failure(it) }
        _purchaseGroups.value = _purchaseGroups.value + built.newGroup
        _utxos.value = _utxos.value + built.newUtxo
        _purchases.value = built.purchases
        return Result.success(built)
    }
}
