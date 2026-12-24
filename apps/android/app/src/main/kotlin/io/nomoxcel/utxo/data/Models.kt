package io.nomoxcel.utxo.data

/*
 * The shapes the screens draw. They are made from the server's rows by [toScreens]; nothing here is stored.
 * Dates are ISO instants at midnight UTC. Dollars are doubles here, for showing and for estimates only:
 * what goes to the server is decimal text.
 */

/** Sats from one purchase assigned to a UTXO via its purchase group. With no purchase, a basis typed in by hand. */
data class PurchaseAllocation(
    val purchaseId: String?,
    val sats: Long,
    val feesSats: Long? = null,
    val acquiredAt: String? = null,
    val basisUsdTotal: Double? = null,
    val isFallback: Boolean = false,
)

/** Single purchase record (exchange buy). */
data class Purchase(
    val id: String,
    val exchange: String,
    val purchaseDate: String,
    val btcAmountSats: Long,
    val btcPriceUsd: Double,
    val referenceNumber: String? = null,
    /** Set only when the whole purchase is in this one group. */
    val groupId: String? = null,
    /** Sats of it that went into coins this app never had. */
    val usedElsewhereSats: Long = 0L,
)

/** A coin that is held, or, in a sale or a move, one as it was then. */
data class Utxo(
    val id: String,
    val txid: String,
    val vout: Int,
    val amountSats: Long,
    val label: String? = null,
    val blockHeight: Int? = null,
    val derivationHint: String? = null,
    val walletId: String? = null,
    val address: String? = null,
    /** Per BTC. */
    val costBasisUsd: Double? = null,
    val feesSats: Long? = null,
    val groupId: String? = null,
    val receivedAt: String? = null,
    val fundId: String? = null,
) {
    /** What a person knows it by. */
    val shownName: String get() = listOf(label, address).firstOrNull { !it.isNullOrBlank() } ?: "Unnamed coin"
}

data class Wallet(val id: String, val name: String, val createdAt: String? = null, val archivedAt: String? = null)

data class Fund(val id: String, val name: String, val createdAt: String? = null)

/** The purchases behind one coin. */
data class PurchaseGroup(
    val id: String,
    val name: String,
    val purchaseIds: List<String>,
    /** Per-purchase sats assigned to the linked UTXO. When absent, [purchaseIds] are fully allocated. */
    val allocations: List<PurchaseAllocation>? = null,
    val createdAt: String? = null,
)

/** What was sold of one lot, as the server worked it out when the sale was recorded. */
data class SpendLot(val purchaseId: String?, val acquiredAt: String?, val sats: Long, val basisUsd: Double, val isFallback: Boolean)

/** One coin in a sale. */
data class UtxoDisposal(
    val utxoId: String,
    val satsDisposed: Long,
    val costBasisUsd: Double? = null,
    val lots: List<SpendLot> = emptyList(),
)

/** A coin as a sale or a move found it, with the lots it had then. */
data class CoinAsItWas(val utxo: Utxo, val walletName: String?, val lots: List<SpendLot>)

/** Single spend record (sale/disposal of UTXOs). */
data class Spend(
    val id: String,
    val utxoIds: List<String>,
    val totalSats: Long,
    val sellPriceUsd: Double,
    val exchangeVendor: String,
    val referenceNumber: String? = null,
    val spendDate: String? = null,
    val saleFeesUsd: Double? = null,
    /** Null for an old sale that only named its coins. */
    val utxoDisposals: List<UtxoDisposal>? = null,
    val memo: String? = null,
    val sources: List<CoinAsItWas> = emptyList(),
)

/** Coins moved between the owner's own wallets. */
data class Transfer(
    val id: String,
    val date: String,
    val label: String?,
    val networkFeesSats: Long,
    val sources: List<CoinAsItWas>,
    val destination: CoinAsItWas?,
    val change: CoinAsItWas?,
)

enum class TaxFilingStatus(val wire: String) { Single("single"), MarriedJoint("married_joint") }

data class TaxProfile(
    val filingStatus: TaxFilingStatus,
    val taxableOrdinaryIncomeUsd: Double,
    val state: String,
    val taxRulesYear: Int,
    val stateCapGainsRatePct: Double? = null,
    val stateRateLabel: String? = null,
    val localCapGainsRatePct: Double? = null,
    val localRateLabel: String? = null,
    val rateNotes: String? = null,
    val applyMdCapGainsSurtax: Boolean = true,
)

enum class SavingsGoalScope(val wire: String) { Overall("overall"), Fund("fund"), Wallet("wallet") }

enum class SavingsGoalTargetUnit(val wire: String) { Usd("usd"), Btc("btc") }

data class SavingsGoal(
    val id: String,
    val name: String,
    val scope: SavingsGoalScope,
    val fundId: String? = null,
    val walletId: String? = null,
    val targetUnit: SavingsGoalTargetUnit,
    val targetValue: Double,
    val createdAt: String? = null,
)

/** Everything the screens draw. */
data class AppData(
    val purchases: List<Purchase> = emptyList(),
    val utxos: List<Utxo> = emptyList(),
    val wallets: List<Wallet> = emptyList(),
    val funds: List<Fund> = emptyList(),
    val purchaseGroups: List<PurchaseGroup> = emptyList(),
    val spends: List<Spend> = emptyList(),
    val transfers: List<Transfer> = emptyList(),
    val savingsGoals: List<SavingsGoal> = emptyList(),
    val taxProfile: TaxProfile? = null,
)
