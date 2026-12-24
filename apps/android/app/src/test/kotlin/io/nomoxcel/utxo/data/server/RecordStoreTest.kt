package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Two phones and a real server. */
class RecordStoreTest {
    private lateinit var server: TestServer
    private lateinit var mine: Phone
    private lateinit var other: Phone

    @Before fun start() = runBlocking<Unit> {
        server = TestServer()
        mine = Phone(server.signIn()).enter()
        other = Phone(server.signIn()).enter()
    }
    @After fun stop() = server.close()

    private val buy = json("exchange" to "Exchange 1", "purchase_date" to "2024-01-02", "amount_sats" to 50_000, "price_usd_per_btc" to "40000", "reference_number" to null)
    private suspend fun both() { mine.sync(); other.sync(); mine.sync() }
    private suspend fun shared(): String {
        val id = mine.store.create("purchase", buy)
        both()
        assertEquals(0, mine.ledger.edits.size)
        return mine.only("purchase").str("id")!!.also { assertEquals("the screen's id still finds it", it, mine.ledger.record(id)!!.str("id")) }
    }
    private fun lost(work: suspend () -> Unit) { assertThrows(Unreachable::class.java) { runBlocking { work() } } }

    @Test fun `what is entered offline shows at once, survives the app being killed, and arrives once`() = runBlocking<Unit> {
        mine.offline()
        val fund = mine.store.create("fund", json("name" to "House"))
        mine.store.create("savings_goal", json("name" to "Goal", "scope" to "fund", "fund_id" to fund, "wallet_id" to null, "target_unit" to "btc", "target_value" to "1"))
        mine.store.create("purchase", buy)
        lost { mine.sync() }
        assertEquals("Exchange 1", mine.only("purchase").str("exchange"))
        mine = mine.restarted()
        mine.store.open(); assertEquals(3, mine.ledger.edits.size)
        both()
        assertEquals(0, mine.ledger.edits.size)
        assertEquals("a goal finds the fund made with it", other.only("fund").str("id"), other.only("savings_goal").str("fund_id"))
        assertEquals(1, other.rows("purchase").size)
        assertEquals("household", other.only("purchase").str("visibility"))
    }

    @Test fun `a lost answer makes no second record and no false clash`() = runBlocking<Unit> {
        mine.dropAnswer = { m, _ -> m != "GET" }
        val id = mine.store.create("purchase", buy)
        lost { mine.sync() }
        mine = mine.restarted(); mine.sync()
        assertEquals(1, mine.rows("purchase").size)
        mine.dropAnswer = { m, _ -> m != "GET" }
        mine.store.edit(id, json("exchange" to "Exchange 2"))
        lost { mine.sync() }
        mine.store.edit(id, json("exchange" to "Exchange 3"))
        mine.online(); both()
        assertEquals(0, mine.ledger.edits.size)
        assertEquals("Exchange 3", other.only("purchase").str("exchange"))
        // Made, its answer lost, then deleted here: it must not stay on the server.
        mine.dropAnswer = { m, _ -> m == "POST" }
        val goal = mine.store.create("fund", json("name" to "Trip")); lost { mine.sync() }
        mine.store.delete(goal); mine.online(); both()
        assertEquals(0, other.rows("fund").size); assertEquals(0, mine.ledger.edits.size)
    }

    @Test fun `saving a form unchanged sends nothing, and edits to different fields both hold`() = runBlocking<Unit> {
        val id = shared()
        mine.sent.clear(); mine.store.edit(id, buy); mine.sync(); assertEquals(emptyList<String>(), mine.sent)
        mine.store.edit(id, json("exchange" to "Exchange 2")); other.store.edit(id, json("reference_number" to "R1"))
        both(); other.sync()
        for (p in listOf(mine, other)) assertEquals("Exchange 2" to "R1", p.only("purchase").let { it.str("exchange") to it.str("reference_number") })
    }

    @Test fun `the same field changed twice waits for a choice and loses neither`() = runBlocking<Unit> {
        val id = shared()
        for (keep in listOf(true, false)) {
            other.store.edit(id, json("exchange" to "Theirs $keep")); other.sync()
            mine.store.edit(id, json("exchange" to "Mine $keep", "reference_number" to "R $keep")); mine.sync()
            val e = mine.ledger.edits.getValue(id)
            assertEquals(Stuck.CLASH to listOf("exchange"), e.stuck to e.clashing)
            assertEquals("Theirs $keep" to "Mine $keep", mine.ledger.rows.getValue(id).str("exchange") to e.want["exchange"].text())
            other.sync(); assertEquals("not sent over theirs", "Theirs $keep", other.only("purchase").str("exchange"))
            mine.store.settle(id, keep); both()
            for (p in listOf(mine, other)) assertEquals((if (keep) "Mine true" else "Theirs false") to "R $keep", p.only("purchase").let { it.str("exchange") to it.str("reference_number") })
        }
    }

    @Test fun `a clash found while sending is caught too`() = runBlocking<Unit> {
        val id = shared()
        mine.store.edit(id, json("exchange" to "Mine"))
        var once = true
        mine.before = { m, _ -> if (m == "PATCH" && once) { once = false; other.store.edit(id, json("exchange" to "Theirs")); other.sync() } }
        mine.sync()
        assertEquals(Stuck.CLASH, mine.ledger.edits.getValue(id).stuck)
        assertEquals("Theirs", other.only("purchase").str("exchange"))
    }

    @Test fun `deleting and editing at once asks, and can bring it back`() = runBlocking<Unit> {
        val id = shared()
        other.store.edit(id, json("exchange" to "Theirs")); other.sync()
        mine.store.delete(id); assertEquals(0, mine.rows("purchase").size); mine.sync()
        assertEquals(Stuck.CHANGED_THERE, mine.ledger.edits.getValue(id).stuck)
        mine.store.settle(id, false); assertEquals("Theirs", mine.only("purchase").str("exchange"))
        other.store.delete(id); other.sync()
        mine.store.edit(id, json("exchange" to "Mine")); mine.sync()
        assertEquals(Stuck.DELETED_THERE, mine.ledger.edits.getValue(id).stuck)
        mine.store.keepMine(mine.net, id); both()
        assertEquals("Mine", other.only("purchase").str("exchange")); assertEquals(0, mine.ledger.edits.size)
    }

    @Test fun `a refused change waits with its reason, and the rest still goes`() = runBlocking<Unit> {
        val bad = mine.store.create("fund", json("name" to "")); mine.store.create("fund", json("name" to "Good")); both()
        assertEquals(Stuck.REFUSED, mine.ledger.edits.getValue(bad).stuck)
        assertTrue(mine.ledger.edits.getValue(bad).code.isNotEmpty())
        assertEquals("Good", other.only("fund").str("name"))
        mine.store.settle(bad, false); assertEquals(1, mine.rows("fund").size)
    }

    @Test fun `an operation sends what waits first, needs the server, and is made once`() = runBlocking<Unit> {
        mine.offline()
        val wallet = mine.store.create("wallet", json("name" to "Cold")); val p = mine.store.create("purchase", buy)
        suspend fun assign(mark: String) = mine.store.operate(mine.net, "utxos/assign", mark) { id ->
            json("purchases" to listOf(json("purchase_id" to id(p), "gross_sats" to 50_000)), "fees_sats" to 500, "wallet_id" to id(wallet), "received_date" to "2024-01-03")
        }
        lost { assign("m1") }
        assertEquals("nothing waits in its name", 2, mine.ledger.edits.size)
        mine.online(); mine.dropAnswer = { m, path -> m == "POST" && path.endsWith("/assign") }
        lost { assign("m1") }
        mine.online(); assign("m1")
        assertEquals(49_500L, mine.only("utxo").long("amount_sats"))
        assertEquals(1, mine.rows("allocation").size)
        val coin = mine.only("utxo")
        val refused = assertThrows(ApiError::class.java) { runBlocking { mine.store.operate(mine.net, "spends", "m2") { json("inputs" to listOf(json("utxo_id" to coin.str("id"), "sats" to 1, "expected_version" to 99)), "sell_price_usd_per_btc" to "1", "exchange_vendor" to "X") } } }
        assertEquals(409, refused.status); assertEquals(0, mine.rows("spend").size)
        other.sync(); assertEquals(1, other.rows("utxo").size)
    }

    @Test fun `a server restored from a backup starts the phone over, keeping what it hadn't sent`() = runBlocking<Unit> {
        val id = shared()
        mine.store.edit(id, json("reference_number" to "unsent"))
        var once = true
        mine.before = { _, p -> if ("/changes" in p && once) { once = false; throw ApiError(410, "resync") } }
        both()
        assertEquals("unsent", other.only("purchase").str("reference_number")); assertEquals(1, mine.rows("purchase").size)
    }

    @Test fun `someone else signing in finds nothing of the last person's`() = runBlocking<Unit> {
        shared()
        mine.store.enter("someone-else", "home")
        assertEquals(0, mine.rows("purchase").size); assertNull(mine.ledger.cursor)
    }

    @Test fun `private records of another member never reach this phone`() = runBlocking<Unit> {
        val alex = Phone(server.join(server.signIn(), "alex")).enter()
        shared()
        mine.store.create("tax_profile", json("filing_status" to "single", "taxable_ordinary_income_usd" to "1", "state" to "MD", "tax_rules_year" to 2025))
        mine.sync(); alex.sync()
        assertEquals("private", mine.only("tax_profile").str("visibility"))
        assertEquals(1 to 0, alex.rows("purchase").size to alex.rows("tax_profile").size)
    }

    @Test fun `the imported household is all there, and stays the same after a restart`() = runBlocking<Unit> {
        TestServer(golden = true).use { s ->
            val p = Phone(s.signIn()).enter(); p.sync()
            for ((type, n) in mapOf("purchase" to 69, "utxo" to 42, "spend" to 9, "transfer" to 7, "allocation" to 102, "spend_lot" to 42)) assertEquals(type, n, p.rows(type).size)
            val again = p.restarted(); again.store.open()
            assertEquals(p.ledger, again.ledger)
            again.sync(); assertEquals(p.ledger.rows, again.ledger.rows)
            assertNotEquals(null, again.ledger.cursor)
        }
    }

    @Test fun `the copy kept on disk reads back the same, and is not readable without the key`() = runBlocking<Unit> {
        shared(); mine.offline(); mine.store.create("fund", json("name" to "Secret name"))
        val file = java.io.File.createTempFile("ledger", ".bin")
        val key = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val shelf = SealedFileShelf(file) { key }
        shelf.write(mine.ledger)
        assertEquals(mine.ledger, SealedFileShelf(file) { key }.read())
        assertTrue("Secret name" !in file.readBytes().decodeToString() && "Exchange 1" !in file.readBytes().decodeToString())
        // Another key, or a damaged file: start over from the server rather than fail to open.
        val otherKey = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        assertEquals(Ledger(), SealedFileShelf(file) { otherKey }.read())
        file.writeBytes(ByteArray(5)); assertEquals(Ledger(), shelf.read())
        file.delete(); assertEquals(Ledger(), shelf.read())
    }
}
