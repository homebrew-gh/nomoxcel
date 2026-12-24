package io.nomoxcel.utxo.data

/** One day's Bitcoin price in dollars. */
data class BtcUsdHistoryPoint(val timestampMillis: Long, val priceUsdPerBtc: Double)
