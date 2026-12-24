package io.nomoxcel.utxo.ui

import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.Wallet
import io.nomoxcel.utxo.data.filterableWallets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant
import kotlin.math.pow

class SummaryMetricsTest {
    private val now = Instant.parse("2024-01-01T00:00:00Z").toEpochMilli()
    private fun paid(day: String, usd: Double) = CostFlow(Instant.parse("${day}T00:00:00Z"), usd)
    private val overFourYears = { growth: Double -> (growth.pow(0.25) - 1) * 100 }

    @Test
    fun `each purchase counts from its own day`() {
        val old = paid("2020-01-01", 100.0)
        assertEquals(overFourYears(2.0), computeCagrPct(300.0, listOf(old, paid("2024-01-01", 100.0)), now).first!!, 0.05)
        assertEquals(overFourYears(2.0), computeCagrPct(200.0, listOf(old), now).first!!, 0.05)
        assertEquals(overFourYears(0.5), computeCagrPct(50.0, listOf(old), now).first!!, 0.05)
    }

    @Test
    fun `nothing is said without a price, a cost or a date, or before a year has passed`() {
        assertNull(computeCagrPct(null, listOf(paid("2020-01-01", 1.0)), now).first)
        assertNull(computeCagrPct(5.0, emptyList(), now).first)
        assertNull(computeCagrPct(5.0, listOf(CostFlow(null, 1.0)), now).first)
        assertEquals(null to 31.0, computeCagrPct(110.0, listOf(paid("2023-12-01", 100.0)), now))
    }

    @Test
    fun `an archived wallet can be filtered by only while it holds coins`() {
        val wallets = listOf(Wallet(id = "w", name = "W"), Wallet(id = "v", name = "V", archivedAt = "2025"), Wallet(id = "x", name = "X", archivedAt = "2025"))
        val coin = Utxo(id = "u", txid = "pending", vout = 0, amountSats = 1, walletId = "v")
        assertEquals(listOf("w", "v"), filterableWallets(wallets, listOf(coin)).map { it.id })
    }
}
