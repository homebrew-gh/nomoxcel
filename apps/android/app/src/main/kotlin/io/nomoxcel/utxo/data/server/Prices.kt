package io.nomoxcel.utxo.data.server

import io.nomoxcel.utxo.data.BtcUsdHistoryPoint
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.time.LocalDate
import java.time.ZoneOffset

/** The highest daily price, and the day it was. */
data class HighestPrice(val usd: Double, val day: LocalDate)

/**
 * Bitcoin's price, from the person's own server and nowhere else. The last answers are kept in [file] for
 * when it can't be reached; prices are public, so that file isn't sealed.
 */
class Prices(private val file: File, private val net: () -> Sender?) {
    @Serializable private data class Kept(val spot: String? = null, val days: Map<String, String> = emptyMap())

    private val one = Mutex()
    private var kept: Kept? = null
    private val _spot = MutableStateFlow<Double?>(null)
    val spot: StateFlow<Double?> = _spot

    private suspend fun known(): Kept = kept ?: withContext(Dispatchers.IO) {
        runCatching { Json.decodeFromString(Kept.serializer(), file.readText()) }.getOrDefault(Kept())
    }.also { kept = it }

    private suspend fun keep(k: Kept) {
        if (k == kept) return
        kept = k
        withContext(Dispatchers.IO) {
            runCatching {
                val part = File(file.path + ".part")
                part.writeText(Json.encodeToString(Kept.serializer(), k))
                part.renameTo(file)
            }
        }
    }

    /** Ask for the price now; without an answer the last one stays. */
    suspend fun refresh() = one.withLock {
        val had = known()
        val now = ask("/btc/price")?.str("usd")
        if (now != null) keep(had.copy(spot = now))
        _spot.value = (now ?: had.spot ?: had.days.maxByOrNull { it.key }?.value)?.toDoubleOrNull()
    }

    private suspend fun days(): Map<String, String> = one.withLock {
        val had = known()
        // The newest day kept may have been a day still going on.
        val from = had.days.keys.maxOrNull()
        val more = ask("/btc/history" + (from?.let { "?from=$it" } ?: ""))?.objects("days").orEmpty().mapNotNull { d -> d.str("date")?.let { a -> d.str("usd")?.let { a to it } } }
        if (more.isNotEmpty()) keep(had.copy(days = (had.days + more).toSortedMap()))
        known().days
    }

    /** Daily prices since [minStartMillis], thinned to what a chart can show, or null when there are none. */
    suspend fun history(minStartMillis: Long, maxPoints: Int = 1600): List<BtcUsdHistoryPoint>? {
        val all = days().mapNotNull { (d, usd) -> usd.toDoubleOrNull()?.let { BtcUsdHistoryPoint(LocalDate.parse(d).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(), it) } }
            .filter { it.timestampMillis >= minStartMillis }.sortedBy { it.timestampMillis }
        if (all.size <= maxPoints) return all.ifEmpty { null }
        // Always with the newest day, which is where the chart ends.
        return List(maxPoints) { all[(it.toLong() * (all.size - 1) / (maxPoints - 1)).toInt()] }
    }

    suspend fun highest(): HighestPrice? = days().mapNotNull { (d, usd) -> usd.toDoubleOrNull()?.let { HighestPrice(it, LocalDate.parse(d)) } }.maxByOrNull { it.usd }

    private suspend fun ask(path: String): JsonObject? = try {
        net()?.send("GET", path, null) as? JsonObject
    } catch (_: Unreachable) {
        null
    } catch (_: ApiError) {
        null
    }
}
