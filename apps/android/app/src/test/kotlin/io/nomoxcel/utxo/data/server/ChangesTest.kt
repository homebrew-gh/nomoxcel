package io.nomoxcel.utxo.data.server

import io.nomoxcel.utxo.data.AppData
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.SavingsGoal
import io.nomoxcel.utxo.data.SavingsGoalScope
import io.nomoxcel.utxo.data.SavingsGoalTargetUnit
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.TaxFilingStatus
import io.nomoxcel.utxo.data.TaxProfile
import io.nomoxcel.utxo.data.UtxoDisposal
import io.nomoxcel.utxo.data.unassignedSatsForPurchase
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Everything a person can change on the phone, as the screens hand it over, against a real server. */
class ChangesTest {
    private lateinit var server: TestServer
    private lateinit var phone: Phone
    private lateinit var changes: Changes

    @Before fun start() = runBlocking<Unit> {
        server = TestServer()
        phone = Phone(server.signIn()).enter()
        changes = Changes(phone.store) { phone.net }
    }
    @After fun stop() = server.close()

    private val now: AppData get() = phone.ledger.toScreens()
    private fun problem(work: suspend () -> Unit): String = assertThrows(Problem::class.java) { runBlocking { work() } }.message!!
    private suspend fun buy(sats: Long = 50_000, price: Double = 40000.25, date: String = "2023-01-02") =
        changes.addPurchase(Purchase("", " Exchange 1 ", date, sats, price, " "))
    private suspend fun coin(fees: Long = 100, sats: Long = 50_000) {
        changes.assign(listOf(Taken(now.purchases.first().id, sats)), fees, " made-up-address ", "", "2023-01-03", now.wallets.first().id, null)
    }
    private fun sale(sats: Long) = Spend("", emptyList(), sats, 90000.5, "Exchange 2", null, "2024-06-01", 12.34, listOf(UtxoDisposal(now.utxos.single().id, sats)), "Memo")

    @Test fun `buy, assign, sell and undo, starting from nothing sent yet`() = runBlocking<Unit> {
        changes.addWallet(" Cold "); changes.addFund("House"); buy()
        val p = now.purchases.single()
        assertEquals(listOf("Exchange 1", "2023-01-02T00:00:00.000Z", 50_000L, 40000.25, null), listOf(p.exchange, p.purchaseDate, p.btcAmountSats, p.btcPriceUsd, p.referenceNumber))
        // The wallet and the purchase were only on this phone until now.
        changes.assign(listOf(Taken(p.id, 30_000)), 100, null, "Mine", null, now.wallets.single().id, now.funds.single().id)
        val u = now.utxos.single()
        assertEquals(listOf(29_900L, 100L, "Mine", "Cold", "House"), listOf(u.amountSats, u.feesSats, u.label, now.wallets.single { it.id == u.walletId }.name, now.funds.single { it.id == u.fundId }.name))
        assertEquals(20_000L, unassignedSatsForPurchase(now.purchases.single(), now.purchaseGroups))
        changes.sell(sale(10_000))
        val s = now.spends.single()
        assertEquals(listOf(10_000L, 90000.5, 12.34, "Memo", "2024-06-01T00:00:00.000Z"), listOf(s.totalSats, s.sellPriceUsd, s.saleFeesUsd, s.memo, s.spendDate))
        assertEquals(4.000025, s.utxoDisposals!!.single().costBasisUsd!!, 1e-6)
        assertEquals(19_900L, now.utxos.single().amountSats)
        changes.updateSale(s.copy(memo = null, saleFeesUsd = null, sellPriceUsd = 91000.0)); phone.sync()
        assertEquals(listOf(null, null, 91000.0), now.spends.single().let { listOf(it.memo, it.saleFeesUsd, it.sellPriceUsd) })
        changes.undoSale(s.id)
        assertEquals(0, now.spends.size); assertEquals(29_900L, now.utxos.single().amountSats)
        assertEquals(0, phone.ledger.edits.size)
    }

    @Test fun `an answer that got lost doesn't sell or assign twice, and the same thing on purpose does`() = runBlocking<Unit> {
        changes.addWallet("Cold"); buy(); phone.sync()
        phone.dropAnswer = { m, path -> m == "POST" && path.endsWith("/assign") }
        assertTrue(problem { coin(sats = 20_000) }.startsWith("This needs your server."))
        phone.online(); coin(sats = 20_000)
        assertEquals(1, now.utxos.size)
        phone.dropAnswer = { m, path -> m == "POST" && path.endsWith("/spends") }
        val first = sale(1_000); problem { changes.sell(first) }
        phone.online(); phone.sync(); changes.sell(first)
        assertEquals(1, now.spends.size)
        changes.sell(first)
        assertEquals(2, now.spends.size)
        coin(sats = 20_000)
        assertEquals(2, now.utxos.size)
    }

    @Test fun `operations need the server, simple edits don't`() = runBlocking<Unit> {
        changes.addWallet("Cold"); buy(); phone.sync(); coin()
        phone.offline()
        assertTrue(problem { changes.sell(sale(1_000)) }.contains("Nothing was changed"))
        changes.updateCoin(now.utxos.single().copy(label = "New name", walletId = now.wallets.single().id, receivedAt = "2023-01-05"))
        assertEquals("New name", now.utxos.single().label)
        assertEquals("2023-01-05", now.utxos.single().receivedAt!!.take(10))
        phone.online(); phone.sync()
        assertEquals(0, phone.ledger.edits.size)
        assertEquals("New name", Phone(phone.http).enter().also { it.sync() }.ledger.toScreens().utxos.single().label)
    }

    @Test fun `what can't be done says why`() = runBlocking<Unit> {
        changes.addWallet("Cold"); buy(); phone.sync()
        assertEquals("That is more than is left of one of these purchases.", problem { coin(sats = 50_001) })
        assertEquals("The network fee is too large for the sats taken.", problem { coin(fees = 50_000) })
        assertEquals("Use YYYY-MM-DD for the date.", problem { buy(date = "yesterday") })
        coin()
        assertTrue(problem { changes.deletePurchase(now.purchases.single().id) }.startsWith("This purchase can't be deleted"))
        changes.sell(sale(1_000))
        assertTrue(problem { changes.deleteCoin(now.utxos.single().id) }.startsWith("This coin can't be deleted"))
        val first = now.spends.single().id
        changes.sell(sale(2_000))
        assertTrue(problem { changes.undoSale(first) }.startsWith("This can't be undone"))
        assertEquals(2, now.spends.size)
    }

    @Test fun `deleting a coin frees its purchases at once`() = runBlocking<Unit> {
        changes.addWallet("Cold"); buy(); phone.sync(); coin()
        phone.offline(); changes.deleteCoin(now.utxos.single().id)
        assertEquals(50_000L, unassignedSatsForPurchase(now.purchases.single(), now.purchaseGroups))
        phone.online(); phone.sync()
        assertEquals(0, phone.ledger.edits.size); assertEquals(0, now.utxos.size)
        assertEquals(50_000L, unassignedSatsForPurchase(now.purchases.single(), now.purchaseGroups))
        changes.deletePurchase(now.purchases.single().id); phone.sync()
        assertEquals(0, now.purchases.size); assertEquals(0, phone.ledger.edits.size)
    }

    @Test fun `goals are handed over as a list, and the tax profile is private`() = runBlocking<Unit> {
        fun goal(id: String, name: String, v: Double) = SavingsGoal(id, name, SavingsGoalScope.Overall, null, null, SavingsGoalTargetUnit.Btc, v)
        changes.saveGoals(listOf(goal("a", "One", 1.0), goal("b", "Two", 0.00000001))); phone.sync()
        assertEquals(mapOf("One" to 1.0, "Two" to 0.00000001), now.savingsGoals.associate { it.name to it.targetValue })
        phone.sent.clear()
        changes.saveGoals(now.savingsGoals.filter { it.name == "One" }.map { it.copy(targetValue = 1.5) }); phone.sync()
        assertEquals(listOf("One" to 1.5), now.savingsGoals.map { it.name to it.targetValue }); assertEquals(2, phone.sent.size)
        val t = TaxProfile(TaxFilingStatus.Single, 12345.67, "MD", 2025, null, null, 3.2, "Made up", null, false)
        changes.saveTaxProfile(t); phone.sync(); assertEquals(t, now.taxProfile)
        changes.saveTaxProfile(t.copy(state = "TX")); phone.sync(); assertEquals("TX", now.taxProfile!!.state)
        assertEquals("private", phone.only("tax_profile").str("visibility")); assertEquals(0, phone.ledger.edits.size)
    }

    @Test fun `a clash names both versions, and each choice holds`() = runBlocking<Unit> {
        buy(); phone.sync()
        val web = Phone(phone.http).enter(); val webChanges = Changes(web.store) { web.net }
        for (keepMine in listOf(true, false)) {
            web.sync(); phone.sync()
            val p = now.purchases.single()
            changes.updatePurchase(p.copy(exchange = "Phone $keepMine")); webChanges.updatePurchase(p.copy(exchange = "Web $keepMine")); web.sync(); phone.sync()
            val c = phone.ledger.stuckChanges().single()
            assertEquals(listOf(Difference("Exchange", "Phone $keepMine", "Web $keepMine")), c.differences)
            assertTrue(c.name.startsWith("Purchase: ")); assertEquals("Keep mine" to "Use theirs", c.keep to c.drop)
            phone.store.settle(c.id, keepMine); phone.sync(); web.sync()
            assertEquals(if (keepMine) "Phone true" else "Web false", web.ledger.toScreens().purchases.single().exchange)
            assertEquals(0, phone.ledger.edits.size)
        }
    }

    @Test fun `dollars go out digit for digit`() {
        assertEquals(listOf("0.0000001", "100000", "40000.25", "0", "12345678.9"), listOf(1e-7, 100000.0, 40000.25, 0.0, 12345678.9).map(::decimal))
        assertEquals("Enter a valid amount.", problem { decimal(Double.NaN) })
    }
}
