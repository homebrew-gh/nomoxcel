package io.nomoxcel.utxo.data.server

import io.nomoxcel.utxo.data.AppData
import io.nomoxcel.utxo.data.CoinAsItWas
import io.nomoxcel.utxo.data.OldRecords
import io.nomoxcel.utxo.data.SummaryFilter
import io.nomoxcel.utxo.data.computeSales
import io.nomoxcel.utxo.data.computeSummary
import io.nomoxcel.utxo.data.movesBehind
import io.nomoxcel.utxo.data.purchasesByGroupId
import io.nomoxcel.utxo.data.repoFile
import io.nomoxcel.utxo.data.unassignedSatsForPurchase
import io.nomoxcel.utxo.ui.screens.SummaryChartFilterContext
import io.nomoxcel.utxo.ui.screens.SummaryChartValueMode
import io.nomoxcel.utxo.ui.screens.buildChartPlotPoints
import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test

/**
 * What the screens show from the server, next to what the relay app showed from the same made-up records:
 * `server/tests/golden/records.json` is that app's own reading of them.
 */
class ScreensTest {
    companion object {
        private lateinit var server: TestServer
        private lateinit var phone: Phone
        private lateinit var now: AppData
        private val file = Json.parseToJsonElement(repoFile("server/tests/golden/records.json").readText()) as JsonObject
        private val old = OldRecords(file)

        @BeforeClass @JvmStatic fun start() = runBlocking<Unit> {
            server = TestServer(golden = true)
            phone = Phone(server.signIn()).enter()
            phone.sync()
            now = phone.ledger.toScreens()
        }
        @AfterClass @JvmStatic fun stop() = server.close()
    }

    private fun mine(type: String, oldId: String) = phone.ledger.rows.values.single { it.str("external_id") == "nostr:$type:$oldId" }.str("id")!!
    private fun usd(v: Double?) = v?.let { "%.6f".format(it) }

    @Test fun `as many of each`() {
        assertEquals(listOf(69, 21, 4, 2, 9, 7, 2), now.run { listOf(purchases, utxos, wallets, funds, spends, transfers, savingsGoals).map { it.size } })
        assertEquals(listOf("purchases", "utxos", "wallets", "funds", "spends", "transfers", "savingsGoals").map { file.objects(it).size },
            now.run { listOf(purchases, utxos, wallets, funds, spends, transfers, savingsGoals).map { it.size } })
    }

    @Test fun `each purchase and what is left of it`() {
        for (p in old.purchases) {
            val m = now.purchases.single { it.id == mine("purchases", p.id) }
            assertEquals(p.copy(id = "", groupId = null), m.copy(id = "", groupId = null, usedElsewhereSats = 0))
            assertEquals(unassignedSatsForPurchase(p, old.groups), unassignedSatsForPurchase(m, now.purchaseGroups))
        }
    }

    @Test fun `each coin, with its wallet and fund`() {
        val wallets = file.objects("wallets").associate { it.str("id") to it.str("name") }; val funds = file.objects("funds").associate { it.str("id") to it.str("name") }
        val before = old.utxos.map { u -> listOf(u.txid, u.vout, u.amountSats, u.label, u.address, u.receivedAt, usd(u.costBasisUsd), u.feesSats, wallets[u.walletId], funds[u.fundId]).toString() }
        val after = now.utxos.map { u -> listOf(u.txid, u.vout, u.amountSats, u.label, u.address, u.receivedAt, usd(u.costBasisUsd), u.feesSats, now.wallets.find { it.id == u.walletId }?.name, now.funds.find { it.id == u.fundId }?.name).toString() }
        assertEquals(before.sorted(), after.sorted())
        assertEquals(file.objects("wallets").mapNotNull { w -> w.str("archived_at")?.let { w.str("name") to it } }, now.wallets.mapNotNull { w -> w.archivedAt?.let { w.name to it } })
    }

    @Test fun `the Summary, for everything and by wallet, fund and year`() {
        val filters = listOf(SummaryFilter() to SummaryFilter()) +
            file.objects("wallets").map { it.str("id")!! }.map { SummaryFilter(walletIds = setOf(it)) to SummaryFilter(walletIds = setOf(mine("wallets", it))) } +
            file.objects("funds").map { it.str("id")!! }.map { SummaryFilter(fundIds = setOf(it)) to SummaryFilter(fundIds = setOf(mine("funds", it))) } +
            listOf("2019", "2021", "2023").map { SummaryFilter(year = it) to SummaryFilter(year = it) }
        val before = purchasesByGroupId(old.purchases, old.groups); val after = purchasesByGroupId(now.purchases, now.purchaseGroups)
        for ((o, n) in filters) {
            val a = computeSummary(old.utxos, before, o, null); val b = computeSummary(now.utxos, after, n, null)
            assertEquals("$o", listOf(a.totalSats, a.purchaseCount, a.networkFeesSats, a.utxoCount, usd(a.investedUsd)), listOf(b.totalSats, b.purchaseCount, b.networkFeesSats, b.utxoCount, usd(b.investedUsd)))
        }
    }

    @Test fun `the Summary says what the server says`() = runBlocking<Unit> {
        val p = phone.http.send("GET", "/households/home/portfolio", null) as JsonObject
        val m = computeSummary(now.utxos, purchasesByGroupId(now.purchases, now.purchaseGroups), SummaryFilter(), null)
        assertEquals(listOf("held_sats", "network_fee_sats", "utxo_count", "purchase_count").map { p.long(it) }, listOf(m.totalSats, m.networkFeesSats, m.utxoCount.toLong(), m.purchaseCount.toLong()))
        assertEquals(p.str("invested_usd"), "%.2f".format(m.investedUsd))
        assertEquals(p.str("basis_usd_per_btc"), "%.2f".format(m.avgUsdPerBtc))
    }

    @Test fun `each sale, its coins and its lots`() {
        val before = file.objects("spends").map { s ->
            listOf(s.str("spend_date"), s.long("total_sats"), usd(s.str("sell_price_usd")?.toDouble()), s.str("exchange_vendor"), s.objects("utxo_disposals").map { d ->
                listOf(d.long("sats_disposed"), usd(d.str("cost_basis_usd")?.toDouble()), d.objects("lots").map { listOf(it.long("sats_disposed"), usd(it.str("basis_usd")?.toDouble()), it.isTrue("is_fallback")).toString() }.sorted())
            }.map { it.toString() }.sorted()).toString()
        }
        val after = now.spends.map { s ->
            listOf(s.spendDate, s.totalSats, usd(s.sellPriceUsd), s.exchangeVendor, s.utxoDisposals.orEmpty().map { d ->
                listOf(d.satsDisposed, usd(d.costBasisUsd), d.lots.map { listOf(it.sats, usd(it.basisUsd), it.isFallback).toString() }.sorted())
            }.map { it.toString() }.sorted()).toString()
        }
        assertEquals(before.sorted(), after.sorted())
        assertEquals(now.spends.sumOf { it.totalSats }, computeSales(now.spends, SummaryFilter()).sats)
        // Each sold coin was in one wallet, so the wallets add up to everything.
        assertEquals(computeSales(now.spends, SummaryFilter()).sats, now.wallets.sumOf { computeSales(now.spends, SummaryFilter(walletIds = setOf(it.id))).sats })
    }

    @Test fun `each move, and the moves behind a coin that is held`() {
        fun coin(o: JsonObject?) = o?.let { listOf(it.str("txid"), it.long("vout"), it.long("amount_sats"), it.str("wallet_name")).toString() }
        fun coin(c: CoinAsItWas?) = c?.let { listOf(it.utxo.txid, it.utxo.vout, it.utxo.amountSats, it.walletName).toString() }
        val before = file.objects("transfers").map { t -> listOf(t.str("transfer_date"), t.str("label"), t.long("network_fees_sats"), t.objects("sources").map { coin(it) }.sortedBy { it }, coin(t["destination"] as? JsonObject), coin(t["change"] as? JsonObject)).toString() }
        val after = now.transfers.map { t -> listOf(t.date, t.label, t.networkFeesSats, t.sources.map { coin(it) }.sortedBy { it }, coin(t.destination), coin(t.change)).toString() }
        assertEquals(before.sorted(), after.sorted())
        assertTrue(now.utxos.any { movesBehind(it.id, now.transfers).isNotEmpty() })
    }

    @Test fun `the chart ends on what is held`() {
        val today = System.currentTimeMillis()
        fun last(wallets: Set<String>) = buildChartPlotPoints(listOf(BtcUsdHistoryPoint(0L, 1.0), BtcUsdHistoryPoint(today, 50_000.0)), SummaryChartValueMode.HistoricalHoldings, 0L,
            SummaryChartFilterContext(null, emptySet(), wallets, now.purchases, now.utxos, now.spends, now.purchaseGroups)).map { it.stackSatsAtTime }
        val dated = now.utxos.filter { u -> io.nomoxcel.utxo.data.buildTaxLotsForUtxo(u, purchasesByGroupId(now.purchases, now.purchaseGroups)).all { it.acquiredAt != null } }
        assertEquals("every made-up coin has a date", now.utxos.size, dated.size)
        assertEquals(listOf(0L, now.utxos.sumOf { it.amountSats }), last(emptySet()))
        for (w in now.wallets) assertEquals(w.name, now.utxos.filter { it.walletId == w.id }.sumOf { it.amountSats }, last(setOf(w.id)).last())
    }

    @Test fun `goals and the tax profile`() {
        assertEquals(file.objects("savingsGoals").map { listOf(it.str("name"), it.str("scope"), it.str("target_unit"), it.str("target_value")!!.toDouble()) }.sortedBy { "$it" },
            now.savingsGoals.map { listOf(it.name, it.scope.wire, it.targetUnit.wire, it.targetValue) }.sortedBy { "$it" })
        val t = file["taxProfile"] as JsonObject; val m = now.taxProfile!!
        assertEquals(listOf(t.str("filing_status"), t.str("taxable_ordinary_income_usd")!!.toDouble(), t.str("state"), t.long("tax_rules_year"), t.str("state_cap_gains_rate_pct")?.toDouble(), t.str("local_cap_gains_rate_pct")?.toDouble(), t.str("local_rate_label"), t.isTrue("apply_md_cap_gains_surtax")),
            listOf(m.filingStatus.wire, m.taxableOrdinaryIncomeUsd, m.state, m.taxRulesYear.toLong(), m.stateCapGainsRatePct, m.localCapGainsRatePct, m.localRateLabel, m.applyMdCapGainsSurtax))
    }
}
