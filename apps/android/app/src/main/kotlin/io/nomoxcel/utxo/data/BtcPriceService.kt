package io.nomoxcel.utxo.data

import android.content.Context
import io.nomoxcel.utxo.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.util.TreeMap
import java.util.concurrent.TimeUnit

/** One sample from CoinGecko market_chart: unix ms and BTC price in USD (whole coin). */
data class BtcUsdHistoryPoint(val timestampMillis: Long, val priceUsdPerBtc: Double)

/**
 * Fetches current BTC/USD and chart history. Merges [BASELINE_ASSET_NAME] (bundled daily USD/BTC),
 * on-disk cache, and network APIs; later sources win on duplicate timestamps. Backfills with Binance
 * when needed toward [minStartTimeMillis].
 */
class BtcPriceService(
    private val appContext: Context,
    private val historyStore: BtcPriceHistoryStore,
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    /** Parsed once; same JSON shape as [BtcPriceHistoryStore] (`[[ms,usd],...]`). */
    private val bundledBaselinePoints: List<BtcUsdHistoryPoint> by lazy { readBundledBaselineOrEmpty() }

    suspend fun fetchBtcUsd(): Double? = withContext(Dispatchers.IO) {
        fetchFromCoinGecko() ?: fetchFromBinance()
    }

    /**
     * Newest USD/BTC from persisted chart history (after a successful market_chart merge), if any.
     * Used to bootstrap the header price when APIs fail briefly; not a substitute for live data long-term.
     */
    fun latestCachedSpotUsd(): Double? {
        val merged = mergePoints(listOf(bundledBaselinePoints, historyStore.load()))
        if (merged.isEmpty()) return null
        val p = merged.maxBy { it.timestampMillis }.priceUsdPerBtc
        return p.takeIf { it > 0 && !it.isNaN() }
    }

    /**
     * Chart series: merges on-disk cache with fresh API data, persists the union, then returns
     * points with time >= [minStartTimeMillis] (or ~1y back if null), downsampled to [maxPoints].
     */
    suspend fun fetchBtcUsdMarketChart(
        minStartTimeMillis: Long? = null,
        maxPoints: Int = 500,
    ): List<BtcUsdHistoryPoint>? = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        val minStart = (minStartTimeMillis ?: (now - 365L * 86_400_000L)).coerceAtLeast(0L)

        val cached = historyStore.load()
        val fresh = fetchFreshNetworkPoints()
        var merged = mergePoints(listOf(bundledBaselinePoints, cached, fresh))

        val targetOldest = (minStart - 86_400_000L).coerceAtLeast(0L)
        var backfillPasses = 0
        while (backfillPasses < 12) {
            val oldestPresent = merged.minOfOrNull { it.timestampMillis } ?: break
            if (oldestPresent <= targetOldest) break
            val endFrom = oldestPresent - 1L
            val more = fetchBinancePagesOlderThan(
                initialEndTime = endFrom,
                stopWhenOpenTimeAtOrBefore = targetOldest,
            )
            if (more.isEmpty()) break
            merged = mergePoints(merged, more)
            backfillPasses++
            try {
                Thread.sleep(150L)
            } catch (_: InterruptedException) {
                break
            }
        }
        if (merged.isNotEmpty()) {
            historyStore.save(merged)
        }

        val windowed = merged.filter { it.timestampMillis >= minStart }
        if (windowed.isEmpty()) return@withContext null
        downsampleHistory(windowed, maxPoints)
    }

    private fun fetchFreshNetworkPoints(): List<BtcUsdHistoryPoint> {
        val lists = listOfNotNull(
            fetchMarketChartFromCoinGecko("max"),
            fetchMarketChartFromCoinGecko("365"),
            fetchMarketChartFromCoinGecko("180"),
            fetchMarketChartFromCoinGecko("90"),
            fetchDailyKlinesFromBinancePage(endTime = System.currentTimeMillis()),
        )
        return mergePoints(lists)
    }

    private fun coingeckoGet(pathWithQuery: String): Request =
        Request.Builder()
            .url("https://api.coingecko.com/api/v3$pathWithQuery")
            .header("User-Agent", coingeckoUserAgent())
            .header("Accept", "application/json")
            .get()
            .build()

    private fun coingeckoUserAgent(): String =
        "NomoxcelUtxo/${BuildConfig.VERSION_NAME} (Android; contact: app user)"

    private fun fetchMarketChartFromCoinGecko(days: String): List<BtcUsdHistoryPoint>? {
        return try {
            val request = coingeckoGet("/coins/bitcoin/market_chart?vs_currency=usd&days=$days")
            val response = client.newCall(request).execute()
            if (!response.isSuccessful) return null
            val body = response.body?.string() ?: return null
            if (body.isBlank()) return null
            val json = JSONObject(body)
            if (json.has("status")) return null
            val prices = json.optJSONArray("prices") ?: return null
            parsePriceArray(prices).takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    /** One page of Binance daily klines ending at [endTime] (open time <= endTime). */
    private fun fetchDailyKlinesFromBinancePage(endTime: Long, limit: Int = 1000): List<BtcUsdHistoryPoint>? {
        return try {
            val request = Request.Builder()
                .url(
                    "https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&endTime=$endTime&limit=$limit"
                )
                .header("Accept", "application/json")
                .get()
                .build()
            val response = client.newCall(request).execute()
            if (!response.isSuccessful) return null
            val body = response.body?.string() ?: return null
            parseBinanceKlinesArray(JSONArray(body)).takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    /** Walk Binance daily klines backward from [initialEndTime] until coverage reaches [stopWhenOpenTimeAtOrBefore]. */
    private fun fetchBinancePagesOlderThan(
        initialEndTime: Long,
        stopWhenOpenTimeAtOrBefore: Long,
    ): List<BtcUsdHistoryPoint> {
        if (initialEndTime <= stopWhenOpenTimeAtOrBefore) return emptyList()
        val merged = TreeMap<Long, Double>()
        var endTime = initialEndTime
        var batches = 0
        // Binance returns up to ~1000 daily klines per call, so 24 batches covers ~65 years —
        // far more history than BTC has. The previous cap of 100 pages would happily spin for
        // 5+ minutes if the API returned overlapping/duplicate batches with non-monotonic
        // open-times (e.g. boundary points), so cap aggressively and bail out the moment we
        // stop making progress.
        var lastOldestOpen = Long.MAX_VALUE
        while (batches < 24 && endTime > stopWhenOpenTimeAtOrBefore) {
            // If we've already accumulated a point at or before the target, we have full
            // coverage and don't need another network round-trip. (The first batch typically
            // covers ~3 years on its own, so this triggers on subsequent passes only.)
            val accumulatedOldest = if (merged.isEmpty()) null else merged.firstKey()
            if (accumulatedOldest != null && accumulatedOldest <= stopWhenOpenTimeAtOrBefore) break

            val batch = fetchDailyKlinesFromBinancePage(endTime = endTime) ?: break
            if (batch.isEmpty()) break
            for (p in batch) {
                merged[p.timestampMillis] = p.priceUsdPerBtc
            }
            val oldestOpen = batch.minOf { it.timestampMillis }
            if (oldestOpen <= stopWhenOpenTimeAtOrBefore) break
            // Guard against APIs that return the same boundary batch repeatedly: if the
            // oldest open time didn't move backward, the page isn't progressing and we'd
            // otherwise loop until the batches cap.
            if (oldestOpen >= lastOldestOpen) break
            lastOldestOpen = oldestOpen
            endTime = oldestOpen - 1L
            batches++
            try {
                Thread.sleep(100L)
            } catch (_: InterruptedException) {
                break
            }
        }
        return merged.map { BtcUsdHistoryPoint(it.key, it.value) }
    }

    private fun parseBinanceKlinesArray(arr: JSONArray): List<BtcUsdHistoryPoint> {
        val raw = ArrayList<BtcUsdHistoryPoint>(arr.length())
        for (i in 0 until arr.length()) {
            val row = arr.optJSONArray(i) ?: continue
            if (row.length() < 5) continue
            val t = row.optLong(0, -1L)
            val close = row.optString(4, "").toDoubleOrNull() ?: continue
            if (t < 0L || close <= 0.0) continue
            raw.add(BtcUsdHistoryPoint(t, close))
        }
        return raw
    }

    private fun parsePriceArray(prices: JSONArray): List<BtcUsdHistoryPoint> {
        val raw = ArrayList<BtcUsdHistoryPoint>(prices.length())
        for (i in 0 until prices.length()) {
            val pair = prices.optJSONArray(i) ?: continue
            if (pair.length() < 2) continue
            val t = pair.optLong(0, -1L)
            val p = pair.optDouble(1, Double.NaN)
            if (t < 0 || p.isNaN() || p <= 0) continue
            raw.add(BtcUsdHistoryPoint(t, p))
        }
        return raw
    }

    private fun mergePoints(vararg lists: List<BtcUsdHistoryPoint>): List<BtcUsdHistoryPoint> =
        mergePoints(lists.asList())

    private fun mergePoints(lists: Collection<List<BtcUsdHistoryPoint>>): List<BtcUsdHistoryPoint> {
        val map = TreeMap<Long, Double>()
        for (list in lists) {
            for (p in list) {
                map[p.timestampMillis] = p.priceUsdPerBtc
            }
        }
        return map.map { BtcUsdHistoryPoint(it.key, it.value) }
    }

    private fun downsampleHistory(points: List<BtcUsdHistoryPoint>, maxPoints: Int): List<BtcUsdHistoryPoint> {
        if (points.size <= maxPoints) return points
        val step = points.size.toDouble() / maxPoints
        return List(maxPoints) { k ->
            val idx = (k * step).toInt().coerceIn(0, points.size - 1)
            points[idx]
        }
    }

    private fun fetchFromCoinGecko(): Double? {
        return try {
            val request = coingeckoGet("/simple/price?ids=bitcoin&vs_currencies=usd")
            val response = client.newCall(request).execute()
            if (!response.isSuccessful) return null
            val body = response.body?.string() ?: return null
            val json = JSONObject(body)
            json.optJSONObject("bitcoin")?.optDouble("usd").takeIf { it != 0.0 }
        } catch (_: Exception) {
            null
        }
    }

    private fun fetchFromBinance(): Double? {
        return try {
            val request = Request.Builder()
                .url("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT")
                .get()
                .build()
            val response = client.newCall(request).execute()
            if (!response.isSuccessful) return null
            val body = response.body?.string() ?: return null
            val json = JSONObject(body)
            json.optString("price").toDoubleOrNull()
        } catch (_: Exception) {
            null
        }
    }

    private fun readBundledBaselineOrEmpty(): List<BtcUsdHistoryPoint> {
        return try {
            appContext.assets.open(BASELINE_ASSET_NAME).use { stream ->
                parseStoredHistoryJson(stream.bufferedReader().readText())
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    /** Same format as [BtcPriceHistoryStore] file: JSON array of `[timestampMillis, priceUsdPerBtc]`. */
    private fun parseStoredHistoryJson(text: String): List<BtcUsdHistoryPoint> {
        if (text.isBlank()) return emptyList()
        return try {
            val arr = JSONArray(text)
            val raw = ArrayList<BtcUsdHistoryPoint>(arr.length())
            for (i in 0 until arr.length()) {
                val pair = arr.optJSONArray(i) ?: continue
                if (pair.length() < 2) continue
                val t = pair.optLong(0, -1L)
                val p = pair.optDouble(1, Double.NaN)
                if (t < 0L || p.isNaN() || p <= 0) continue
                raw.add(BtcUsdHistoryPoint(t, p))
            }
            raw.sortedBy { it.timestampMillis }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private companion object {
        const val BASELINE_ASSET_NAME = "btc_usd_history_baseline.json"
    }
}
