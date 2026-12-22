package io.nomoxcel.utxo.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Sats from one purchase assigned to a UTXO via its purchase group. */
@Serializable
data class PurchaseAllocation(
    @SerialName("purchase_id") val purchaseId: String,
    val sats: Long,
    @SerialName("fees_sats") val feesSats: Long? = null,
)

/** Single purchase record (exchange buy). Matches DATA_MODEL.md and Linux types. */
@Serializable
data class Purchase(
    val id: String,
    val exchange: String,
    @SerialName("purchase_date") val purchaseDate: String,
    @SerialName("btc_amount_sats") val btcAmountSats: Long,
    @SerialName("btc_price_usd") val btcPriceUsd: Double,
    @SerialName("reference_number") val referenceNumber: String? = null,
    @SerialName("group_id") val groupId: String? = null,
)

/** Payload for d-tag io.nomoxcel.utxo.purchases (kind 30078). Legacy: single event with full list. */
@Serializable
data class PurchaseListPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val purchases: List<Purchase>,
)

/** Chunked mode: manifest event when list exceeds NIP-44 size limit. */
@Serializable
data class PurchaseListManifest(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    @SerialName("chunk_count") val chunkCount: Int,
)

/** One chunk of purchases (d-tag io.nomoxcel.utxo.purchases.0, .1, ...). */
@Serializable
data class PurchaseListChunk(
    val v: Int,
    val index: Int,
    val purchases: List<Purchase>,
)

/** Target JSON size per chunk (~50 KB to stay under NIP-44 ~65 KB). */
const val PURCHASES_CHUNK_TARGET_JSON_BYTES = 50_000

/** Single UTXO record. Matches DATA_MODEL.md (schema v2). */
@Serializable
data class Utxo(
    val id: String,
    val txid: String,
    val vout: Int,
    @SerialName("amount_sats") val amountSats: Long,
    val label: String? = null,
    @SerialName("block_height") val blockHeight: Int? = null,
    @SerialName("derivation_hint") val derivationHint: String? = null,
    @SerialName("wallet_id") val walletId: String? = null,
    val address: String? = null,
    @SerialName("cost_basis_usd") val costBasisUsd: Double? = null,
    @SerialName("fees_sats") val feesSats: Long? = null,
    @SerialName("group_id") val groupId: String? = null,
    @SerialName("received_at") val receivedAt: String? = null,
    @SerialName("fund_id") val fundId: String? = null,
)

/** Payload for d-tag io.nomoxcel.utxo.utxos (kind 30078). */
@Serializable
data class UtxoListPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val utxos: List<Utxo>,
)

/** Single wallet. Matches DATA_MODEL.md (io.nomoxcel.utxo.wallets). */
@Serializable
data class Wallet(
    val id: String,
    val name: String,
    @SerialName("created_at") val createdAt: String? = null,
)

/** Payload for d-tag io.nomoxcel.utxo.wallets (kind 30078). */
@Serializable
data class WalletListPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val wallets: List<Wallet>,
)

/** Purchase group (assignable to UTXO). Matches DATA_MODEL.md (io.nomoxcel.utxo.purchase_groups). */
@Serializable
data class PurchaseGroup(
    val id: String,
    val name: String,
    @SerialName("purchase_ids") val purchaseIds: List<String>,
    /** Per-purchase sats assigned to the linked UTXO. When absent, [purchaseIds] are fully allocated. */
    val allocations: List<PurchaseAllocation>? = null,
    @SerialName("created_at") val createdAt: String? = null,
)

/** Snapshot after assigning purchases to a new UTXO (optimistic UI + background relay reconcile). */
data class AssignPurchasesToUtxoResult(
    val utxoId: String,
    val newUtxo: Utxo,
    val newGroup: PurchaseGroup,
    val purchases: List<Purchase>,
)

/**
 * Snapshot of all app-data lists fetched in a single relay round-trip.
 *
 * Each field is a per-list [Result] so a partial failure (e.g. one d-tag fails to parse) does
 * not lose the lists that did succeed. The repository always reads/decrypts in one pass to
 * avoid 6× WebSocket connections / 6× concurrent signer queries.
 */
enum class TaxFilingStatus {
    @SerialName("single") Single,
    @SerialName("married_joint") MarriedJoint,
}

@Serializable
data class TaxProfile(
    @SerialName("filing_status") val filingStatus: TaxFilingStatus,
    @SerialName("taxable_ordinary_income_usd") val taxableOrdinaryIncomeUsd: Double,
    val state: String,
    @SerialName("tax_rules_year") val taxRulesYear: Int,
    @SerialName("state_cap_gains_rate_pct") val stateCapGainsRatePct: Double? = null,
    @SerialName("state_rate_label") val stateRateLabel: String? = null,
    @SerialName("local_cap_gains_rate_pct") val localCapGainsRatePct: Double? = null,
    @SerialName("local_rate_label") val localRateLabel: String? = null,
    @SerialName("rate_notes") val rateNotes: String? = null,
    @SerialName("apply_md_cap_gains_surtax") val applyMdCapGainsSurtax: Boolean = true,
)

@Serializable
data class TaxProfilePayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    @SerialName("filing_status") val filingStatus: TaxFilingStatus,
    @SerialName("taxable_ordinary_income_usd") val taxableOrdinaryIncomeUsd: Double,
    val state: String,
    @SerialName("tax_rules_year") val taxRulesYear: Int,
    @SerialName("state_cap_gains_rate_pct") val stateCapGainsRatePct: Double? = null,
    @SerialName("state_rate_label") val stateRateLabel: String? = null,
    @SerialName("local_cap_gains_rate_pct") val localCapGainsRatePct: Double? = null,
    @SerialName("local_rate_label") val localRateLabel: String? = null,
    @SerialName("rate_notes") val rateNotes: String? = null,
    @SerialName("apply_md_cap_gains_surtax") val applyMdCapGainsSurtax: Boolean? = null,
)

enum class SavingsGoalScope {
    @SerialName("overall") Overall,
    @SerialName("fund") Fund,
    @SerialName("wallet") Wallet,
}

enum class SavingsGoalTargetUnit {
    @SerialName("usd") Usd,
    @SerialName("btc") Btc,
}

@Serializable
data class SavingsGoal(
    val id: String,
    val name: String,
    val scope: SavingsGoalScope,
    @SerialName("fund_id") val fundId: String? = null,
    @SerialName("wallet_id") val walletId: String? = null,
    @SerialName("target_unit") val targetUnit: SavingsGoalTargetUnit,
    @SerialName("target_value") val targetValue: Double,
    @SerialName("created_at") val createdAt: String? = null,
)

@Serializable
data class SavingsGoalsPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val goals: List<SavingsGoal>,
)

data class AppDataSnapshot(
    val purchases: Result<List<Purchase>>,
    val utxos: Result<List<Utxo>>,
    val wallets: Result<List<Wallet>>,
    val funds: Result<List<Fund>>,
    val purchaseGroups: Result<List<PurchaseGroup>>,
    val spends: Result<List<Spend>>,
    val taxProfile: Result<TaxProfile?>,
    val savingsGoals: Result<List<SavingsGoal>>,
)

/** Payload for d-tag io.nomoxcel.utxo.purchase_groups (kind 30078). */
@Serializable
data class PurchaseGroupListPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val groups: List<PurchaseGroup>,
)

/** Single fund (e.g. Emergency Fund, House Fund). Matches DATA_MODEL.md (io.nomoxcel.utxo.funds). */
@Serializable
data class Fund(
    val id: String,
    val name: String,
    @SerialName("created_at") val createdAt: String? = null,
)

/** Payload for d-tag io.nomoxcel.utxo.funds (kind 30078). */
@Serializable
data class FundListPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val funds: List<Fund>,
)

/** One row of a spend: how many sats were disposed from a logical UTXO/lot. */
@Serializable
data class UtxoDisposal(
    @SerialName("utxo_id") val utxoId: String,
    @SerialName("sats_disposed") val satsDisposed: Long,
    /** USD basis allocated to this disposal at save time (proportional to sats / lot size). */
    @SerialName("cost_basis_usd") val costBasisUsd: Double? = null,
)

/** Single spend record (sale/disposal of UTXOs). */
@Serializable
data class Spend(
    val id: String,
    @SerialName("utxo_ids") val utxoIds: List<String>,
    @SerialName("total_sats") val totalSats: Long,
    @SerialName("sell_price_usd") val sellPriceUsd: Double,
    @SerialName("exchange_vendor") val exchangeVendor: String,
    @SerialName("reference_number") val referenceNumber: String? = null,
    @SerialName("spend_date") val spendDate: String? = null,
    @SerialName("sale_fees_usd") val saleFeesUsd: Double? = null,
    /**
     * Per-UTXO sats disposed. When present, [total_sats] must equal the sum. When null/empty (legacy data),
     * clients infer full disposal of listed [utxo_ids] using [total_sats] heuristics.
     */
    @SerialName("utxo_disposals") val utxoDisposals: List<UtxoDisposal>? = null,
    @SerialName("memo") val memo: String? = null,
)

/** Payload for d-tag io.nomoxcel.utxo.spends (kind 30078). */
@Serializable
data class SpendListPayload(
    val v: Int,
    @SerialName("updated_at") val updatedAt: String,
    val spends: List<Spend>,
)
