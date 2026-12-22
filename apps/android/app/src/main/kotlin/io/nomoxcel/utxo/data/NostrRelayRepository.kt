package io.nomoxcel.utxo.data

import android.util.Log
import io.nomoxcel.utxo.data.sync.RelayOutboxAuthModes
import io.nomoxcel.utxo.data.RelayOkHttpClient
import io.nomoxcel.utxo.data.sync.RelayPublishOutbox
import io.nomoxcel.utxo.data.sync.buildSignedAuthEventJson
import io.nomoxcel.utxo.data.sync.hexSecretToBytes
import io.nomoxcel.utxo.data.sync.nsecAuthResponder
import io.nomoxcel.utxo.data.sync.sendSignedKind30078Event
import io.nomoxcel.utxo.data.sync.serializeEventForId
import io.nomoxcel.utxo.data.sync.withRelayReadRetries
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.security.MessageDigest
import java.util.Timer
import java.time.Instant
import java.util.TimerTask
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume

private const val KIND_APP_DATA = 30078

private const val RELAY_APP_DATA_EVENT_LIMIT = 1024
private const val FETCH_EVENTS_HARD_TIMEOUT_MS = 45_000L
/**
 * The REQ uses an explicit `#d` filter (see [APP_DATA_D_TAGS]) so the relay returns events
 * for exactly the d-tags this app knows about — EOSE then becomes a deterministic "you have
 * everything that exists for this query" signal. We still wait this short window after EOSE
 * as a safety net for relays that send a final straggler EVENT just after EOSE.
 */
private const val EOSE_DRAIN_DEBOUNCE_MS = 500L

/**
 * If we haven't seen an AUTH challenge after this long, assume the relay does not require
 * AUTH and send the REQ unconditionally. Generous because slow cellular links can take
 * several seconds for the AUTH challenge to round-trip; if we send REQ too early on a relay
 * that DOES require AUTH, the relay replies with `CLOSED auth-required` and the whole
 * fetch fails.
 */
private const val AUTH_WAIT_FALLBACK_MS = 7_000L

/**
 * Reset on every received EVENT, cancelled on EOSE. If this fires we know the relay went
 * silent mid-subscription without sending EOSE — failing here lets [withRelayReadRetries] try
 * again instead of waiting the full hard timeout and caching a partial event set as a silent
 * success.
 */
private const val STALL_TIMEOUT_MS = 15_000L

private val json = Json { ignoreUnknownKeys = true }

private const val TAG = "NostrRelay"

private data class TaggedEvent(val dTag: String, val content: String, val createdAt: Long)

/**
 * Fetches app data from a Nostr relay (kind 30078), decrypts with NIP-44 (nsec keypair).
 * Publishes replaceable events; sends are queued for retry when [publishOutbox] is set.
 *
 * Sharded lists (purchases, utxos, spends): see the doc on [AmberRelayRepository] and
 * [Sharding.kt]. The nsec path can decrypt locally with no Amber round trip, so the K extra
 * cold-load decrypts are negligible here vs. the Amber path.
 */
class NostrRelayRepository(
    private val nsec: String,
    relayUrls: List<String>,
    private val publishOutbox: RelayPublishOutbox?,
    appContext: android.content.Context,
) : RelayRepository {

    private val appContext = appContext.applicationContext

    private val readRelayUrl: String = relayUrls.first()
    /** Distinct URLs in list order; each gets the same signed event on publish. */
    private val publishRelayUrls: List<String> = relayUrls.distinct()

    private val keys = NsecKeys.parse(nsec).getOrElse { throw it }
    private val secretKeyBytes = hexSecretToBytes(keys.secretKeyHex)!!

    /**
     * OkHttp's defaults (10s connect, 10s read, no ping interval) are aggressive for slow
     * cellular: TLS handshake on weak 4G or 1-bar 5G can exceed 10s, and a silent server
     * stall longer than 10s kills the WebSocket. Bumping the timeouts and enabling ping
     * frames keeps long-lived relay reads alive while still detecting truly dead links.
     */
    private val client get() = RelayOkHttpClient.create(appContext)

    /**
     * Serializes every read-modify-write mutation. Each mutation is "fetch latest list, merge,
     * publish replaceable" — without this lock, two concurrent calls would each fetch the same
     * stale list and the second's replaceable would silently overwrite the first's. With
     * sharding, only ops touching the same shard would clobber, but the lock is still needed
     * to keep that case correct on a single device.
     */
    private val writeMutex = Mutex()

    override suspend fun flushPublishOutbox(): Result<Unit> = withContext(Dispatchers.IO) {
        val ob = publishOutbox ?: return@withContext Result.success(Unit)
        for (url in publishRelayUrls) {
            ob.flushPendingForNsec(nsec, url).getOrElse { return@withContext Result.failure(it) }
        }
        Result.success(Unit)
    }

    private fun buildSignedReplaceableAppDataJson(dTag: String, content: String): String {
        val createdAt = System.currentTimeMillis() / 1000
        val tags = listOf(listOf("d", dTag))
        val serialized = serializeEventForId(keys.publicKeyHex, createdAt, KIND_APP_DATA, tags, content)
        val idBytes = MessageDigest.getInstance("SHA-256").digest(serialized.toByteArray(Charsets.UTF_8))
        val sig = NostrSign.sign(secretKeyBytes, idBytes)
        val idHex = NostrSign.bytesToHex(idBytes)
        val sigHex = NostrSign.bytesToHex(sig)
        val contentEsc = content.replace("\\", "\\\\").replace("\"", "\\\"")
        return """{"id":"$idHex","pubkey":"${keys.publicKeyHex}","created_at":$createdAt,"kind":$KIND_APP_DATA,"tags":[["d","$dTag"]],"content":"$contentEsc","sig":"$sigHex"}"""
    }

    // ---- Sharded state: read ----

    /**
     * Per-shard failures (corrupt event, transient decrypt error) are downgraded to an empty
     * shard with a warning log so a single flaky shard does not hide every other item in the
     * list. Mutations always re-publish the affected shard, so a successful write fixes it.
     * Legacy decrypt failures still abort because pre-migration data lives entirely there.
     */
    private fun readPurchasesShardedState(events: List<TaggedEvent>): Result<PurchasesShardedState> = runCatching {
        val legacy = decodeLegacyPurchases(events).getOrThrow()
        val shards = (0 until SHARD_COUNT).map { i ->
            decodeShardListFromEvents(events, purchasesShardDTag(i)) { plain ->
                json.decodeFromString<PurchaseListPayload>(plain).purchases
            }.getOrElse { e ->
                Log.w(TAG, "readPurchasesShardedState: shard $i decode failed; treating as empty", e)
                emptyList()
            }
        }
        val shardIds = shards.flatten().mapTo(HashSet()) { it.id }
        val cleanLegacy = legacy.filter { it.id !in shardIds }
        PurchasesShardedState(legacy = cleanLegacy, shards = shards)
    }

    private fun readUtxosShardedState(events: List<TaggedEvent>): Result<UtxosShardedState> = runCatching {
        val legacy = decodePayloadListFromLatestEvent(events, D_TAG_UTXOS_LEGACY) { plain ->
            json.decodeFromString<UtxoListPayload>(plain).utxos
        }.getOrThrow()
        val shards = (0 until SHARD_COUNT).map { i ->
            decodeShardListFromEvents(events, utxosShardDTag(i)) { plain ->
                json.decodeFromString<UtxoListPayload>(plain).utxos
            }.getOrElse { e ->
                Log.w(TAG, "readUtxosShardedState: shard $i decode failed; treating as empty", e)
                emptyList()
            }
        }
        val shardIds = shards.flatten().mapTo(HashSet()) { it.id }
        val cleanLegacy = legacy.filter { it.id !in shardIds }
        UtxosShardedState(legacy = cleanLegacy, shards = shards)
    }

    private fun readSpendsShardedState(events: List<TaggedEvent>): Result<SpendsShardedState> = runCatching {
        val legacy = decodePayloadListFromLatestEvent(events, D_TAG_SPENDS_LEGACY) { plain ->
            json.decodeFromString<SpendListPayload>(plain).spends
        }.getOrThrow()
        val shards = (0 until SHARD_COUNT).map { i ->
            decodeShardListFromEvents(events, spendsShardDTag(i)) { plain ->
                json.decodeFromString<SpendListPayload>(plain).spends
            }.getOrElse { e ->
                Log.w(TAG, "readSpendsShardedState: shard $i decode failed; treating as empty", e)
                emptyList()
            }
        }
        val shardIds = shards.flatten().mapTo(HashSet()) { it.id }
        val cleanLegacy = legacy.filter { it.id !in shardIds }
        SpendsShardedState(legacy = cleanLegacy, shards = shards)
    }

    /** Decode legacy purchases d-tag, with manifest+chunks fallback for older clients. */
    private fun decodeLegacyPurchases(events: List<TaggedEvent>): Result<List<Purchase>> = runCatching {
        val main = events.find { it.dTag == D_TAG_PURCHASES_LEGACY } ?: return@runCatching emptyList()
        if (main.content.isBlank()) return@runCatching emptyList()
        val plain = Nip44.decrypt(main.content, keys.secretKeyHex, keys.publicKeyHex).getOrThrow()
        if (plain.isBlank()) return@runCatching emptyList()
        val obj = json.parseToJsonElement(plain).jsonObject
        if (obj["chunk_count"] != null) {
            val manifest = json.decodeFromString<PurchaseListManifest>(plain)
            val all = mutableListOf<Purchase>()
            for (i in 0 until manifest.chunkCount) {
                val dTag = "$D_TAG_PURCHASES_LEGACY.$i"
                val ev = events.find { it.dTag == dTag }
                    ?: error(
                        "Relay returned purchases manifest (${manifest.chunkCount} chunks) but chunk $i " +
                            "was not loaded yet — try Refresh.",
                    )
                val chunkPlain = Nip44.decrypt(ev.content, keys.secretKeyHex, keys.publicKeyHex).getOrThrow()
                val chunk = json.decodeFromString<PurchaseListChunk>(chunkPlain)
                all.addAll(chunk.purchases)
            }
            all.sortedBy { it.purchaseDate }
        } else {
            runCatching { json.decodeFromString<PurchaseListPayload>(plain) }.getOrNull()?.purchases ?: emptyList()
        }
    }

    /** Decode a single shard d-tag (always a flat payload, no manifest). */
    private fun <T> decodeShardListFromEvents(
        events: List<TaggedEvent>,
        dTag: String,
        parse: (String) -> List<T>,
    ): Result<List<T>> = runCatching {
        val ev = events.find { it.dTag == dTag } ?: return@runCatching emptyList()
        if (ev.content.isBlank()) return@runCatching emptyList()
        val plainResult = Nip44.decrypt(ev.content, keys.secretKeyHex, keys.publicKeyHex)
        if (plainResult.isFailure) return@runCatching emptyList()
        val plain = plainResult.getOrThrow()
        if (plain.isBlank()) return@runCatching emptyList()
        runCatching { parse(plain) }.getOrNull() ?: emptyList()
    }

    private fun <T> decodePayloadFromLatestEvent(
        events: List<TaggedEvent>,
        dTag: String,
        parse: (String) -> T?,
    ): Result<T?> = runCatching {
        val matching = events.filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
        if (matching.isEmpty()) return@runCatching null
        var lastErr: Throwable? = null
        for (ev in matching) {
            if (ev.content.isBlank()) continue
            val plainResult = Nip44.decrypt(ev.content, keys.secretKeyHex, keys.publicKeyHex)
            if (plainResult.isFailure) {
                lastErr = plainResult.exceptionOrNull()
                continue
            }
            val plain = plainResult.getOrThrow()
            runCatching { parse(plain) }
                .onSuccess { return@runCatching it }
                .onFailure { lastErr = it }
        }
        if (lastErr != null) throw lastErr!!
        null
    }

    /** Newest-first decrypt+parse for one d-tag (same rules as [fetchByDTag]). */
    private fun <T> decodePayloadListFromLatestEvent(
        events: List<TaggedEvent>,
        dTag: String,
        parse: (String) -> List<T>,
    ): Result<List<T>> = runCatching {
        val matching = events.filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
        if (matching.isEmpty()) return@runCatching emptyList()
        var lastErr: Throwable? = null
        for (ev in matching) {
            if (ev.content.isBlank()) continue
            val plainResult = Nip44.decrypt(ev.content, keys.secretKeyHex, keys.publicKeyHex)
            if (plainResult.isFailure) {
                lastErr = plainResult.exceptionOrNull()
                continue
            }
            val plain = plainResult.getOrThrow()
            runCatching { parse(plain) }
                .onSuccess { return@runCatching it }
                .onFailure { lastErr = it }
        }
        if (lastErr != null) throw lastErr!!
        emptyList()
    }

    // ---- Purchases ----

    override suspend fun fetchPurchases(): Result<List<Purchase>> = withContext(Dispatchers.IO) {
        withRelayReadRetries {
            fetchAllAppDataEvents().mapCatching { readPurchasesShardedState(it).getOrThrow().all }
        }
    }

    override suspend fun fetchAllAppData(): Result<AppDataSnapshot> = withContext(Dispatchers.IO) {
        val events = withRelayReadRetries { fetchAllAppDataEvents() }
            .getOrElse { return@withContext Result.failure(it) }

        val purchases = readPurchasesShardedState(events).map { it.all }
        val utxos = readUtxosShardedState(events).map { it.all }
        val spends = readSpendsShardedState(events).map { it.all }
        val wallets = decodePayloadListFromLatestEvent(events, D_TAG_WALLETS) { plain ->
            json.decodeFromString<WalletListPayload>(plain).wallets
        }
        val funds = decodePayloadListFromLatestEvent(events, D_TAG_FUNDS) { plain ->
            json.decodeFromString<FundListPayload>(plain).funds
        }
        val groups = decodePayloadListFromLatestEvent(events, D_TAG_PURCHASE_GROUPS) { plain ->
            json.decodeFromString<PurchaseGroupListPayload>(plain).groups
        }
        val taxProfile = decodePayloadFromLatestEvent(events, D_TAG_TAX_PROFILE) { plain ->
            taxProfileFromPayload(json.decodeFromString<TaxProfilePayload>(plain))
        }
        val savingsGoals = decodePayloadListFromLatestEvent(events, D_TAG_SAVINGS_GOALS) { plain ->
            json.decodeFromString<SavingsGoalsPayload>(plain).goals
        }

        Result.success(
            AppDataSnapshot(
                purchases = purchases,
                utxos = utxos,
                wallets = wallets,
                funds = funds,
                purchaseGroups = groups,
                spends = spends,
                taxProfile = taxProfile,
                savingsGoals = savingsGoals,
            ),
        )
    }

    override suspend fun addPurchase(purchase: Purchase): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val after = applyPurchaseAdd(before, purchase)
            publishPurchasesDiff(before, after)
        }
    }

    override suspend fun updatePurchase(purchase: Purchase): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val after = applyPurchaseUpdate(before, purchase)
            publishPurchasesDiff(before, after)
        }
    }

    override suspend fun deletePurchase(purchaseId: String): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val after = applyPurchaseDelete(before, purchaseId)
            publishPurchasesDiff(before, after)
        }
    }

    // ---- UTXOs ----

    override suspend fun fetchUtxos(): Result<List<Utxo>> = withContext(Dispatchers.IO) {
        withRelayReadRetries {
            fetchAllAppDataEvents().mapCatching { readUtxosShardedState(it).getOrThrow().all }
        }
    }

    override suspend fun addUtxo(utxo: Utxo): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val after = applyUtxoAdd(before, utxo)
            publishUtxosDiff(before, after)
        }
    }

    override suspend fun updateUtxo(utxo: Utxo): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            if (before.all.none { it.id == utxo.id }) {
                return@withContext Result.failure(IllegalArgumentException("UTXO ${utxo.id} not in list"))
            }
            val after = applyUtxoUpdate(before, utxo)
            publishUtxosDiff(before, after)
        }
    }

    override suspend fun deleteUtxo(utxoId: String): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val after = applyUtxoDelete(before, utxoId)
            publishUtxosDiff(before, after)
        }
    }

    // ---- Wallets, funds, groups (un-sharded) ----

    override suspend fun fetchWallets(): Result<List<Wallet>> = withContext(Dispatchers.IO) {
        withRelayReadRetries {
            fetchByDTag(D_TAG_WALLETS) { content ->
                val plain = Nip44.decrypt(content, keys.secretKeyHex, keys.publicKeyHex).getOrThrow()
                json.decodeFromString<WalletListPayload>(plain).wallets
            }
        }
    }

    override suspend fun addWallet(wallet: Wallet): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val current = fetchWallets().getOrElse { return@withContext Result.failure(it) }
            val payload = WalletListPayload(v = 2, updatedAt = Instant.now().toString(), wallets = current + wallet)
            val plain = json.encodeToString(payload)
            val ciphertext = Nip44.encrypt(plain, keys.secretKeyHex, keys.publicKeyHex).getOrElse { e -> return@withContext Result.failure(e) }
            publishReplaceable(D_TAG_WALLETS, ciphertext)
        }
    }

    override suspend fun fetchFunds(): Result<List<Fund>> = withContext(Dispatchers.IO) {
        withRelayReadRetries {
            fetchByDTag(D_TAG_FUNDS) { content ->
                val plain = Nip44.decrypt(content, keys.secretKeyHex, keys.publicKeyHex).getOrThrow()
                json.decodeFromString<FundListPayload>(plain).funds
            }
        }
    }

    override suspend fun addFund(fund: Fund): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val current = fetchFunds().getOrElse { return@withContext Result.failure(it) }
            val payload = FundListPayload(v = 2, updatedAt = Instant.now().toString(), funds = current + fund)
            val plain = json.encodeToString(payload)
            val ciphertext = Nip44.encrypt(plain, keys.secretKeyHex, keys.publicKeyHex).getOrElse { e -> return@withContext Result.failure(e) }
            publishReplaceable(D_TAG_FUNDS, ciphertext)
        }
    }

    override suspend fun fetchPurchaseGroups(): Result<List<PurchaseGroup>> = withContext(Dispatchers.IO) {
        withRelayReadRetries {
            fetchByDTag(D_TAG_PURCHASE_GROUPS) { content ->
                val plain = Nip44.decrypt(content, keys.secretKeyHex, keys.publicKeyHex).getOrThrow()
                json.decodeFromString<PurchaseGroupListPayload>(plain).groups
            }
        }
    }

    // ---- Spends ----

    override suspend fun fetchSpends(): Result<List<Spend>> = withContext(Dispatchers.IO) {
        withRelayReadRetries {
            fetchAllAppDataEvents().mapCatching { readSpendsShardedState(it).getOrThrow().all }
        }
    }

    override suspend fun addSpend(spend: Spend): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val utxoState = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val purchases = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }.all
            val (newUtxoList, finalSpend) = applySpendToUtxos(spend, utxoState.all, purchases).getOrElse { e ->
                return@withContext Result.failure(e)
            }
            val utxosAfter = redistributeUtxos(newUtxoList)
            publishUtxosDiff(utxoState, utxosAfter).getOrElse { return@withContext Result.failure(it) }

            val spendsBefore = readSpendsShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val spendsAfter = applySpendAdd(spendsBefore, finalSpend)
            publishSpendsDiff(spendsBefore, spendsAfter)
        }
    }

    override suspend fun updateSpend(spend: Spend): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val before = readSpendsShardedState(events).getOrElse { return@withContext Result.failure(it) }
            if (before.all.none { it.id == spend.id }) {
                return@withContext Result.failure(IllegalArgumentException("Spend not found"))
            }
            val after = applySpendUpdate(before, spend)
            publishSpendsDiff(before, after)
        }
    }

    override suspend fun deleteSpend(spendId: String): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }
            val spendsBefore = readSpendsShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val spend = spendsBefore.all.find { it.id == spendId }
                ?: return@withContext Result.failure(IllegalArgumentException("Spend not found"))
            val utxosBefore = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val restored = reverseSpendOnUtxos(spend, utxosBefore.all).getOrElse { e ->
                return@withContext Result.failure(e)
            }
            val utxosAfter = redistributeUtxos(restored)
            publishUtxosDiff(utxosBefore, utxosAfter).getOrElse { return@withContext Result.failure(it) }

            val spendsAfter = applySpendDelete(spendsBefore, spendId)
            publishSpendsDiff(spendsBefore, spendsAfter)
        }
    }

    override suspend fun saveTaxProfile(profile: TaxProfile): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val payload = TaxProfilePayload(
                v = 3,
                updatedAt = Instant.now().toString(),
                filingStatus = profile.filingStatus,
                taxableOrdinaryIncomeUsd = profile.taxableOrdinaryIncomeUsd,
                state = profile.state,
                taxRulesYear = profile.taxRulesYear,
                stateCapGainsRatePct = profile.stateCapGainsRatePct,
                stateRateLabel = profile.stateRateLabel,
                localCapGainsRatePct = profile.localCapGainsRatePct,
                localRateLabel = profile.localRateLabel,
                rateNotes = profile.rateNotes,
                applyMdCapGainsSurtax = profile.applyMdCapGainsSurtax,
            )
            val plain = json.encodeToString(payload)
            val ciphertext = Nip44.encrypt(plain, keys.secretKeyHex, keys.publicKeyHex)
                .getOrElse { return@withContext Result.failure(it) }
            publishReplaceable(D_TAG_TAX_PROFILE, ciphertext)
        }
    }

    override suspend fun saveSavingsGoals(goals: List<SavingsGoal>): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val payload = SavingsGoalsPayload(v = 1, updatedAt = Instant.now().toString(), goals = goals)
            val plain = json.encodeToString(payload)
            val ciphertext = Nip44.encrypt(plain, keys.secretKeyHex, keys.publicKeyHex)
                .getOrElse { return@withContext Result.failure(it) }
            publishReplaceable(D_TAG_SAVINGS_GOALS, ciphertext)
        }
    }

    override suspend fun assignPurchasesToUtxo(
        allocations: List<PurchaseAllocation>,
        amountReceivedSats: Long,
        feesSats: Long,
        address: String?,
        label: String?,
        receivedAt: String?,
        walletId: String,
        fundId: String?,
    ): Result<AssignPurchasesToUtxoResult> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            val events = withRelayReadRetries { fetchAllAppDataEvents() }
                .getOrElse { return@withContext Result.failure(it) }

            val purchasesBefore = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val allPurchases = purchasesBefore.all
            val currentGroups = decodePayloadListFromLatestEvent(events, D_TAG_PURCHASE_GROUPS) { plain ->
                json.decodeFromString<PurchaseGroupListPayload>(plain).groups
            }.getOrElse { return@withContext Result.failure(it) }

            val ts = Instant.now().toString()
            val built = runCatching {
                buildAssignPurchasesToUtxo(
                    allPurchases = allPurchases,
                    existingGroups = currentGroups,
                    input = AssignPurchasesBuildInput(
                        allocations = allocations,
                        amountReceivedSats = amountReceivedSats,
                        feesSats = feesSats,
                        address = address,
                        label = label,
                        receivedAt = receivedAt,
                        walletId = walletId,
                        fundId = fundId,
                    ),
                    timestamp = ts,
                )
            }.getOrElse { return@withContext Result.failure(it) }

            val utxosBefore = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val utxosAfter = applyUtxoAdd(utxosBefore, built.newUtxo)
            publishUtxosDiff(utxosBefore, utxosAfter, flushOutboxAfterEach = false)
                .getOrElse { return@withContext Result.failure(it) }

            val groupPayload = PurchaseGroupListPayload(v = 2, updatedAt = ts, groups = currentGroups + built.newGroup)
            val groupPlain = json.encodeToString(groupPayload)
            val groupCipher = Nip44.encrypt(groupPlain, keys.secretKeyHex, keys.publicKeyHex)
                .getOrElse { return@withContext Result.failure(it) }
            publishReplaceable(D_TAG_PURCHASE_GROUPS, groupCipher, flushOutbox = false)
                .getOrElse { return@withContext Result.failure(it) }

            val purchasesAfter = redistributePurchases(built.purchases)
            publishPurchasesDiff(purchasesBefore, purchasesAfter, flushOutboxAfterEach = false)
                .getOrElse { return@withContext Result.failure(it) }

            val ob = publishOutbox
            if (ob != null) {
                for (url in publishRelayUrls) {
                    ob.flushPendingForNsec(nsec, url).getOrElse { return@withContext Result.failure(it) }
                }
            }

            Result.success(built)
        }
    }

    // ---- Sharded state: write (publish diff) ----

    /**
     * Publish order is **shards first, legacy last**. The legacy tombstone is the migration
     * commit point — if any shard publish fails partway through, the legacy d-tag still has
     * the pre-migration data and reads merge legacy + the shards-that-landed correctly. The
     * next successful mutation re-runs the migration and self-heals. Reversing the order would
     * leave readers with `legacy=[]` and only partially-populated shards, permanently losing
     * data the optimistic-UI revert has already discarded from local state.
     */
    private suspend fun publishPurchasesDiff(
        before: PurchasesShardedState,
        after: PurchasesShardedState,
        flushOutboxAfterEach: Boolean = true,
    ): Result<Unit> {
        val ts = Instant.now().toString()
        for (i in 0 until SHARD_COUNT) {
            if (before.shards[i] != after.shards[i]) {
                publishEncryptedListPayload(
                    purchasesShardDTag(i),
                    PurchaseListPayload(v = 2, updatedAt = ts, purchases = after.shards[i]),
                    flushOutboxAfterEach,
                ).getOrElse { return Result.failure(it) }
            }
        }
        if (before.legacy != after.legacy) {
            publishEncryptedListPayload(
                D_TAG_PURCHASES_LEGACY,
                PurchaseListPayload(v = 2, updatedAt = ts, purchases = after.legacy),
                flushOutboxAfterEach,
            ).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    private suspend fun publishUtxosDiff(
        before: UtxosShardedState,
        after: UtxosShardedState,
        flushOutboxAfterEach: Boolean = true,
    ): Result<Unit> {
        val ts = Instant.now().toString()
        for (i in 0 until SHARD_COUNT) {
            if (before.shards[i] != after.shards[i]) {
                publishEncryptedListPayload(
                    utxosShardDTag(i),
                    UtxoListPayload(v = 2, updatedAt = ts, utxos = after.shards[i]),
                    flushOutboxAfterEach,
                ).getOrElse { return Result.failure(it) }
            }
        }
        if (before.legacy != after.legacy) {
            publishEncryptedListPayload(
                D_TAG_UTXOS_LEGACY,
                UtxoListPayload(v = 2, updatedAt = ts, utxos = after.legacy),
                flushOutboxAfterEach,
            ).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    private suspend fun publishSpendsDiff(
        before: SpendsShardedState,
        after: SpendsShardedState,
        flushOutboxAfterEach: Boolean = true,
    ): Result<Unit> {
        val ts = Instant.now().toString()
        for (i in 0 until SHARD_COUNT) {
            if (before.shards[i] != after.shards[i]) {
                publishEncryptedListPayload(
                    spendsShardDTag(i),
                    SpendListPayload(v = 2, updatedAt = ts, spends = after.shards[i]),
                    flushOutboxAfterEach,
                ).getOrElse { return Result.failure(it) }
            }
        }
        if (before.legacy != after.legacy) {
            publishEncryptedListPayload(
                D_TAG_SPENDS_LEGACY,
                SpendListPayload(v = 2, updatedAt = ts, spends = after.legacy),
                flushOutboxAfterEach,
            ).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    private suspend inline fun <reified T> publishEncryptedListPayload(
        dTag: String,
        payload: T,
        flushOutboxAfterEach: Boolean,
    ): Result<Unit> {
        val plain = json.encodeToString(payload)
        val ciphertext = Nip44.encrypt(plain, keys.secretKeyHex, keys.publicKeyHex)
            .getOrElse { return Result.failure(it) }
        return publishReplaceable(dTag, ciphertext, flushOutbox = flushOutboxAfterEach)
    }

    private suspend fun fetchAllAppDataEvents(): Result<List<TaggedEvent>> = suspendCancellableCoroutine { cont ->
        val events = ConcurrentLinkedQueue<TaggedEvent>()
        val subId = "nomoxcel-all-${System.currentTimeMillis()}"
        val done = AtomicReference(false)
        val eoseSeen = AtomicReference(false)
        val wsRef = AtomicReference<WebSocket>(null)
        val reqSent = AtomicReference(false)
        val drainTaskRef = AtomicReference<TimerTask?>(null)
        val stallTaskRef = AtomicReference<TimerTask?>(null)
        val timer = Timer()
        val lastRelayNotice = AtomicReference<String?>(null)
        /**
         * EOSE is the only signal that says "you have everything you asked for". If a path
         * completes without ever seeing EOSE, the events list is by definition partial and the
         * per-list decoders silently treat absent d-tags as empty — returning `success(partial)`
         * would silently drop data. Fail and let [withRelayReadRetries] try again.
         */
        fun finishNoEose(reason: String) {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            if (!done.compareAndSet(false, true)) return
            timer.cancel()
            wsRef.getAndSet(null)?.close(1000, null)
            if (eoseSeen.get()) {
                Log.d(TAG, "fetchAllAppDataEvents: complete with ${events.size} events (post-EOSE finish: $reason)")
                cont.resume(Result.success(events.toList()))
                return
            }
            val notice = lastRelayNotice.getAndSet(null)
            val msg = if (!notice.isNullOrBlank()) "$reason\nRelay NOTICE: $notice" else reason
            Log.w(TAG, "fetchAllAppDataEvents: $msg (events=${events.size})")
            cont.resume(Result.failure(Exception(msg)))
        }
        fun scheduleStallCheck() {
            stallTaskRef.getAndSet(null)?.cancel()
            if (eoseSeen.get() || done.get()) return
            val task = object : TimerTask() {
                override fun run() {
                    finishNoEose(
                        "Relay sent ${events.size} event(s) then went silent for " +
                            "${STALL_TIMEOUT_MS}ms without EOSE",
                    )
                }
            }
            stallTaskRef.set(task)
            timer.schedule(task, STALL_TIMEOUT_MS)
        }
        fun failSubscriptionClosed(reason: String) {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            if (!done.compareAndSet(false, true)) return
            timer.cancel()
            wsRef.getAndSet(null)?.close(1000, null)
            val notice = lastRelayNotice.get()
            val msg = if (!notice.isNullOrBlank()) "$reason\nRelay NOTICE: $notice" else reason
            cont.resume(Result.failure(Exception(msg)))
        }
        fun tryComplete() {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            if (!done.compareAndSet(false, true)) return
            timer.cancel()
            lastRelayNotice.getAndSet(null)?.let { n ->
                if (n.isNotBlank()) Log.w(TAG, "fetchAllAppDataEvents: relay NOTICE before completion: $n")
            }
            wsRef.getAndSet(null)?.close(1000, null)
            cont.resume(Result.success(events.toList()))
        }
        fun schedulePostEoseDrain() {
            drainTaskRef.getAndSet(null)?.cancel()
            if (done.get()) return
            val task = object : TimerTask() {
                override fun run() {
                    tryComplete()
                }
            }
            drainTaskRef.set(task)
            timer.schedule(task, EOSE_DRAIN_DEBOUNCE_MS)
        }
        val request = Request.Builder()
            .url(readRelayUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://"))
            .build()
        val dTagsJson = APP_DATA_D_TAGS.joinToString(",") { "\"$it\"" }
        val filter =
            """{"kinds":[${KIND_APP_DATA}],"authors":["${keys.publicKeyHex}"],"#d":[$dTagsJson],"limit":$RELAY_APP_DATA_EVENT_LIMIT}"""
        val reqMsg = """["REQ","$subId",$filter]"""
        fun sendReqIfNeeded(webSocket: WebSocket) {
            if (reqSent.compareAndSet(false, true)) {
                webSocket.send(reqMsg)
                scheduleStallCheck()
            }
        }
        val wsUrl = readRelayUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://")
        val listener = object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val arr = json.parseToJsonElement(text).jsonArray
                    if (arr.size < 2) return
                    when (arr[0].jsonPrimitive.content) {
                        "AUTH" -> {
                            val challenge = arr[1].jsonPrimitive.content
                            val authEvent = buildSignedAuthEventJson(secretKeyBytes, keys.publicKeyHex, wsUrl, challenge)
                            webSocket.send("""["AUTH",$authEvent]""")
                            sendReqIfNeeded(webSocket)
                        }
                        "EVENT" -> {
                            if (arr.size < 3) return
                            val ev = arr[2].jsonObject
                            val kind = ev["kind"]?.jsonPrimitive?.content?.toIntOrNull() ?: return
                            if (kind != KIND_APP_DATA) return
                            val d = ev["tags"]?.jsonArray?.firstOrNull { it.jsonArray.getOrNull(0)?.jsonPrimitive?.content == "d" }
                                ?.jsonArray?.getOrNull(1)?.jsonPrimitive?.content ?: return
                            val content = ev["content"]?.jsonPrimitive?.content ?: return
                            val created = ev["created_at"]?.jsonPrimitive?.content?.toLongOrNull() ?: 0L
                            events.add(TaggedEvent(d, content, created))
                            if (eoseSeen.get()) {
                                schedulePostEoseDrain()
                            } else {
                                scheduleStallCheck()
                            }
                        }
                        "EOSE" -> {
                            if (arr[1].jsonPrimitive.content == subId) {
                                eoseSeen.set(true)
                                stallTaskRef.getAndSet(null)?.cancel()
                                schedulePostEoseDrain()
                            }
                        }
                        "CLOSED" -> {
                            if (arr.size >= 2 && arr[1].jsonPrimitive.content == subId) {
                                val reason = arr.getOrNull(2)?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
                                    ?: "subscription closed"
                                Log.w(TAG, "fetchAllAppDataEvents: CLOSED for $subId: $reason")
                                if (events.isEmpty()) {
                                    failSubscriptionClosed("Relay CLOSED: $reason")
                                } else {
                                    tryComplete()
                                }
                            }
                        }
                        "NOTICE" -> {
                            val note = arr.getOrNull(1)?.jsonPrimitive?.content?.take(500)
                            if (!note.isNullOrBlank()) {
                                lastRelayNotice.set(note)
                                Log.w(TAG, "fetchAllAppDataEvents: NOTICE: $note")
                            }
                        }
                    }
                } catch (_: Throwable) { }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                Log.w(TAG, "fetchAllAppDataEvents: relay-initiated close $code: $reason (events=${events.size}, eose=${eoseSeen.get()})")
                webSocket.close(1000, null)
                finishNoEose("Relay closed connection before EOSE: $code $reason")
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                finishNoEose("Relay closed connection before EOSE: $code $reason")
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) {
                drainTaskRef.getAndSet(null)?.cancel()
                stallTaskRef.getAndSet(null)?.cancel()
                timer.cancel()
                if (done.compareAndSet(false, true)) {
                    wsRef.getAndSet(null)
                    val notice = lastRelayNotice.getAndSet(null)
                    val err: Throwable = if (!notice.isNullOrBlank()) {
                        Exception("WebSocket failure: ${t.message ?: "unknown"}\nLast relay NOTICE: $notice", t)
                    } else {
                        t
                    }
                    cont.resume(Result.failure(err))
                }
            }
        }
        val ws = client.newWebSocket(request, listener)
        wsRef.set(ws)
        timer.schedule(object : TimerTask() {
            override fun run() { wsRef.get()?.let { sendReqIfNeeded(it) } }
        }, AUTH_WAIT_FALLBACK_MS)
        timer.schedule(object : TimerTask() {
            override fun run() {
                Log.d(TAG, "fetchAllAppDataEvents: hit ${FETCH_EVENTS_HARD_TIMEOUT_MS}ms hard timeout (events=${events.size}, eose=${eoseSeen.get()})")
                finishNoEose("Relay did not complete the subscription within ${FETCH_EVENTS_HARD_TIMEOUT_MS}ms")
            }
        }, FETCH_EVENTS_HARD_TIMEOUT_MS)
        cont.invokeOnCancellation {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            timer.cancel()
            wsRef.getAndSet(null)?.close(1000, null)
        }
    }

    /** Single-subscription read for one logical list; matches [fetchAllAppDataEvents] EOSE debounce and hard timeout. */
    private suspend fun <T> fetchByDTag(dTag: String, decrypt: (String) -> List<T>): Result<List<T>> = suspendCancellableCoroutine { cont ->
        val events = ConcurrentLinkedQueue<TaggedEvent>()
        val subId = "nomoxcel-${System.currentTimeMillis()}"
        val done = AtomicReference(false)
        val eoseSeen = AtomicReference(false)
        val wsRef = AtomicReference<WebSocket>(null)
        val reqSent = AtomicReference(false)
        val drainTaskRef = AtomicReference<TimerTask?>(null)
        val stallTaskRef = AtomicReference<TimerTask?>(null)
        val timer = Timer()
        val lastRelayNotice = AtomicReference<String?>(null)
        /** See [fetchAllAppDataEvents]/finishNoEose; identical contract. */
        fun finishNoEose(reason: String) {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            if (!done.compareAndSet(false, true)) return
            timer.cancel()
            wsRef.getAndSet(null)?.close(1000, null)
            if (eoseSeen.get()) {
                val matching = events.toList().filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
                if (matching.isEmpty()) {
                    cont.resume(Result.success(emptyList()))
                    return
                }
                var lastErr: Throwable? = null
                for (ev in matching) {
                    if (ev.content.isBlank()) continue
                    runCatching { decrypt(ev.content) }
                        .onSuccess { cont.resume(Result.success(it)); return }
                        .onFailure { lastErr = it }
                }
                if (lastErr != null) cont.resume(Result.failure(lastErr!!))
                else cont.resume(Result.success(emptyList()))
                return
            }
            val notice = lastRelayNotice.getAndSet(null)
            val msg = if (!notice.isNullOrBlank()) "$reason\nRelay NOTICE: $notice" else reason
            Log.w(TAG, "fetchByDTag($dTag): $msg (events=${events.size})")
            cont.resume(Result.failure(Exception(msg)))
        }
        fun scheduleStallCheck() {
            stallTaskRef.getAndSet(null)?.cancel()
            if (eoseSeen.get() || done.get()) return
            val task = object : TimerTask() {
                override fun run() {
                    finishNoEose(
                        "Relay sent ${events.size} event(s) then went silent for " +
                            "${STALL_TIMEOUT_MS}ms without EOSE",
                    )
                }
            }
            stallTaskRef.set(task)
            timer.schedule(task, STALL_TIMEOUT_MS)
        }
        fun failSubscriptionClosed(reason: String) {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            if (!done.compareAndSet(false, true)) return
            timer.cancel()
            wsRef.getAndSet(null)?.close(1000, null)
            val notice = lastRelayNotice.get()
            val msg = if (!notice.isNullOrBlank()) "$reason\nRelay NOTICE: $notice" else reason
            cont.resume(Result.failure(Exception(msg)))
        }
        fun tryComplete() {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            if (!done.compareAndSet(false, true)) return
            timer.cancel()
            lastRelayNotice.getAndSet(null)?.let { n ->
                if (n.isNotBlank()) Log.w(TAG, "fetchByDTag($dTag): relay NOTICE before completion: $n")
            }
            wsRef.getAndSet(null)?.close(1000, null)
            val matching = events.toList().filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
            if (matching.isEmpty()) {
                cont.resume(Result.success(emptyList()))
                return
            }
            var lastErr: Throwable? = null
            for (ev in matching) {
                if (ev.content.isBlank()) continue
                runCatching { decrypt(ev.content) }
                    .onSuccess { cont.resume(Result.success(it)); return }
                    .onFailure { lastErr = it }
            }
            if (lastErr != null) {
                cont.resume(Result.failure(lastErr!!))
            } else {
                cont.resume(Result.success(emptyList()))
            }
        }
        fun schedulePostEoseDrain() {
            drainTaskRef.getAndSet(null)?.cancel()
            if (done.get()) return
            val task = object : TimerTask() {
                override fun run() {
                    tryComplete()
                }
            }
            drainTaskRef.set(task)
            timer.schedule(task, EOSE_DRAIN_DEBOUNCE_MS)
        }
        val request = Request.Builder()
            .url(readRelayUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://"))
            .build()
        val filter =
            """{"kinds":[${KIND_APP_DATA}],"authors":["${keys.publicKeyHex}"],"#d":["$dTag"],"limit":$RELAY_APP_DATA_EVENT_LIMIT}"""
        val reqMsg = """["REQ","$subId",$filter]"""
        fun sendReqIfNeeded(webSocket: WebSocket) {
            if (reqSent.compareAndSet(false, true)) {
                webSocket.send(reqMsg)
                scheduleStallCheck()
            }
        }

        val wsUrl = readRelayUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://")
        val listener = object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val arr = json.parseToJsonElement(text).jsonArray
                    if (arr.size < 2) return
                    when (arr[0].jsonPrimitive.content) {
                        "AUTH" -> {
                            val challenge = arr[1].jsonPrimitive.content
                            val authEvent = buildSignedAuthEventJson(secretKeyBytes, keys.publicKeyHex, wsUrl, challenge)
                            webSocket.send("""["AUTH",$authEvent]""")
                            sendReqIfNeeded(webSocket)
                        }
                        "EVENT" -> {
                            if (arr.size < 3) return
                            val ev = arr[2].jsonObject
                            val kind = ev["kind"]?.jsonPrimitive?.content?.toIntOrNull() ?: return
                            if (kind != KIND_APP_DATA) return
                            val d = ev["tags"]?.jsonArray?.firstOrNull { it.jsonArray.getOrNull(0)?.jsonPrimitive?.content == "d" }
                                ?.jsonArray?.getOrNull(1)?.jsonPrimitive?.content ?: return
                            val content = ev["content"]?.jsonPrimitive?.content ?: return
                            val created = ev["created_at"]?.jsonPrimitive?.content?.toLongOrNull() ?: 0L
                            events.add(TaggedEvent(d, content, created))
                            if (eoseSeen.get()) {
                                schedulePostEoseDrain()
                            } else {
                                scheduleStallCheck()
                            }
                        }
                        "EOSE" -> {
                            if (arr[1].jsonPrimitive.content == subId) {
                                eoseSeen.set(true)
                                stallTaskRef.getAndSet(null)?.cancel()
                                schedulePostEoseDrain()
                            }
                        }
                        "CLOSED" -> {
                            if (arr.size >= 2 && arr[1].jsonPrimitive.content == subId) {
                                val reason = arr.getOrNull(2)?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
                                    ?: "subscription closed"
                                Log.w(TAG, "fetchByDTag($dTag): CLOSED for $subId: $reason")
                                if (events.isEmpty()) {
                                    failSubscriptionClosed("Relay CLOSED: $reason")
                                } else {
                                    tryComplete()
                                }
                            }
                        }
                        "NOTICE" -> {
                            val note = arr.getOrNull(1)?.jsonPrimitive?.content?.take(500)
                            if (!note.isNullOrBlank()) {
                                lastRelayNotice.set(note)
                                Log.w(TAG, "fetchByDTag($dTag): NOTICE: $note")
                            }
                        }
                    }
                } catch (_: Throwable) { }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) {
                drainTaskRef.getAndSet(null)?.cancel()
                stallTaskRef.getAndSet(null)?.cancel()
                timer.cancel()
                if (done.compareAndSet(false, true)) {
                    wsRef.getAndSet(null)
                    val notice = lastRelayNotice.getAndSet(null)
                    val err: Throwable = if (!notice.isNullOrBlank()) {
                        Exception("WebSocket failure: ${t.message ?: "unknown"}\nLast relay NOTICE: $notice", t)
                    } else {
                        t
                    }
                    cont.resume(Result.failure(err))
                }
            }
        }

        val ws = client.newWebSocket(request, listener)
        wsRef.set(ws)
        timer.schedule(object : TimerTask() {
            override fun run() { wsRef.get()?.let { sendReqIfNeeded(it) } }
        }, AUTH_WAIT_FALLBACK_MS)
        timer.schedule(object : TimerTask() {
            override fun run() {
                Log.d(TAG, "fetchByDTag($dTag): hit ${FETCH_EVENTS_HARD_TIMEOUT_MS}ms hard timeout (events=${events.size}, eose=${eoseSeen.get()})")
                finishNoEose("Relay did not complete the subscription within ${FETCH_EVENTS_HARD_TIMEOUT_MS}ms")
            }
        }, FETCH_EVENTS_HARD_TIMEOUT_MS)
        cont.invokeOnCancellation {
            drainTaskRef.getAndSet(null)?.cancel()
            stallTaskRef.getAndSet(null)?.cancel()
            timer.cancel()
            wsRef.getAndSet(null)?.close(1000, null)
        }
    }

    private suspend fun publishReplaceable(
        dTag: String,
        content: String,
        flushOutbox: Boolean = true,
    ): Result<Unit> {
        val eventJson = buildSignedReplaceableAppDataJson(dTag, content)
        val ob = publishOutbox
        if (ob != null) {
            for (url in publishRelayUrls) {
                ob.enqueue(url, eventJson, RelayOutboxAuthModes.NSec)
            }
            if (!flushOutbox) return Result.success(Unit)
            for (url in publishRelayUrls) {
                ob.flushPendingForNsec(nsec, url).getOrElse { return Result.failure(it) }
            }
            return Result.success(Unit)
        }
        val auth = nsecAuthResponder(secretKeyBytes, keys.publicKeyHex)
        for (url in publishRelayUrls) {
            sendSignedKind30078Event(client, url, eventJson, auth).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }
}
