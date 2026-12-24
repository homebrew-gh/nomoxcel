package io.nomoxcel.utxo.data.server

import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.SavingsGoal
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.ui.parseDateToInstant
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.math.BigDecimal
import java.time.ZoneOffset
import java.util.UUID

/** Something a person has to put right; the message is for them. */
class Problem(message: String) : Exception(message)

/** Part of a purchase that goes into a new coin, before the network fee. */
data class Taken(val purchaseId: String, val sats: Long)

/** A dollar figure as text, digit for digit what the number says, never as `1e-7`. */
internal fun decimal(n: Double): String {
    if (!n.isFinite()) throw Problem("Enter a valid amount.")
    return BigDecimal(n.toString()).stripTrailingZeros().toPlainString()
}

private fun words(v: String?): String? = v?.trim()?.ifEmpty { null }
private fun day(v: String?): String? {
    val typed = words(v) ?: return null
    val at = parseDateToInstant(typed) ?: throw Problem("Use YYYY-MM-DD for the date.")
    return at.atOffset(ZoneOffset.UTC).toLocalDate().toString()
}
private fun s(v: String?): JsonElement = v?.let(::JsonPrimitive) ?: JsonNull

private const val PREFIX = "validation error: "
/** What the server's word for a wrong field means to the person who filled in the form, as the web app says it. */
private val WRONG = mapOf(
    "received_date" to "One of these coins has no received date, and part of it has no purchase behind it. Add the date it was received first, so that a later sale knows its age.",
    "purchases" to "That is more than is left of one of these purchases.",
    "fees_sats" to "The network fee is too large for the sats taken.",
    "amount_sats" to "That amount doesn't fit.",
    "wallet_id" to "Pick a wallet that isn't archived.",
    "utxo_ids" to "These coins belong to different people, or one is private and another is shared. Do them separately.",
    "unknown record reference" to "Something this names isn't there any more. Refresh, then try again."
)

private const val PURCHASE_USED = "This purchase can't be deleted: a coin or a sale came from it. Delete that coin, or undo that sale, first."
private const val COIN_USED = "This coin can't be deleted: it is part of a sale or a move. Undo that first."
private const val LATER_FIRST = "This can't be undone: a coin in it was sold, moved or changed since. Undo the later one first."

/** The server's refusal, for a person. */
internal fun explainCode(code: String): String = if (!code.startsWith(PREFIX)) "Your server didn't accept this (${code.replace('_', ' ')})."
else code.removePrefix(PREFIX).let { WRONG[it] ?: "The server didn't accept this field: ${it.replace('_', ' ')}." }

/**
 * Everything the phone's screens can change. Simple edits are kept on the phone at once and sent when the
 * server can be reached. Assigning, selling and undoing need the server now, and throw [Problem] when they
 * can't be done.
 */
class Changes(private val store: RecordStore, private val net: () -> Sender?) {
    private val ledger get() = store.ledger.value

    // ---- Simple edits ----

    private fun purchase(p: Purchase): Map<String, JsonElement> = mapOf(
        "exchange" to s(p.exchange.trim()), "purchase_date" to s(day(p.purchaseDate)), "amount_sats" to JsonPrimitive(p.btcAmountSats),
        "price_usd_per_btc" to s(decimal(p.btcPriceUsd)), "reference_number" to s(words(p.referenceNumber))
    )
    suspend fun addPurchase(p: Purchase) { store.create("purchase", purchase(p)) }
    suspend fun updatePurchase(p: Purchase) = store.edit(p.id, purchase(p))
    suspend fun deletePurchase(id: String) {
        val own = ledger.idOf(id)
        val used = (ledger.records("allocation") + ledger.records("spend_lot")).any { it.str("purchase_id") == own }
        if (used || (ledger.record(own)?.long("used_elsewhere_sats") ?: 0L) > 0L) throw Problem(PURCHASE_USED)
        store.delete(id)
    }

    /** Where a coin is and what it's called. Its amount comes from its purchases. */
    suspend fun updateCoin(u: Utxo) = store.edit(u.id, mapOf(
        "address" to s(words(u.address)), "label" to s(words(u.label)), "received_date" to s(day(u.receivedAt)), "wallet_id" to s(words(u.walletId)), "fund_id" to s(words(u.fundId))
    ))
    suspend fun deleteCoin(id: String) {
        val own = ledger.idOf(id)
        if (listOf("spend_input", "transfer_input", "transfer_output").any { t -> ledger.records(t).any { it.str("utxo_id") == own } }) throw Problem(COIN_USED)
        store.delete(id)
    }

    /** What a sale is called and what it fetched. The coins in it stay as they are. */
    suspend fun updateSale(x: Spend) = store.edit(x.id, sale(x))
    private fun sale(x: Spend): Map<String, JsonElement> = mapOf(
        "sell_price_usd_per_btc" to s(decimal(x.sellPriceUsd)), "sale_fees_usd" to s(x.saleFeesUsd?.let(::decimal)), "exchange_vendor" to s(x.exchangeVendor.trim()),
        "reference_number" to s(words(x.referenceNumber)), "spend_date" to s(day(x.spendDate)), "memo" to s(words(x.memo))
    )

    suspend fun addWallet(name: String) { store.create("wallet", mapOf("name" to s(name.trim()))) }
    suspend fun addFund(name: String) { store.create("fund", mapOf("name" to s(name.trim()))) }

    /** The screen hands over the whole list; only what differs is kept. */
    suspend fun saveGoals(goals: List<SavingsGoal>) {
        val kept = goals.map { ledger.idOf(it.id) }.toSet()
        ledger.records("savings_goal").mapNotNull { it.str("id") }.filter { it !in kept }.forEach { store.delete(it) }
        for (g in goals) {
            val cols = mapOf(
                "name" to s(g.name.trim()), "scope" to s(g.scope.wire), "fund_id" to s(g.fundId), "wallet_id" to s(g.walletId),
                "target_unit" to s(g.targetUnit.wire), "target_value" to s(decimal(g.targetValue))
            )
            if (ledger.record(g.id) != null) store.edit(g.id, cols) else store.create("savings_goal", cols)
        }
    }

    suspend fun saveTaxProfile(p: TaxProfile) {
        fun rate(v: Double?): JsonElement = v?.let(::JsonPrimitive) ?: JsonNull
        val cols = mapOf(
            "filing_status" to s(p.filingStatus.wire), "taxable_ordinary_income_usd" to s(decimal(p.taxableOrdinaryIncomeUsd)), "state" to s(p.state),
            "tax_rules_year" to JsonPrimitive(p.taxRulesYear), "state_cap_gains_rate_pct" to rate(p.stateCapGainsRatePct), "state_rate_label" to s(words(p.stateRateLabel)),
            "local_cap_gains_rate_pct" to rate(p.localCapGainsRatePct), "local_rate_label" to s(words(p.localRateLabel)), "rate_notes" to s(words(p.rateNotes)),
            "apply_md_cap_gains_surtax" to JsonPrimitive(p.applyMdCapGainsSurtax)
        )
        val mine = ledger.records("tax_profile").firstOrNull()?.str("id")
        if (mine != null) store.edit(mine, cols) else store.create("tax_profile", cols)
    }

    // ---- What the server works out ----

    suspend fun assign(taken: List<Taken>, feesSats: Long, address: String?, label: String?, received: String?, walletId: String, fundId: String?) {
        val date = day(received)
        val key = listOf("assign", taken, feesSats, words(address), words(label), date, walletId, fundId).toString()
        operate("utxos/assign", key) { id ->
            buildJsonObject {
                put("purchases", buildJsonArray { taken.forEach { t -> add(buildJsonObject { put("purchase_id", id(t.purchaseId)); put("gross_sats", t.sats) }) } })
                put("fees_sats", feesSats); put("wallet_id", id(walletId)); put("fund_id", s(fundId?.let(id)))
                put("label", s(words(label))); put("address", s(words(address))); put("received_date", s(date))
            }
        }
    }

    suspend fun sell(x: Spend) {
        val parts = x.utxoDisposals.orEmpty().map { it.utxoId to it.satsDisposed }
        val cols = sale(x)
        operate("spends", listOf("sell", parts, cols).toString()) { id ->
            JsonObject(cols + ("inputs" to buildJsonArray {
                parts.forEach { (coin, sats) -> add(buildJsonObject { put("utxo_id", id(coin)); put("sats", sats); put("expected_version", versionOf(id(coin))) }) }
            }))
        }
    }

    suspend fun undoSale(id: String) = operate("spends/${ledger.idOf(id)}/undo", null, LATER_FIRST) { own -> buildJsonObject { put("expected_version", versionOf(own(id))) } }

    private fun versionOf(id: String): Long = ledger.rows[id]?.version ?: throw Problem("This isn't there any more. Refresh to see the latest.")

    /**
     * Names one thing a person is doing, so that trying the same again after a lost answer finds what the
     * first try made. Forgotten once it worked: the same thing entered again on purpose is a new one.
     */
    private val tries = mutableMapOf<String, String>()

    private suspend fun operate(path: String, key: String?, conflict: String = "One of these changed since. Look again, then try once more.", body: (id: (String) -> String) -> JsonObject) {
        val http = net() ?: throw Problem("Sign in to your server first.")
        try {
            store.operate(http, path, key?.let { tries.getOrPut(it) { UUID.randomUUID().toString() } }, body)
            key?.let(tries::remove)
        } catch (e: Unreachable) {
            throw Problem("This needs your server. ${e.explain()} Nothing was changed on this phone.")
        } catch (e: ApiError) {
            throw Problem(when (e.status) {
                401 -> "Your sign-in has ended. Sign in again, then try once more."
                409 -> conflict
                else -> explainCode(e.code.ifEmpty { e.status.toString() })
            })
        }
    }
}

// ---- Changes that wait for a person ----

/** One field that was changed in two places. */
data class Difference(val field: String, val mine: String, val theirs: String)

/** A change made on this phone that needs the person to choose. */
data class StuckChange(val id: String, val name: String, val what: String, val differences: List<Difference>, val keep: String, val drop: String)

private val KINDS = mapOf(
    "wallet" to "Wallet", "fund" to "Fund", "purchase" to "Purchase", "utxo" to "Coin", "spend" to "Sale", "savings_goal" to "Goal", "tax_profile" to "Tax profile"
)

fun Ledger.stuckChanges(): List<StuckChange> = edits.filterValues { it.stuck != null }.map { (id, e) -> describe(id, e) }

private fun Ledger.describe(id: String, e: Edit): StuckChange {
    val now = rows[id] ?: e.last ?: JsonObject(emptyMap())
    val row = JsonObject(now + e.want)
    val name = when (e.type) {
        "purchase" -> listOfNotNull(row.str("exchange"), row.str("purchase_date")).joinToString(", ")
        "spend" -> listOfNotNull(row.str("exchange_vendor"), row.str("spend_date")).joinToString(", ")
        "utxo" -> row.str("label") ?: row.str("address")
        else -> row.str("name")
    }?.ifBlank { null }
    fun shown(column: String, v: JsonElement?): String {
        val text = v.text() ?: return "Empty"
        return when {
            text == "true" -> "Yes"
            text == "false" -> "No"
            column.endsWith("_id") -> record(text)?.str("name") ?: "Another record"
            else -> text.ifEmpty { "Empty" }
        }
    }
    val refused = when {
        e.code != "conflict" && !e.code.startsWith("409") -> explainCode(e.code)
        e.type == "purchase" && e.deleted -> PURCHASE_USED
        e.type == "utxo" && e.deleted -> COIN_USED
        else -> "Your server didn't accept this change: something else depends on it."
    }
    val (what, keep, drop) = when (e.stuck) {
        Stuck.DELETED_THERE -> Triple("You changed this here, and it was deleted elsewhere.", "Bring it back", "Leave it deleted")
        Stuck.CHANGED_THERE -> Triple("You deleted this here, and it was changed elsewhere.", "Delete it", "Keep it")
        Stuck.REFUSED -> Triple(refused, "Try again", "Undo my change")
        else -> Triple("This was changed here and elsewhere.", "Keep mine", "Use theirs")
    }
    val differences = e.clashing.map { c -> Difference(c.removeSuffix("_id").replace('_', ' ').replaceFirstChar(Char::uppercase), shown(c, e.want[c]), shown(c, now[c])) }
    return StuckChange(id, listOfNotNull(KINDS[e.type], name).joinToString(": "), what, differences, keep, drop)
}
