package io.nomoxcel.utxo.data

import io.nomoxcel.utxo.data.server.long
import io.nomoxcel.utxo.data.server.objects
import io.nomoxcel.utxo.data.server.str
import io.nomoxcel.utxo.data.server.text
import io.nomoxcel.utxo.data.server.isTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Finds a file of this repository from wherever the tests run. */
fun repoFile(path: String): File = File(generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "server/Cargo.toml").exists() }, path)

/** The relay app's names for things, which the vectors and the golden records are written in. */
class OldRecords(o: JsonObject) {
    private fun JsonObject.usd(k: String) = str(k)?.toDouble()
    val purchases = o.objects("purchases").map { Purchase(it.str("id")!!, it.str("exchange")!!, it.str("purchase_date")!!, it.long("btc_amount_sats")!!, it.usd("btc_price_usd")!!, it.str("reference_number"), it.str("group_id")) }
    val groups = (o.objects("groups") + o.objects("purchaseGroups")).map { g ->
        PurchaseGroup(g.str("id")!!, g.str("name")!!, (g["purchase_ids"] as JsonArray).map { it.text()!! }, (g["allocations"] as? JsonArray)?.let { g.objects("allocations").map { a ->
            PurchaseAllocation(a.str("purchase_id"), a.long("sats")!!, a.long("fees_sats"), a.str("acquired_at"), a.usd("basis_usd_total"), a.isTrue("is_fallback"))
        } }, g.str("created_at"))
    }
    val utxos = o.objects("utxos").map { Utxo(it.str("id")!!, it.str("txid")!!, it.long("vout")!!.toInt(), it.long("amount_sats")!!, label = it.str("label"), walletId = it.str("wallet_id"), address = it.str("address"),
        costBasisUsd = it.usd("cost_basis_usd"), feesSats = it.long("fees_sats"), groupId = it.str("group_id"), receivedAt = it.str("received_at"), fundId = it.str("fund_id")) }
}

/** Rule N6: this app's own arithmetic says what the server says. Both are held to `docs/vectors/`. */
class VectorsTest {
    private val cases = (Json.parseToJsonElement(repoFile("docs/vectors/summary.json").readText()) as JsonArray).map { it as JsonObject }
    private fun close(what: String, want: Double, got: Double) = assertEquals(what, want, got, maxOf(1e-9, Math.abs(want) * 1e-12))

    @Test fun `what is left to assign, each coin's basis and lots, and every Summary`() {
        var coins = 0; var summaries = 0
        for (c in cases) {
            val name = c.str("name")!!
            val p = OldRecords(c["portfolio"] as JsonObject)
            assertEquals(name, (c["unassigned"] as JsonArray).map { it.text()!!.toLong() }, p.purchases.map { unassignedSatsForPurchase(it, p.groups) })
            val byGroup = purchasesByGroupId(p.purchases, p.groups)
            p.utxos.forEachIndexed { i, u ->
                coins++
                close("$name, coin $i", (c["basis"] as JsonArray)[i].text()!!.toDouble(), investedUsdFromUtxos(listOf(u), byGroup))
                val want = ((c["lots"] as JsonArray)[i] as JsonArray).map { it as JsonObject }
                val got = buildTaxLotsForUtxo(u, byGroup)
                assertEquals("$name, coin $i", want.map { listOf(it.str("purchase_id"), it.str("acquired"), it.long("sats"), it.isTrue("is_fallback")) },
                    got.map { listOf(it.purchaseId, it.acquiredAt?.toString()?.take(10), it.sats, it.isFallbackEstimate) })
                want.zip(got).forEach { (w, g) -> close("$name, coin $i", w.str("basis_usd")!!.toDouble(), g.basisUsd) }
            }
            for (s in c.objects("summaries")) {
                summaries++
                val f = s["filter"] as JsonObject
                val m = computeSummary(p.utxos, byGroup, SummaryFilter(setOfNotNull(f.str("fundId")), setOfNotNull(f.str("walletId")), f.str("year")), null)
                // The one figure that differs on purpose: every sat held, where the old app took the fee off again (Q6).
                val held = if (f.str("year") != null) Math.round(s.str("total_sats")!!.toDouble())
                else p.utxos.filter { (f.str("walletId") ?: it.walletId) == it.walletId && (f.str("fundId") ?: it.fundId) == it.fundId }.sumOf { it.amountSats }
                assertEquals("$name $f", listOf(held, s.long("purchase_count"), s.long("network_fee_sats"), s.long("utxo_count")),
                    listOf(m.totalSats, m.purchaseCount.toLong(), m.networkFeesSats, m.utxoCount.toLong()))
                close("$name $f", s.str("invested_usd")!!.toDouble(), m.investedUsd)
                assertEquals("$name $f", s.str("basis_usd_per_btc") == null, m.avgUsdPerBtc == null)
                s.str("basis_usd_per_btc")?.let { close("$name $f", it.toDouble(), m.avgUsdPerBtc!!) }
            }
        }
        assertTrue("$coins coins, $summaries summaries", coins > 30 && summaries > 50)
    }
}
