package io.nomoxcel.utxo.data

import io.nomoxcel.utxo.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Aggregates Bitcoin price (CoinGecko), market cap, BTC/gold ratio, and network stats
 * (Mempool.space: block height, mempool count, fees, difficulty, hashrate).
 */
data class BitcoinNetworkStats(
    val btcPriceUsd: Double?,
    val satsPerUsd: Double?,
    val marketCapUsdTrillions: Double?,
    val btcAllTimeHighUsd: Double?,
    val btcAllTimeHighDate: String?,
    val btcPerGoldOz: Double?,
    val blockHeight: Long?,
    val mempoolTxCount: Int?,
    val feeHighPrioritySatsPerVb: Int?,
    val feeLowPrioritySatsPerVb: Int?,
    val difficultyRetargetProgressPercent: Double?,
    val nextRetargetHeight: Long?,
    val hashrateEhS: Double?,
) {
    fun hasDisplayableData(): Boolean =
        btcPriceUsd != null ||
            satsPerUsd != null ||
            marketCapUsdTrillions != null ||
            btcAllTimeHighUsd != null ||
            btcPerGoldOz != null ||
            blockHeight != null ||
            mempoolTxCount != null ||
            feeHighPrioritySatsPerVb != null ||
            feeLowPrioritySatsPerVb != null ||
            difficultyRetargetProgressPercent != null ||
            hashrateEhS != null

    fun hasOnChainData(): Boolean =
        blockHeight != null ||
            mempoolTxCount != null ||
            feeHighPrioritySatsPerVb != null ||
            feeLowPrioritySatsPerVb != null ||
            difficultyRetargetProgressPercent != null ||
            hashrateEhS != null
}

class BitcoinNetworkService {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    private var cachedCoinGecko: JSONObject? = null
    private var cachedCoinGeckoAtMs: Long = 0L

    suspend fun fetchNetworkStats(): BitcoinNetworkStats = withContext(Dispatchers.IO) {
        val priceData = fetchCoinGeckoBitcoin()
        var btcUsd = priceData?.optJSONObject("market_data")?.optJSONObject("current_price")?.optDouble("usd")
        val marketCapUsd = priceData?.optJSONObject("market_data")?.optJSONObject("market_cap")?.optDouble("usd")
        val athUsd = priceData?.optJSONObject("market_data")?.optJSONObject("ath")?.optDouble("usd")
        val athDate = priceData?.optJSONObject("market_data")?.optJSONObject("ath_date")?.optString("usd")
        val btcPerGold = priceData?.optJSONObject("market_data")?.optJSONObject("current_price")?.optDouble("xau")

        if (btcUsd == null || btcUsd <= 0) {
            btcUsd = fetchSpotPriceFallback()
        }

        val mempoolData = fetchMempoolStats()

        val satsPerUsd = if (btcUsd != null && btcUsd > 0) 100_000_000.0 / btcUsd else null
        val mcapTrillions = if (marketCapUsd != null && marketCapUsd > 0) marketCapUsd / 1e12 else null

        BitcoinNetworkStats(
            btcPriceUsd = btcUsd?.takeIf { it > 0 },
            satsPerUsd = satsPerUsd,
            marketCapUsdTrillions = mcapTrillions,
            btcAllTimeHighUsd = athUsd?.takeIf { it > 0 },
            btcAllTimeHighDate = athDate?.takeIf { it.isNotBlank() },
            btcPerGoldOz = btcPerGold?.takeIf { it > 0 },
            blockHeight = mempoolData.blockHeight,
            mempoolTxCount = mempoolData.mempoolCount,
            feeHighPrioritySatsPerVb = mempoolData.fastestFee,
            feeLowPrioritySatsPerVb = mempoolData.hourFee,
            difficultyRetargetProgressPercent = mempoolData.progressPercent,
            nextRetargetHeight = mempoolData.nextRetargetHeight,
            hashrateEhS = mempoolData.hashrateEhS,
        )
    }

    private fun fetchSpotPriceFallback(): Double? =
        fetchCoinGeckoSimplePrice() ?: fetchBinanceSpotPrice()

    private fun fetchCoinGeckoSimplePrice(): Double? {
        return try {
            val request = Request.Builder()
                .url("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd")
                .header("User-Agent", coingeckoUserAgent())
                .header("Accept", "application/json")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return null
                val body = response.body?.string() ?: return null
                JSONObject(body).optJSONObject("bitcoin")?.optDouble("usd")?.takeIf { it > 0 }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun fetchBinanceSpotPrice(): Double? {
        return try {
            val request = Request.Builder()
                .url("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT")
                .header("User-Agent", coingeckoUserAgent())
                .header("Accept", "application/json")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return null
                val body = response.body?.string() ?: return null
                JSONObject(body).optString("price").toDoubleOrNull()?.takeIf { it > 0 }
            }
        } catch (_: Exception) {
            null
        }
    }
    private fun fetchCoinGeckoBitcoin(): JSONObject? {
        val now = System.currentTimeMillis()
        if (cachedCoinGecko != null && now - cachedCoinGeckoAtMs < COINGECKO_CACHE_MS) {
            return cachedCoinGecko
        }
        return try {
            val request = Request.Builder()
                .url(
                    "https://api.coingecko.com/api/v3/coins/bitcoin" +
                        "?localization=false&tickers=false&market_data=true" +
                        "&community_data=false&developer_data=false",
                )
                .header("User-Agent", coingeckoUserAgent())
                .header("Accept", "application/json")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return null
                val body = response.body?.string() ?: return null
                JSONObject(body).also {
                    cachedCoinGecko = it
                    cachedCoinGeckoAtMs = now
                }
            }
        } catch (_: Exception) {
            cachedCoinGecko
        }
    }

    private data class MempoolData(
        val blockHeight: Long?,
        val mempoolCount: Int?,
        val fastestFee: Int?,
        val hourFee: Int?,
        val progressPercent: Double?,
        val nextRetargetHeight: Long?,
        val hashrateEhS: Double?,
    )

    private fun fetchMempoolStats(): MempoolData {
        val fromMempool = fetchMempoolSpaceStats()
        if (fromMempool.hasOnChainData()) return fromMempool
        val fromBlockstream = fetchBlockstreamStats()
        return mergeMempoolData(fromMempool, fromBlockstream)
    }

    private fun fetchMempoolSpaceStats(): MempoolData {
        val base = "https://mempool.space/api"
        val height = getPlainTextLong("$base/blocks/tip/height")
        val mempool = getJsonObject("$base/mempool")?.optInt("count")?.takeIf { it >= 0 }
        val fees = getJsonObject("$base/v1/fees/recommended")
        val fastestFee = fees?.optInt("fastestFee")?.takeIf { it >= 0 }
        val hourFee = fees?.optInt("hourFee")?.takeIf { it >= 0 }
        val difficulty = getJsonObject("$base/v1/difficulty-adjustment")
        val progressPercent = difficulty?.optDouble("progressPercent")?.takeIf { !it.isNaN() }
        val nextRetargetHeight = difficulty?.optDouble("nextRetargetHeight")?.toLong()?.takeIf { it > 0 }
        val hashrateEhS = getJsonObject("$base/v1/mining/hashrate/3d")
            ?.optDouble("currentHashrate")
            ?.takeIf { it > 0 }
            ?.let { it / 1e18 }

        return MempoolData(
            blockHeight = height,
            mempoolCount = mempool,
            fastestFee = fastestFee,
            hourFee = hourFee,
            progressPercent = progressPercent,
            nextRetargetHeight = nextRetargetHeight,
            hashrateEhS = hashrateEhS,
        )
    }

    private fun fetchBlockstreamStats(): MempoolData {
        val base = "https://blockstream.info/api"
        val height = getPlainTextLong("$base/blocks/tip/height")
        val mempool = getJsonObject("$base/mempool")?.optInt("count")?.takeIf { it >= 0 }
        val feeEstimates = getJsonObject("$base/fee-estimates")
        val fastestFee = feeEstimates?.keys()?.asSequence()?.mapNotNull { it.toIntOrNull() }?.minOrNull()
        val hourFee = feeEstimates?.optDouble("6")?.let { kotlin.math.ceil(it).toInt() }?.takeIf { it >= 0 }

        return MempoolData(
            blockHeight = height,
            mempoolCount = mempool,
            fastestFee = fastestFee,
            hourFee = hourFee,
            progressPercent = null,
            nextRetargetHeight = null,
            hashrateEhS = null,
        )
    }

    private fun MempoolData.hasOnChainData(): Boolean =
        blockHeight != null ||
            mempoolCount != null ||
            fastestFee != null ||
            hourFee != null ||
            progressPercent != null ||
            hashrateEhS != null

    private fun mergeMempoolData(primary: MempoolData, fallback: MempoolData): MempoolData =
        MempoolData(
            blockHeight = primary.blockHeight ?: fallback.blockHeight,
            mempoolCount = primary.mempoolCount ?: fallback.mempoolCount,
            fastestFee = primary.fastestFee ?: fallback.fastestFee,
            hourFee = primary.hourFee ?: fallback.hourFee,
            progressPercent = primary.progressPercent ?: fallback.progressPercent,
            nextRetargetHeight = primary.nextRetargetHeight ?: fallback.nextRetargetHeight,
            hashrateEhS = primary.hashrateEhS ?: fallback.hashrateEhS,
        )

    private fun getPlainTextLong(url: String): Long? {
        return try {
            val request = Request.Builder()
                .url(url)
                .header("User-Agent", coingeckoUserAgent())
                .header("Accept", "text/plain, application/json")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return null
                response.body?.string()?.trim()?.toLongOrNull()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun getJsonObject(url: String): JSONObject? {
        return try {
            val request = Request.Builder()
                .url(url)
                .header("User-Agent", coingeckoUserAgent())
                .header("Accept", "application/json")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return null
                val body = response.body?.string() ?: return null
                if (body.isBlank()) return null
                JSONObject(body)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun coingeckoUserAgent(): String =
        "NomoxcelUtxo/${BuildConfig.VERSION_NAME} (Android; contact: app user)"

    private companion object {
        const val COINGECKO_CACHE_MS = 5 * 60 * 1000L
    }
}
