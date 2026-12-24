package io.nomoxcel.utxo.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** The state of the Bitcoin network, the same for everybody. */
data class BitcoinNetworkStats(
    val blockHeight: Long? = null,
    val mempoolTxCount: Int? = null,
    val feeHighPrioritySatsPerVb: Int? = null,
    val feeLowPrioritySatsPerVb: Int? = null,
    val difficultyRetargetProgressPercent: Double? = null,
    val nextRetargetHeight: Long? = null,
    val hashrateEhS: Double? = null,
) {
    fun hasData(): Boolean = this != BitcoinNetworkStats()
}

/** Every bitcoin mined up to and including the block at [height]. */
fun coinsMinedBy(height: Long): Double {
    var left = height + 1
    var reward = 5_000_000_000L
    var sats = 0L
    while (left > 0 && reward > 0) {
        val blocks = minOf(left, 210_000L)
        sats += blocks * reward
        left -= blocks
        reward /= 2
    }
    return sats / 100_000_000.0
}

/**
 * Block height, fees and mining figures from mempool.space. Nothing about the person or their coins is in
 * these requests, and no price is asked for here: prices come from the person's own server.
 */
class BitcoinNetworkService {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    suspend fun fetchNetworkStats(): BitcoinNetworkStats = withContext(Dispatchers.IO) {
        val fees = json("/v1/fees/recommended")
        val difficulty = json("/v1/difficulty-adjustment")
        BitcoinNetworkStats(
            blockHeight = text("/blocks/tip/height")?.trim()?.toLongOrNull(),
            mempoolTxCount = json("/mempool")?.optInt("count", -1)?.takeIf { it >= 0 },
            feeHighPrioritySatsPerVb = fees?.optInt("fastestFee", -1)?.takeIf { it >= 0 },
            feeLowPrioritySatsPerVb = fees?.optInt("hourFee", -1)?.takeIf { it >= 0 },
            difficultyRetargetProgressPercent = difficulty?.optDouble("progressPercent")?.takeIf { !it.isNaN() },
            nextRetargetHeight = difficulty?.optLong("nextRetargetHeight")?.takeIf { it > 0 },
            hashrateEhS = json("/v1/mining/hashrate/3d")?.optDouble("currentHashrate")?.takeIf { it > 0 }?.let { it / 1e18 },
        )
    }

    private fun json(path: String): JSONObject? = text(path)?.let { runCatching { JSONObject(it) }.getOrNull() }

    private fun text(path: String): String? = runCatching {
        client.newCall(Request.Builder().url("https://mempool.space/api$path").build()).execute().use { r -> if (r.isSuccessful) r.body?.string() else null }
    }.getOrNull()
}
