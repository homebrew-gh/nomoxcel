package io.nomoxcel.utxo.data.sync

import io.nomoxcel.utxo.data.NsecKeys
import io.nomoxcel.utxo.data.NostrSigner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import io.nomoxcel.utxo.data.RelayOkHttpClient
import kotlin.random.Random

/**
 * Durable FIFO queue of signed kind-30078 events (wire JSON only, no decrypted app data).
 * Stored as a small JSON file under the app private files directory.
 *
 * Exposes [pendingCount] (drives the "syncing…" indicator in the top bar) and [deadEvents]
 * (emits a row each time the queue gives up on it after [MAX_ATTEMPTS_BEFORE_DEAD] attempts —
 * the UI uses this to show a sticky retry snackbar instead of silently dropping the change).
 */
class RelayPublishOutbox(
    private val store: RelayOutboxFileStore,
    appContext: android.content.Context,
) {

    private val appContext = appContext.applicationContext

    /** Cellular-friendly timeouts; recreated when LAN TLS trust setting changes. */
    private val client get() = RelayOkHttpClient.create(appContext)
    private val processMutex = Mutex()

    private val _pendingCount = MutableStateFlow(countPendingFromDisk())
    val pendingCount: StateFlow<Int> = _pendingCount.asStateFlow()

    private val _deadEvents = MutableSharedFlow<RelayOutboxRecord>(
        replay = 0,
        extraBufferCapacity = 16,
    )
    val deadEvents: SharedFlow<RelayOutboxRecord> = _deadEvents.asSharedFlow()

    suspend fun enqueue(relayUrl: String, signedEventJson: String, authMode: String): String =
        processMutex.withLock {
            val list = store.readAll()
            val id = store.newId()
            list.add(
                RelayOutboxRecord(
                    id = id,
                    relayUrl = relayUrl,
                    signedEventJson = signedEventJson,
                    authMode = authMode,
                    state = RelayOutboxStates.Pending,
                    nextAttemptAtMillis = 0L,
                ),
            )
            store.writeAll(list)
            _pendingCount.value = list.count { it.state == RelayOutboxStates.Pending }
            id
        }

    suspend fun anyPending(relayUrl: String, authMode: String): Boolean = processMutex.withLock {
        store.readAll().any { it.relayUrl == relayUrl && it.authMode == authMode && it.state == RelayOutboxStates.Pending }
    }

    suspend fun flushPendingForNsec(
        nsec: String,
        relayUrl: String,
    ): Result<Unit> = withContext(Dispatchers.IO) {
        processMutex.withLock {
            val keys = NsecKeys.parse(nsec).getOrElse { return@withContext Result.failure(it) }
            val sk = hexSecretToBytes(keys.secretKeyHex)
                ?: return@withContext Result.failure(IllegalArgumentException("invalid nsec key"))
            val auth = nsecAuthResponder(sk, keys.publicKeyHex)
            drainLocked(relayUrl, RelayOutboxAuthModes.NSec, auth)
            Result.success(Unit)
        }
    }

    suspend fun flushPendingForAmber(relayUrl: String, signer: NostrSigner, scope: CoroutineScope): Result<Unit> =
        withContext(Dispatchers.IO) {
            processMutex.withLock {
                val auth = amberAuthResponder(signer, scope)
                drainLocked(relayUrl, RelayOutboxAuthModes.Amber, auth)
                Result.success(Unit)
            }
        }

    /**
     * Reset every [RelayOutboxStates.Dead] row back to [RelayOutboxStates.Pending] with a fresh
     * attempt count, and return how many rows were revived. The next [flushPendingForNsec] /
     * [flushPendingForAmber] call will then pick them up. Used by the "Some changes failed to
     * sync — Retry" snackbar action.
     */
    suspend fun retryDead(): Int = processMutex.withLock {
        val list = store.readAll()
        var revived = 0
        for (i in list.indices) {
            val r = list[i]
            if (r.state == RelayOutboxStates.Dead) {
                list[i] = r.copy(
                    state = RelayOutboxStates.Pending,
                    attemptCount = 0,
                    nextAttemptAtMillis = 0L,
                    lastError = null,
                )
                revived++
            }
        }
        if (revived > 0) {
            store.writeAll(list)
            _pendingCount.value = list.count { it.state == RelayOutboxStates.Pending }
        }
        revived
    }

    /**
     * Drain eligible rows for the given (relayUrl, authMode) under the [processMutex].
     *
     * The list is read from disk **once** at the top, mutated in memory across all iterations,
     * and written back **once** at the end. Previously this read + wrote the entire file on
     * every iteration (2N file ops for N rows); now it does at most 2 file ops total per drain.
     *
     * Crash-safety: published events are content-addressable, so the relay deduplicates by
     * event id if a process kill mid-drain causes a re-publish. Backoff/attempt-count updates
     * are persisted only at the end; a crash mid-drain therefore retries failed rows without
     * waiting for backoff, which is acceptable (drain is reactive and rate-limited upstream).
     */
    private suspend fun drainLocked(relayUrl: String, authMode: String, auth: RelayAuthResponder) {
        val list = store.readAll()
        var dirty = false
        val newlyDead = mutableListOf<RelayOutboxRecord>()
        try {
            while (true) {
                val rowIdx = nextEligibleRowIndex(list, relayUrl, authMode) ?: break
                val row = list[rowIdx]

                if (row.attemptCount >= MAX_ATTEMPTS_BEFORE_DEAD) {
                    val deadRow = row.copy(state = RelayOutboxStates.Dead, lastError = "max publish attempts")
                    list[rowIdx] = deadRow
                    newlyDead += deadRow
                    dirty = true
                    continue
                }

                val sendResult = sendSignedKind30078Event(client, relayUrl, row.signedEventJson, auth)
                if (sendResult.isSuccess) {
                    list.removeAt(rowIdx)
                } else {
                    val nextAt = nextBackoffMillis(row.attemptCount)
                    list[rowIdx] = row.copy(
                        attemptCount = row.attemptCount + 1,
                        nextAttemptAtMillis = nextAt,
                        lastError = sendResult.exceptionOrNull()?.message,
                    )
                }
                dirty = true
            }
        } finally {
            if (dirty) store.writeAll(list)
            _pendingCount.value = list.count { it.state == RelayOutboxStates.Pending }
            for (dead in newlyDead) _deadEvents.tryEmit(dead)
        }
    }

    /** Index of the oldest pending eligible row for (relayUrl, authMode), or null if none. */
    private fun nextEligibleRowIndex(
        list: List<RelayOutboxRecord>,
        relayUrl: String,
        authMode: String,
    ): Int? {
        val now = System.currentTimeMillis()
        var bestIdx = -1
        var bestCreatedAt = Long.MAX_VALUE
        for (i in list.indices) {
            val r = list[i]
            if (r.relayUrl == relayUrl && r.authMode == authMode &&
                r.state == RelayOutboxStates.Pending &&
                r.nextAttemptAtMillis <= now &&
                r.createdAtMillis < bestCreatedAt
            ) {
                bestIdx = i
                bestCreatedAt = r.createdAtMillis
            }
        }
        return if (bestIdx < 0) null else bestIdx
    }

    /** Snapshot the on-disk pending count so the StateFlow seeds correctly across restarts. */
    private fun countPendingFromDisk(): Int =
        runCatching { store.readAll().count { it.state == RelayOutboxStates.Pending } }.getOrElse { 0 }

    private companion object {
        const val MAX_ATTEMPTS_BEFORE_DEAD = 48

        fun nextBackoffMillis(attempt: Int): Long {
            val exp = (2_000L * (1L shl attempt.coerceAtMost(10))).coerceAtMost(900_000L)
            return System.currentTimeMillis() + exp + Random.nextLong(100, 900)
        }
    }
}
