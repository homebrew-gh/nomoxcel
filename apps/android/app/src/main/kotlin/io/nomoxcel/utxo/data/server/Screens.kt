package io.nomoxcel.utxo.data.server

import io.nomoxcel.utxo.data.AppData
import io.nomoxcel.utxo.data.CoinAsItWas
import io.nomoxcel.utxo.data.Fund
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.PurchaseAllocation
import io.nomoxcel.utxo.data.PurchaseGroup
import io.nomoxcel.utxo.data.SavingsGoal
import io.nomoxcel.utxo.data.SavingsGoalScope
import io.nomoxcel.utxo.data.SavingsGoalTargetUnit
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.SpendLot
import io.nomoxcel.utxo.data.TaxFilingStatus
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.Transfer
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.UtxoDisposal
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.syncAllPurchaseGroupIds
import kotlinx.serialization.json.JsonObject

/*
 * The server's rows in the shapes the screens draw, as the web app's `records.ts` does it. Nothing here
 * decides what is stored: the server does.
 */

private fun JsonObject.num(key: String): Double? = str(key)?.toDoubleOrNull()
private fun JsonObject.midnight(key: String): String? = str(key)?.let { "${it}T00:00:00.000Z" }
private fun JsonObject.id(): String = str("id").orEmpty()

private fun coin(row: JsonObject) = Utxo(
    id = row.id(),
    txid = row.str("txid") ?: "pending",
    vout = if (row.str("txid") == null) 0 else row.long("vout")?.toInt() ?: 0,
    amountSats = row.long("amount_sats") ?: 0L,
    label = row.str("label"),
    blockHeight = row.long("block_height")?.toInt(),
    derivationHint = row.str("derivation_hint"),
    walletId = row.str("wallet_id"),
    address = row.str("address"),
    costBasisUsd = row.num("cost_basis_usd_per_btc"),
    feesSats = row.long("fees_sats"),
    groupId = row.str("purchase_group_id"),
    receivedAt = row.midnight("received_date"),
    fundId = row.str("fund_id"),
)

private fun lot(row: JsonObject) = SpendLot(
    purchaseId = row.str("purchase_id"),
    acquiredAt = row.midnight("acquired_date"),
    sats = row.long("sats") ?: 0L,
    basisUsd = row.num("basis_usd") ?: 0.0,
    isFallback = row.isTrue("is_fallback") || row.str("purchase_id") == null,
)

/** Lines of something, by what they belong to, in their order. */
private fun Ledger.lines(type: String, of: String): Map<String, List<JsonObject>> =
    records(type).groupBy { it.str(of).orEmpty() }.mapValues { (_, l) -> l.sortedBy { it.long("position") ?: 0L } }

/** A coin as a sale or a move found it, with the transaction id it has by now. */
private fun Ledger.asItWas(line: JsonObject): CoinAsItWas {
    val snapshot = line["snapshot"] as? JsonObject
    val then = snapshot?.get("utxo") as? JsonObject
    val id = line.str("utxo_id").orEmpty()
    val was = if (then != null) coin(then) else Utxo(id, "pending", 0, line.long("amount_sats") ?: line.long("sats_disposed") ?: 0L)
    val live = record(id)?.let(::coin)
    return CoinAsItWas(
        utxo = was.copy(id = id, txid = live?.txid ?: was.txid, vout = live?.vout ?: was.vout),
        walletName = line.str("wallet_name") ?: snapshot?.str("wallet_name"),
        lots = snapshot?.objects("lots").orEmpty().map(::lot),
    )
}

fun Ledger.toScreens(): AppData {
    val coins = records("utxo")
    val held = coins.filter { it.str("status") == "held" }

    // A coin deleted here gives its purchases back at once, before the server has heard of it.
    val going = edits.filter { (_, e) -> e.deleted && e.type == "utxo" && e.stuck != Stuck.REFUSED }.keys.mapNotNull { rows[it]?.str("purchase_group_id") }.toSet()
    val allocations = lines("allocation", "purchase_group_id")
    val groups = records("purchase_group").filter { it.id() !in going }.map { g ->
        val its = allocations[g.id()].orEmpty().map { a ->
            PurchaseAllocation(
                purchaseId = a.str("purchase_id"),
                sats = a.long("sats") ?: 0L,
                feesSats = a.long("fees_sats") ?: 0L,
                acquiredAt = a.midnight("acquired_date"),
                basisUsdTotal = a.num("basis_usd_total"),
                isFallback = a.isTrue("is_fallback"),
            )
        }
        PurchaseGroup(g.id(), g.str("name").orEmpty(), its.mapNotNull { it.purchaseId }.distinct(), its, g.str("created_utc"))
    }
    val purchases = records("purchase").map { p ->
        Purchase(
            id = p.id(),
            exchange = p.str("exchange").orEmpty(),
            purchaseDate = p.midnight("purchase_date").orEmpty(),
            btcAmountSats = p.long("amount_sats") ?: 0L,
            btcPriceUsd = p.num("price_usd_per_btc") ?: 0.0,
            referenceNumber = p.str("reference_number"),
            usedElsewhereSats = p.long("used_elsewhere_sats") ?: 0L,
        )
    }

    val inputs = lines("spend_input", "spend_id")
    val lots = lines("spend_lot", "spend_input_id")
    val spends = records("spend").map { s ->
        val its = inputs[s.id()].orEmpty()
        val known = its.isNotEmpty() && its.all { it.long("sats_disposed") != null }
        Spend(
            id = s.id(),
            utxoIds = its.mapNotNull { it.str("utxo_id") },
            totalSats = s.long("total_sats") ?: 0L,
            sellPriceUsd = s.num("sell_price_usd_per_btc") ?: 0.0,
            exchangeVendor = s.str("exchange_vendor").orEmpty(),
            referenceNumber = s.str("reference_number"),
            spendDate = s.midnight("spend_date"),
            saleFeesUsd = s.num("sale_fees_usd"),
            utxoDisposals = if (!known) null else its.map { i ->
                UtxoDisposal(i.str("utxo_id").orEmpty(), i.long("sats_disposed")!!, i.num("basis_usd"), lots[i.id()].orEmpty().map(::lot))
            },
            memo = s.str("memo"),
            sources = its.map { asItWas(it) },
        )
    }

    val moved = lines("transfer_input", "transfer_id")
    val made = lines("transfer_output", "transfer_id")
    val transfers = records("transfer").map { t ->
        fun output(role: String) = made[t.id()].orEmpty().firstOrNull { it.str("role") == role }?.let { asItWas(it) }
        Transfer(
            id = t.id(), date = t.midnight("transfer_date").orEmpty(), label = t.str("label"), networkFeesSats = t.long("network_fees_sats") ?: 0L,
            sources = moved[t.id()].orEmpty().map { asItWas(it) }, destination = output("destination"), change = output("change"),
        )
    }

    val byName = compareBy<Pair<String, String>>({ it.second.lowercase() }, { it.first })
    return AppData(
        purchases = syncAllPurchaseGroupIds(purchases, groups),
        utxos = held.map(::coin),
        wallets = records("wallet").map { w -> Wallet(w.id(), w.str("name").orEmpty(), w.str("created_utc"), if (w.isTrue("is_archived")) w.str("archived_utc") ?: w.str("updated_utc") else null) }
            .sortedWith(compareBy(byName) { it.id to it.name }),
        funds = records("fund").map { f -> Fund(f.id(), f.str("name").orEmpty(), f.str("created_utc")) }.sortedWith(compareBy(byName) { it.id to it.name }),
        purchaseGroups = groups,
        spends = spends,
        transfers = transfers,
        savingsGoals = records("savings_goal").sortedBy { it.str("created_utc") }.map { g ->
            SavingsGoal(
                id = g.id(), name = g.str("name").orEmpty(),
                scope = SavingsGoalScope.entries.firstOrNull { it.wire == g.str("scope") } ?: SavingsGoalScope.Overall,
                fundId = g.str("fund_id"), walletId = g.str("wallet_id"),
                targetUnit = SavingsGoalTargetUnit.entries.firstOrNull { it.wire == g.str("target_unit") } ?: SavingsGoalTargetUnit.Usd,
                targetValue = g.num("target_value") ?: 0.0, createdAt = g.str("created_utc"),
            )
        },
        taxProfile = records("tax_profile").firstOrNull()?.let { t ->
            TaxProfile(
                filingStatus = TaxFilingStatus.entries.firstOrNull { it.wire == t.str("filing_status") } ?: TaxFilingStatus.Single,
                taxableOrdinaryIncomeUsd = t.num("taxable_ordinary_income_usd") ?: 0.0,
                state = t.str("state").orEmpty(),
                taxRulesYear = t.long("tax_rules_year")?.toInt() ?: 0,
                stateCapGainsRatePct = t.num("state_cap_gains_rate_pct"), stateRateLabel = t.str("state_rate_label"),
                localCapGainsRatePct = t.num("local_cap_gains_rate_pct"), localRateLabel = t.str("local_rate_label"),
                rateNotes = t.str("rate_notes"),
                applyMdCapGainsSurtax = t.str("apply_md_cap_gains_surtax") != "false",
            )
        },
    )
}
