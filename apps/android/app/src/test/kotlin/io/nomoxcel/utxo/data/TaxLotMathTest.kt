package io.nomoxcel.utxo.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class TaxLotMathTest {
    @Test
    fun fullMixedAgeUtxoSplitsGainByUnderlyingLots() {
        val groupId = "group"
        val utxo = utxo(amountSats = 100_000_000, groupId = groupId)
        val purchases = mapOf(
            groupId to listOf(
                groupSlice(id = "old", sats = 50_000_000, price = 20_000.0, date = "2023-01-01T00:00:00Z", groupId = groupId),
                groupSlice(id = "new", sats = 50_000_000, price = 40_000.0, date = "2026-01-01T00:00:00Z", groupId = groupId),
            ),
        )

        val slices = selectDispositionSlicesTaxOptimal(
            utxos = listOf(utxo),
            purchasesByGroupId = purchases,
            requestedSats = 100_000_000,
            salePriceUsdPerBtc = 100_000.0,
            saleDate = Instant.parse("2026-05-13T00:00:00Z"),
        )

        assertEquals(2, slices.size)
        assertEquals(40_000.0, slices.filter { it.term == TaxTerm.LongTerm }.sumOf { it.gainUsd }, 0.01)
        assertEquals(30_000.0, slices.filter { it.term == TaxTerm.ShortTerm }.sumOf { it.gainUsd }, 0.01)
    }

    @Test
    fun partialMixedAgeUtxoUsesTaxOptimalLotsFirst() {
        val groupId = "group"
        val utxo = utxo(amountSats = 100_000_000, groupId = groupId)
        val purchases = mapOf(
            groupId to listOf(
                groupSlice(id = "old-low-basis", sats = 50_000_000, price = 20_000.0, date = "2023-01-01T00:00:00Z", groupId = groupId),
                groupSlice(id = "new-high-basis", sats = 50_000_000, price = 60_000.0, date = "2026-01-01T00:00:00Z", groupId = groupId),
            ),
        )

        val slices = selectDispositionSlicesTaxOptimal(
            utxos = listOf(utxo),
            purchasesByGroupId = purchases,
            requestedSats = 60_000_000,
            salePriceUsdPerBtc = 100_000.0,
            saleDate = Instant.parse("2026-05-13T00:00:00Z"),
        )

        assertEquals(50_000_000, slices.single { it.term == TaxTerm.LongTerm }.satsDisposed)
        assertEquals(10_000_000, slices.single { it.term == TaxTerm.ShortTerm }.satsDisposed)
        assertEquals(40_000.0, slices.filter { it.term == TaxTerm.LongTerm }.sumOf { it.gainUsd }, 0.01)
        assertEquals(4_000.0, slices.filter { it.term == TaxTerm.ShortTerm }.sumOf { it.gainUsd }, 0.01)
    }

    @Test
    fun missingPurchaseGroupFallsBackToUtxoBasisAndReceivedDate() {
        val utxo = utxo(
            amountSats = 50_000_000,
            groupId = null,
            receivedAt = "2023-01-01T00:00:00Z",
            costBasisUsd = 50_000.0,
        )

        val slices = selectDispositionSlicesTaxOptimal(
            utxos = listOf(utxo),
            purchasesByGroupId = emptyMap(),
            requestedSats = 25_000_000,
            salePriceUsdPerBtc = 100_000.0,
            saleDate = Instant.parse("2026-05-13T00:00:00Z"),
        )

        val slice = slices.single()
        assertTrue(slice.isFallbackEstimate)
        assertEquals(TaxTerm.LongTerm, slice.term)
        assertEquals(12_500.0, slice.basisUsd, 0.01)
        assertEquals(12_500.0, slice.gainUsd, 0.01)
    }

    @Test
    fun capitalGainNettingOffsetsShortAndLongBuckets() {
        val fullyOffset = netCapitalGains(shortTermGainUsd = 1_000.0, longTermGainUsd = -1_200.0)
        assertEquals(0.0, fullyOffset.netCapitalGainUsd, 0.01)
        assertEquals(0.0, fullyOffset.taxableShortTermUsd, 0.01)
        assertEquals(0.0, fullyOffset.taxableLongTermUsd, 0.01)

        val longTermAfterShortLoss = netCapitalGains(shortTermGainUsd = -250.0, longTermGainUsd = 1_000.0)
        assertEquals(750.0, longTermAfterShortLoss.netCapitalGainUsd, 0.01)
        assertEquals(0.0, longTermAfterShortLoss.taxableShortTermUsd, 0.01)
        assertEquals(750.0, longTermAfterShortLoss.taxableLongTermUsd, 0.01)
    }

    @Test
    fun longTermThresholdRequiresAtLeastThreeHundredSixtySixDays() {
        val acquired = Instant.parse("2025-05-13T00:00:00Z")

        assertFalse(isLongTermOn(acquired, Instant.parse("2026-05-13T00:00:00Z")))
        assertTrue(isLongTermOn(acquired, Instant.parse("2026-05-14T00:00:00Z")))
    }

    private fun purchase(id: String, sats: Long, price: Double, date: String, groupId: String) =
        Purchase(
            id = id,
            exchange = "test",
            purchaseDate = date,
            btcAmountSats = sats,
            btcPriceUsd = price,
            groupId = groupId,
        )

    private fun groupSlice(id: String, sats: Long, price: Double, date: String, groupId: String) =
        GroupPurchaseSlice(
            purchase = purchase(id, sats, price, date, groupId),
            receivedSats = sats,
            feesSats = 0L,
        )

    private fun utxo(
        amountSats: Long,
        groupId: String?,
        receivedAt: String? = null,
        costBasisUsd: Double? = null,
    ) = Utxo(
        id = "tx#0",
        txid = "tx",
        vout = 0,
        amountSats = amountSats,
        groupId = groupId,
        receivedAt = receivedAt,
        costBasisUsd = costBasisUsd,
    )
}
