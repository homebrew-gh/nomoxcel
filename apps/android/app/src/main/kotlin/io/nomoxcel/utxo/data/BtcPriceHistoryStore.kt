package io.nomoxcel.utxo.data

import android.content.Context
import org.json.JSONArray
import java.io.File

/**
 * Persists merged BTC/USD samples on disk so charts can grow longer over time and work offline.
 * File: app files dir / [FILE_NAME]
 */
class BtcPriceHistoryStore(context: Context) {
    private val file = File(context.filesDir, FILE_NAME)

    fun load(): List<BtcUsdHistoryPoint> {
        if (!file.exists() || file.length() == 0L) return emptyList()
        return try {
            val text = file.readText()
            val arr = JSONArray(text)
            val out = ArrayList<BtcUsdHistoryPoint>(arr.length())
            for (i in 0 until arr.length()) {
                val row = arr.optJSONArray(i) ?: continue
                if (row.length() < 2) continue
                val t = row.optLong(0, -1L)
                val p = row.optDouble(1, Double.NaN)
                if (t < 0L || p.isNaN() || p <= 0) continue
                out.add(BtcUsdHistoryPoint(t, p))
            }
            out.sortedBy { it.timestampMillis }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun save(points: List<BtcUsdHistoryPoint>) {
        try {
            val sorted = points.sortedBy { it.timestampMillis }
            val trimmed = downsampleIfNeeded(sorted)
            val arr = JSONArray()
            for (p in trimmed) {
                val row = JSONArray()
                row.put(p.timestampMillis)
                row.put(p.priceUsdPerBtc)
                arr.put(row)
            }
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.writeText(arr.toString())
            tmp.renameTo(file)
        } catch (_: Exception) {
            // ignore disk errors
        }
    }

    private fun downsampleIfNeeded(sorted: List<BtcUsdHistoryPoint>): List<BtcUsdHistoryPoint> {
        if (sorted.size <= MAX_STORED_POINTS) return sorted
        val step = sorted.size.toDouble() / MAX_STORED_POINTS
        return List(MAX_STORED_POINTS) { k ->
            sorted[(k * step).toInt().coerceIn(0, sorted.size - 1)]
        }
    }

    companion object {
        private const val FILE_NAME = "btc_usd_history.json"
        private const val MAX_STORED_POINTS = 40_000
    }
}
