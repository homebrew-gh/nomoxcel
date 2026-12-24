package io.nomoxcel.utxo.data

import org.junit.Assert.assertEquals
import org.junit.Test

class CostBasisMathTest {
    @Test
    fun investedUsdFromUtxosSumsPerUtxoCostBasis() {
        val rows = listOf(
            row(3_319_280, 62_155.55),
            row(5_100_000, 66_685.95),
            row(1_933_624, 77_554.73),
            row(2_175_429, 80_392.17),
            row(2_230_151, 78_462.56),
            row(2_414_012, 72_474.36),
            row(2_621_885, 66_740.48),
            row(2_411_481, 72_566.62),
            row(2_642_383, 66_225.69),
        )
        val purchases = rows.mapIndexed { index, (sats, priceUsd) ->
            purchase("p$index", sats, priceUsd)
        }
        val groups = purchases.mapIndexed { index, purchase ->
            PurchaseGroup(
                id = "g$index",
                name = "Assigned",
                purchaseIds = listOf(purchase.id),
                allocations = listOf(
                    PurchaseAllocation(
                        purchaseId = purchase.id,
                        sats = purchase.btcAmountSats,
                    ),
                ),
                createdAt = "2024-01-01T00:00:00Z",
            )
        }
        val utxos = rows.mapIndexed { index, (sats, priceUsd) ->
            Utxo(
                id = "utxo-$index",
                txid = "tx",
                vout = index,
                amountSats = sats,
                groupId = groups[index].id,
                costBasisUsd = priceUsd,
                fundId = "emergency",
            )
        }
        val byGroup = purchasesByGroupId(purchases, groups)
        val investedUsd = investedUsdFromUtxos(utxos, byGroup)
        assertEquals(17_462.69, investedUsd, 1.0)
    }

    private fun row(sats: Long, priceUsd: Double) = sats to priceUsd

    private fun purchase(id: String, sats: Long, priceUsd: Double) = Purchase(
        id = id,
        exchange = "test",
        purchaseDate = "2024-01-01",
        btcAmountSats = sats,
        btcPriceUsd = priceUsd,
    )
}

class CoinsMinedTest {
    @Test fun `the coins mined halve every 210,000 blocks`() {
        org.junit.Assert.assertEquals(listOf(50.0, 10_500_000.0, 10_500_025.0, 15_750_000.0, 18_375_000.0, 19_687_500.0),
            listOf(0L, 209_999L, 210_000L, 419_999L, 629_999L, 839_999L).map(::coinsMinedBy))
        org.junit.Assert.assertEquals(20_999_999.9769, coinsMinedBy(50_000_000L), 1e-6)
    }
}
