package io.nomoxcel.utxo.ui

import io.nomoxcel.utxo.data.Purchase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

class SummaryMetricsTest {
    @Test
    fun cagrMatchesGrowthOverSpan() {
        val purchases = listOf(
            purchase("2024-01-01T00:00:00Z", 100_000_000, 50_000.0),
        )
        val invested = 50_000.0
        val currentValue = 100_000.0
        val asOfMs = java.time.Instant.parse("2026-01-01T00:00:00Z").toEpochMilli()
        val (cagrPct, spanDays) = computeCagrPct(currentValue, invested, purchases, asOfMs)
        assertNotNull(cagrPct)
        assertNotNull(spanDays)
        assertEquals(41.4, cagrPct!!, 1.0)
    }

    private fun purchase(date: String, sats: Long, priceUsd: Double) = Purchase(
        id = date,
        exchange = "test",
        purchaseDate = date,
        btcAmountSats = sats,
        btcPriceUsd = priceUsd,
        groupId = null,
    )
}
