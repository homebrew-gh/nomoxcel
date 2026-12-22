package io.nomoxcel.utxo.data

import org.junit.Assert.assertTrue
import org.junit.Test

class BitcoinNetworkServiceParsingTest {
    @Test
    fun hasDisplayableDataWhenMempoolFieldsPresent() {
        val stats = BitcoinNetworkStats(
            btcPriceUsd = null,
            satsPerUsd = null,
            marketCapUsdTrillions = null,
            btcAllTimeHighUsd = null,
            btcAllTimeHighDate = null,
            btcPerGoldOz = null,
            blockHeight = 950_955L,
            mempoolTxCount = 43_000,
            feeHighPrioritySatsPerVb = 2,
            feeLowPrioritySatsPerVb = 1,
            difficultyRetargetProgressPercent = 70.4,
            nextRetargetHeight = 951_552L,
            hashrateEhS = 982.0,
        )
        assertTrue(stats.hasDisplayableData())
    }
}
