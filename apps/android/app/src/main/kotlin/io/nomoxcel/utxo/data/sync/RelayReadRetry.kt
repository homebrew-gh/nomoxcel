package io.nomoxcel.utxo.data.sync

import kotlin.random.Random
import kotlinx.coroutines.delay

/**
 * Retries transient relay read failures with exponential backoff and jitter.
 * Used for WebSocket REQ/EOSE style pulls (Phase 0).
 */
suspend fun <T> withRelayReadRetries(
    maxAttempts: Int = 4,
    initialDelayMs: Long = 400,
    maxDelayMs: Long = 8000,
    block: suspend () -> Result<T>,
): Result<T> {
    var delayMs = initialDelayMs.coerceAtLeast(50L)
    var last: Result<T>? = null
    repeat(maxAttempts) { attempt ->
        val r = block()
        last = r
        if (r.isSuccess) return r
        if (attempt < maxAttempts - 1) {
            val jitter = Random.nextLong(0, (delayMs / 4).coerceAtLeast(50L))
            delay((delayMs + jitter).coerceAtMost(maxDelayMs))
            delayMs = (delayMs * 2).coerceAtMost(maxDelayMs)
        }
    }
    return last ?: Result.failure(IllegalStateException("relay read: no result"))
}
