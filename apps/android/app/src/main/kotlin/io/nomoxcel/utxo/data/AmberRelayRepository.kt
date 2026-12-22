package io.nomoxcel.utxo.data

import android.util.Log
import io.nomoxcel.utxo.data.sync.RelayOutboxAuthModes
import io.nomoxcel.utxo.data.sync.RelayPublishOutbox
import io.nomoxcel.utxo.data.sync.amberAuthResponder
import io.nomoxcel.utxo.data.sync.sendSignedKind30078Event
import io.nomoxcel.utxo.data.sync.withRelayReadRetries
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.Timer
import java.util.TimerTask
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume

private const val TAG = "AmberRelay"
private val json = Json { ignoreUnknownKeys = true }

/**
 * Fetches app data from a Nostr relay using a NIP-55 signer (e.g. Amber) for decrypt and sign.
 * Private key stays in the signer app; this repository only requests decrypt/sign via intents.
 *
 * All fetch methods share a single cached WebSocket call so there is only one relay connection
 * and one AUTH challenge per refresh cycle, minimising the number of Amber intent prompts.
 *
 * **Sharding** (purchases, utxos, spends): each of these list-shaped d-tags is split across
 * [SHARD_COUNT] replaceable events keyed by `shardOf(item.id)`. See [Sharding.kt] for the
 * rationale; in short, this drops per-write encrypted payload size to ~1/K and the
 * cross-device write-write race rate to ~1/K, at the cost of K extra cold-load decrypts.
 * The legacy single-event d-tag is read on every cold load and emptied on the first write
 * after deploy ("eager-silent" per-list migration). [SHARD_COUNT] events + 1 legacy tombstone
 * is the burst on that first write; subsequent writes touch only the relevant shard.
 */
class AmberRelayRepository(
    relayUrls: List<String>,
    private val signer: NostrSigner,
    private val scope: CoroutineScope,
    private val publishOutbox: RelayPublishOutbox?,
    appContext: android.content.Context,
) : RelayRepository {

    private val appContext = appContext.applicationContext

    private val readRelayUrl: String = relayUrls.first()
    private val publishRelayUrls: List<String> = relayUrls.distinct()

    /**
     * OkHttp's defaults (10s connect, 10s read, no ping interval) are aggressive for slow
     * cellular: TLS handshake on weak 4G or 1-bar 5G can exceed 10s, and a silent server
     * stall longer than 10s kills the WebSocket. Bumping the timeouts and enabling ping
     * frames keeps long-lived relay reads alive while still detecting truly dead links.
     */
    private val client get() = RelayOkHttpClient.create(appContext)

    private val cacheMutex = Mutex()
    private var cachedEvents: List<TaggedEvent>? = null
    private var cacheTimestamp: Long = 0L
    private val CACHE_TTL_MS = 30_000L

    /**
     * Serializes every read-modify-write mutation (add/update/delete + assignPurchasesToUtxo).
     *
     * Each mutation is "fetch latest list, merge, publish replaceable" — without this lock,
     * two concurrent calls would each fetch the same stale list, both publish their respective
     * "old + my edit", and the second's replaceable would silently overwrite the first's. With
     * sharding, only ops touching the same shard would clobber, but the lock is still needed to
     * keep that case correct on a single device.
     */
    private val writeMutex = Mutex()

    override suspend fun flushPublishOutbox(): Result<Unit> = withContext(Dispatchers.IO) {
        val ob = publishOutbox ?: return@withContext Result.success(Unit)
        for (url in publishRelayUrls) {
            ob.flushPendingForAmber(url, signer, scope).getOrElse { return@withContext Result.failure(it) }
        }
        Result.success(Unit)
    }

    private suspend fun getCachedEvents(): List<TaggedEvent> = cacheMutex.withLock {
        val now = System.currentTimeMillis()
        val cached = cachedEvents
        if (cached != null && (now - cacheTimestamp) < CACHE_TTL_MS) {
            return@withLock cached
        }
        val events = withRelayReadRetries { fetchAllAppDataEvents() }.getOrElse { throw it }
        cachedEvents = events
        cacheTimestamp = System.currentTimeMillis()
        events
    }

    /** Invalidate the cache so the next fetch triggers a fresh relay connection. */
    fun invalidateCache() {
        cachedEvents = null
        cacheTimestamp = 0L
    }

    override suspend fun fetchAllAppData(): Result<AppDataSnapshot> = withContext(Dispatchers.IO) {
        val events = try {
            getCachedEvents()
        } catch (e: Throwable) {
            return@withContext Result.failure(e)
        }
        val purchases = readPurchasesShardedState(events).map { it.all }
        val utxos = readUtxosShardedState(events).map { it.all }
        val spends = readSpendsShardedState(events).map { it.all }
        val wallets = decryptLatestListFromRelayEvents(events, D_TAG_WALLETS) { plain ->
            json.decodeFromString<WalletListPayload>(plain).wallets
        }
        val funds = decryptLatestListFromRelayEvents(events, D_TAG_FUNDS) { plain ->
            json.decodeFromString<FundListPayload>(plain).funds
        }
        val groups = decryptLatestListFromRelayEvents(events, D_TAG_PURCHASE_GROUPS) { plain ->
            json.decodeFromString<PurchaseGroupListPayload>(plain).groups
        }
        val taxProfile = decryptLatestPayloadFromRelayEvents(events, D_TAG_TAX_PROFILE) { plain ->
            taxProfileFromPayload(json.decodeFromString<TaxProfilePayload>(plain))
        }
        val savingsGoals = decryptLatestListFromRelayEvents(events, D_TAG_SAVINGS_GOALS) { plain ->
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

    // ---- Purchases ----

    override suspend fun fetchPurchases(): Result<List<Purchase>> = withContext(Dispatchers.IO) {
        runCatching {
            val events = getCachedEvents()
            readPurchasesShardedState(events).getOrThrow().all
        }
    }

    override suspend fun addPurchase(purchase: Purchase): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            Log.d(TAG, "addPurchase: id=${purchase.id} → shard ${shardOf(purchase.id)}")
            invalidateCache()
            val before = readPurchasesShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            val after = applyPurchaseAdd(before, purchase)
            publishPurchasesDiff(before, after)
        }
    }

    override suspend fun updatePurchase(purchase: Purchase): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val before = readPurchasesShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            val after = applyPurchaseUpdate(before, purchase)
            publishPurchasesDiff(before, after)
        }
    }

    override suspend fun deletePurchase(purchaseId: String): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val before = readPurchasesShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            val after = applyPurchaseDelete(before, purchaseId)
            publishPurchasesDiff(before, after)
        }
    }

    // ---- UTXOs ----

    override suspend fun fetchUtxos(): Result<List<Utxo>> = withContext(Dispatchers.IO) {
        runCatching {
            val events = getCachedEvents()
            readUtxosShardedState(events).getOrThrow().all
        }
    }

    override suspend fun addUtxo(utxo: Utxo): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val before = readUtxosShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            val after = applyUtxoAdd(before, utxo)
            publishUtxosDiff(before, after)
        }
    }

    override suspend fun updateUtxo(utxo: Utxo): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val before = readUtxosShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            val after = applyUtxoUpdate(before, utxo)
            publishUtxosDiff(before, after)
        }
    }

    override suspend fun deleteUtxo(utxoId: String): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val before = readUtxosShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            val after = applyUtxoDelete(before, utxoId)
            publishUtxosDiff(before, after)
        }
    }

    // ---- Spends ----

    override suspend fun fetchSpends(): Result<List<Spend>> = withContext(Dispatchers.IO) {
        runCatching {
            val events = getCachedEvents()
            readSpendsShardedState(events).getOrThrow().all
        }
    }

    override suspend fun addSpend(spend: Spend): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val events = getCachedEvents()
            val utxoState = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val purchases = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }.all
            val (newUtxoList, finalSpend) = applySpendToUtxos(spend, utxoState.all, purchases).getOrElse { e ->
                return@withContext Result.failure(e)
            }
            val utxoAfter = redistributeUtxos(newUtxoList)
            publishUtxosDiff(utxoState, utxoAfter).getOrElse { return@withContext Result.failure(it) }

            val spendBefore = readSpendsShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val spendAfter = applySpendAdd(spendBefore, finalSpend)
            publishSpendsDiff(spendBefore, spendAfter)
        }
    }

    override suspend fun updateSpend(spend: Spend): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val before = readSpendsShardedState(getCachedEvents()).getOrElse { return@withContext Result.failure(it) }
            if (before.all.none { it.id == spend.id }) {
                return@withContext Result.failure(IllegalArgumentException("Spend not found"))
            }
            val after = applySpendUpdate(before, spend)
            publishSpendsDiff(before, after)
        }
    }

    override suspend fun deleteSpend(spendId: String): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val events = getCachedEvents()
            val spendState = readSpendsShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val spend = spendState.all.find { it.id == spendId }
                ?: return@withContext Result.failure(IllegalArgumentException("Spend not found"))
            val utxoState = readUtxosShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val restored = reverseSpendOnUtxos(spend, utxoState.all).getOrElse { e ->
                return@withContext Result.failure(e)
            }
            val utxoAfter = redistributeUtxos(restored)
            publishUtxosDiff(utxoState, utxoAfter).getOrElse { return@withContext Result.failure(it) }

            val spendAfter = applySpendDelete(spendState, spendId)
            publishSpendsDiff(spendState, spendAfter)
        }
    }

    // ---- Wallets, funds, groups (un-sharded, single replaceable each) ----

    override suspend fun fetchWallets(): Result<List<Wallet>> = withContext(Dispatchers.IO) {
        decryptLatestByDTag(D_TAG_WALLETS) { plain ->
            json.decodeFromString<WalletListPayload>(plain).wallets
        }
    }

    override suspend fun addWallet(wallet: Wallet): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val current = fetchWallets().getOrElse { return@withContext Result.failure(it) }
            publishList(D_TAG_WALLETS, WalletListPayload(v = 2, updatedAt = now(), wallets = current + wallet))
        }
    }

    override suspend fun fetchFunds(): Result<List<Fund>> = withContext(Dispatchers.IO) {
        decryptLatestByDTag(D_TAG_FUNDS) { plain ->
            json.decodeFromString<FundListPayload>(plain).funds
        }
    }

    override suspend fun addFund(fund: Fund): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            val current = fetchFunds().getOrElse { return@withContext Result.failure(it) }
            publishList(D_TAG_FUNDS, FundListPayload(v = 2, updatedAt = now(), funds = current + fund))
        }
    }

    override suspend fun fetchPurchaseGroups(): Result<List<PurchaseGroup>> = withContext(Dispatchers.IO) {
        decryptLatestByDTag(D_TAG_PURCHASE_GROUPS) { plain ->
            json.decodeFromString<PurchaseGroupListPayload>(plain).groups
        }
    }

    override suspend fun saveTaxProfile(profile: TaxProfile): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            publishList(
                D_TAG_TAX_PROFILE,
                TaxProfilePayload(
                    v = 3,
                    updatedAt = now(),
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
                ),
            )
        }
    }

    override suspend fun saveSavingsGoals(goals: List<SavingsGoal>): Result<Unit> = withContext(Dispatchers.IO) {
        writeMutex.withLock {
            invalidateCache()
            publishList(
                D_TAG_SAVINGS_GOALS,
                SavingsGoalsPayload(v = 1, updatedAt = now(), goals = goals),
            )
        }
    }

    /** One relay pull and in-memory cache refresh (used so assign does not re-fetch per list). */
    private suspend fun refreshRelayCacheLocked(): Result<List<TaggedEvent>> = cacheMutex.withLock {
        cachedEvents = null
        val ev = withRelayReadRetries { fetchAllAppDataEvents() }.getOrElse { return@withLock Result.failure(it) }
        cachedEvents = ev
        cacheTimestamp = System.currentTimeMillis()
        Result.success(ev)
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
            val events = refreshRelayCacheLocked().getOrElse { return@withContext Result.failure(it) }

            val purchasesBefore = readPurchasesShardedState(events).getOrElse { return@withContext Result.failure(it) }
            val allPurchases = purchasesBefore.all
            val currentGroups = decryptLatestListFromRelayEvents(events, D_TAG_PURCHASE_GROUPS) { plain ->
                json.decodeFromString<PurchaseGroupListPayload>(plain).groups
            }.getOrElse { return@withContext Result.failure(it) }

            val ts = now()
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
            publishUtxosDiff(utxosBefore, utxosAfter).getOrElse { return@withContext Result.failure(it) }

            publishList(D_TAG_PURCHASE_GROUPS, PurchaseGroupListPayload(v = 2, updatedAt = ts, groups = currentGroups + built.newGroup))
                .getOrElse { return@withContext Result.failure(it) }

            val purchasesAfter = redistributePurchases(built.purchases)
            publishPurchasesDiff(purchasesBefore, purchasesAfter).getOrElse { return@withContext Result.failure(it) }

            Result.success(built)
        }
    }

    private fun now() = java.time.Instant.now().toString()

    // ---- Sharded state: read ----

    /**
     * Decode purchases from the relay event snapshot: legacy d-tag (with manifest+chunks
     * support) plus all [SHARD_COUNT] shard d-tags. Items present in any shard win over the
     * same-id item in legacy (only relevant during the brief mid-migration window).
     *
     * Per-shard failures (Amber decline, parse error on a corrupt event) are downgraded to an
     * empty shard with a warning log instead of failing the whole read. This means a single
     * flaky shard cannot hide every other UTXO/purchase/spend the user has — and because
     * mutations always re-publish the affected shard, the next successful write fixes it.
     * Legacy decrypt failures still abort the read because pre-migration users have ALL data
     * in legacy and a silent fallback to empty would look like total data loss.
     */
    private suspend fun readPurchasesShardedState(events: List<TaggedEvent>): Result<PurchasesShardedState> = runCatching {
        val legacy = decodeLegacyPurchases(events).getOrThrow()
        val shards = (0 until SHARD_COUNT).map { i ->
            decodePayloadListFromShardEvent(events, purchasesShardDTag(i)) { plain ->
                json.decodeFromString<PurchaseListPayload>(plain).purchases
            }.getOrElse { e ->
                Log.w(TAG, "readPurchasesShardedState: shard $i decrypt failed; treating as empty", e)
                emptyList()
            }
        }
        val shardIds = shards.flatten().mapTo(HashSet()) { it.id }
        val cleanLegacy = legacy.filter { it.id !in shardIds }
        PurchasesShardedState(legacy = cleanLegacy, shards = shards)
    }

    private suspend fun readUtxosShardedState(events: List<TaggedEvent>): Result<UtxosShardedState> = runCatching {
        val legacy = decryptLatestListFromRelayEvents(events, D_TAG_UTXOS_LEGACY) { plain ->
            json.decodeFromString<UtxoListPayload>(plain).utxos
        }.getOrThrow()
        val shards = (0 until SHARD_COUNT).map { i ->
            decodePayloadListFromShardEvent(events, utxosShardDTag(i)) { plain ->
                json.decodeFromString<UtxoListPayload>(plain).utxos
            }.getOrElse { e ->
                Log.w(TAG, "readUtxosShardedState: shard $i decrypt failed; treating as empty", e)
                emptyList()
            }
        }
        val shardIds = shards.flatten().mapTo(HashSet()) { it.id }
        val cleanLegacy = legacy.filter { it.id !in shardIds }
        UtxosShardedState(legacy = cleanLegacy, shards = shards)
    }

    private suspend fun readSpendsShardedState(events: List<TaggedEvent>): Result<SpendsShardedState> = runCatching {
        val legacy = decryptLatestListFromRelayEvents(events, D_TAG_SPENDS_LEGACY) { plain ->
            json.decodeFromString<SpendListPayload>(plain).spends
        }.getOrThrow()
        val shards = (0 until SHARD_COUNT).map { i ->
            decodePayloadListFromShardEvent(events, spendsShardDTag(i)) { plain ->
                json.decodeFromString<SpendListPayload>(plain).spends
            }.getOrElse { e ->
                Log.w(TAG, "readSpendsShardedState: shard $i decrypt failed; treating as empty", e)
                emptyList()
            }
        }
        val shardIds = shards.flatten().mapTo(HashSet()) { it.id }
        val cleanLegacy = legacy.filter { it.id !in shardIds }
        SpendsShardedState(legacy = cleanLegacy, shards = shards)
    }

    /** Decode the legacy purchases d-tag, falling through to the manifest+chunks scheme if present. */
    private suspend fun decodeLegacyPurchases(events: List<TaggedEvent>): Result<List<Purchase>> = runCatching {
        val main = events.find { it.dTag == D_TAG_PURCHASES_LEGACY } ?: return@runCatching emptyList()
        if (main.content.isBlank()) return@runCatching emptyList()
        val plain = signer.nip44Decrypt(main.content, signer.pubkeyHex)
            ?: error(
                "Amber could not decrypt purchases (timeout, declined, or enable remembered decrypt in Amber).",
            )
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
                            "was not loaded yet — try Refresh, or your relay may have dropped events.",
                    )
                val chunkPlain = signer.nip44Decrypt(ev.content, signer.pubkeyHex)
                    ?: error("Amber could not decrypt purchase chunk $i (timeout or declined).")
                val chunk = json.decodeFromString<PurchaseListChunk>(chunkPlain)
                all.addAll(chunk.purchases)
            }
            all.sortedBy { it.purchaseDate }
        } else {
            runCatching { json.decodeFromString<PurchaseListPayload>(plain) }.getOrNull()?.purchases ?: emptyList()
        }
    }

    /** Decode one shard d-tag (always a single [PurchaseListPayload]/[UtxoListPayload]/etc., no chunks). */
    private suspend fun <T> decodePayloadListFromShardEvent(
        events: List<TaggedEvent>,
        dTag: String,
        parse: (String) -> List<T>,
    ): Result<List<T>> = runCatching {
        val ev = events.find { it.dTag == dTag } ?: return@runCatching emptyList()
        if (ev.content.isBlank()) return@runCatching emptyList()
        val plain = signer.nip44Decrypt(ev.content, signer.pubkeyHex)
            ?: error("Amber could not decrypt $dTag (timeout, declined, or enable remembered decrypt in Amber).")
        if (plain.isBlank()) return@runCatching emptyList()
        runCatching { parse(plain) }.getOrNull() ?: emptyList()
    }

    private suspend fun <T> decryptLatestPayloadFromRelayEvents(
        events: List<TaggedEvent>,
        dTag: String,
        parse: (String) -> T?,
    ): Result<T?> = runCatching {
        val candidates = events.filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
        if (candidates.isEmpty()) return@runCatching null
        var lastParseError: Throwable? = null
        for (ev in candidates) {
            if (ev.content.isBlank()) continue
            val plain = signer.nip44Decrypt(ev.content, signer.pubkeyHex)
                ?: error(
                    "Amber could not decrypt $dTag (timeout, declined, or enable remembered decrypt in Amber).",
                )
            if (plain.isBlank()) continue
            runCatching { parse(plain) }
                .onSuccess { return@runCatching it }
                .onFailure { lastParseError = it }
        }
        if (lastParseError != null) throw lastParseError
        null
    }

    private suspend fun <T> decryptLatestListFromRelayEvents(
        events: List<TaggedEvent>,
        dTag: String,
        parse: (String) -> List<T>,
    ): Result<List<T>> = runCatching {
        val candidates = events.filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
        if (candidates.isEmpty()) return@runCatching emptyList()
        var lastParseError: Throwable? = null
        for (ev in candidates) {
            if (ev.content.isBlank()) continue
            val plain = signer.nip44Decrypt(ev.content, signer.pubkeyHex)
                ?: error(
                    "Amber could not decrypt $dTag (timeout, declined, or enable remembered decrypt in Amber).",
                )
            if (plain.isBlank()) continue
            runCatching { parse(plain) }
                .onSuccess { return@runCatching it }
                .onFailure { lastParseError = it }
        }
        if (lastParseError != null) throw lastParseError
        emptyList()
    }

    // ---- Sharded state: write (publish diff) ----

    /**
     * Publish order is **shards first, legacy last**. This makes the legacy tombstone the
     * commit point of the migration: if any shard publish fails partway through, the legacy
     * d-tag still holds the pre-migration data and [readPurchasesShardedState] merges legacy +
     * the shards-that-landed correctly (legacy items already in a shard are filtered out, the
     * rest stay visible). The next successful mutation re-runs the migration and self-heals.
     * Reversing the order would leave readers with `legacy=[]` and only partially-populated
     * shards, permanently losing data the optimistic-UI revert has thrown away.
     */
    private suspend fun publishPurchasesDiff(
        before: PurchasesShardedState,
        after: PurchasesShardedState,
    ): Result<Unit> {
        val ts = now()
        for (i in 0 until SHARD_COUNT) {
            if (before.shards[i] != after.shards[i]) {
                publishList(
                    purchasesShardDTag(i),
                    PurchaseListPayload(v = 2, updatedAt = ts, purchases = after.shards[i]),
                ).getOrElse { return Result.failure(it) }
            }
        }
        if (before.legacy != after.legacy) {
            publishList(
                D_TAG_PURCHASES_LEGACY,
                PurchaseListPayload(v = 2, updatedAt = ts, purchases = after.legacy),
            ).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    private suspend fun publishUtxosDiff(
        before: UtxosShardedState,
        after: UtxosShardedState,
    ): Result<Unit> {
        val ts = now()
        for (i in 0 until SHARD_COUNT) {
            if (before.shards[i] != after.shards[i]) {
                publishList(
                    utxosShardDTag(i),
                    UtxoListPayload(v = 2, updatedAt = ts, utxos = after.shards[i]),
                ).getOrElse { return Result.failure(it) }
            }
        }
        if (before.legacy != after.legacy) {
            publishList(
                D_TAG_UTXOS_LEGACY,
                UtxoListPayload(v = 2, updatedAt = ts, utxos = after.legacy),
            ).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    private suspend fun publishSpendsDiff(
        before: SpendsShardedState,
        after: SpendsShardedState,
    ): Result<Unit> {
        val ts = now()
        for (i in 0 until SHARD_COUNT) {
            if (before.shards[i] != after.shards[i]) {
                publishList(
                    spendsShardDTag(i),
                    SpendListPayload(v = 2, updatedAt = ts, spends = after.shards[i]),
                ).getOrElse { return Result.failure(it) }
            }
        }
        if (before.legacy != after.legacy) {
            publishList(
                D_TAG_SPENDS_LEGACY,
                SpendListPayload(v = 2, updatedAt = ts, spends = after.legacy),
            ).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    /** Serialize, encrypt, and publish a payload to a d-tag. */
    private suspend inline fun <reified T> publishList(dTag: String, payload: T): Result<Unit> {
        val plain = json.encodeToString(payload)
        val ciphertext = signer.nip44Encrypt(plain, signer.pubkeyHex)
            ?: return Result.failure(Exception("Amber encryption failed"))
        return publishReplaceable(dTag, ciphertext)
    }

    /**
     * Build an unsigned replaceable event, sign via Amber, and publish to relay.
     */
    private suspend fun publishReplaceable(dTag: String, content: String): Result<Unit> {
        Log.d(TAG, "publishReplaceable: d=$dTag, signing event via Amber")
        val createdAt = System.currentTimeMillis() / 1000
        val contentEsc = content.replace("\\", "\\\\").replace("\"", "\\\"")
        val unsignedJson = """{"pubkey":"${signer.pubkeyHex}","created_at":$createdAt,"kind":$KIND_APP_DATA,"tags":[["d","$dTag"]],"content":"$contentEsc","id":"","sig":""}"""

        val signedJson = signer.signEvent(unsignedJson)
        if (signedJson == null) {
            Log.e(TAG, "publishReplaceable: Amber signEvent returned null")
            return Result.failure(Exception("Amber signing failed — check Amber permissions for sign_event kind:30078"))
        }
        Log.d(TAG, "publishReplaceable: signed OK (${signedJson.length} chars), sending to relay")
        val ob = publishOutbox
        if (ob != null) {
            for (url in publishRelayUrls) {
                ob.enqueue(url, signedJson, RelayOutboxAuthModes.Amber)
            }
            for (url in publishRelayUrls) {
                ob.flushPendingForAmber(url, signer, scope).getOrElse { return Result.failure(it) }
            }
            return Result.success(Unit)
        }
        return sendSignedEvent(signedJson)
    }

    private suspend fun sendSignedEvent(signedEventJson: String): Result<Unit> {
        val auth = amberAuthResponder(signer, scope)
        for (url in publishRelayUrls) {
            sendSignedKind30078Event(client, url, signedEventJson, auth).getOrElse { return Result.failure(it) }
        }
        return Result.success(Unit)
    }

    /**
     * Decrypt replaceable app-data for [dTag] from the shared relay cache.
     * Tries events newest-first: skips blank tombstones, and if JSON parse fails (corrupt newer row)
     * falls back to older replacements so a bad publish does not wipe the tab.
     */
    private suspend fun <T> decryptLatestByDTag(dTag: String, parse: (String) -> List<T>): Result<List<T>> = runCatching {
        val events = getCachedEvents()
        val candidates = events.filter { it.dTag == dTag }.sortedByDescending { it.createdAt }
        if (candidates.isEmpty()) return@runCatching emptyList()

        var lastParseError: Throwable? = null
        for (ev in candidates) {
            if (ev.content.isBlank()) continue
            val plain = signer.nip44Decrypt(ev.content, signer.pubkeyHex)
                ?: error(
                    "Amber could not decrypt $dTag (timeout, declined, or enable remembered decrypt in Amber).",
                )
            if (plain.isBlank()) continue
            runCatching { parse(plain) }
                .onSuccess { return@runCatching it }
                .onFailure { lastParseError = it }
        }
        if (lastParseError != null) throw lastParseError
        emptyList()
    }

    private data class TaggedEvent(val dTag: String, val content: String, val createdAt: Long)

    /**
     * Single WebSocket connection that fetches ALL app-data events and handles AUTH.
     * Only called once per cache cycle.
     */
    private suspend fun fetchAllAppDataEvents(): Result<List<TaggedEvent>> = suspendCancellableCoroutine { cont ->
        val events = ConcurrentLinkedQueue<TaggedEvent>()
        val subId = "nomoxcel-all-${System.currentTimeMillis()}"
        val done = AtomicReference(false)
        val authReceived = AtomicReference(false)
        val eoseSeen = AtomicReference(false)
        val wsRef = AtomicReference<WebSocket>(null)
        val reqSent = AtomicReference(false)
        val drainTaskRef = AtomicReference<TimerTask?>(null)
        val stallTaskRef = AtomicReference<TimerTask?>(null)
        val timer = Timer()
        val lastRelayNotice = AtomicReference<String?>(null)
        val wsUrl = readRelayUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://")
        val request = Request.Builder().url(wsUrl).build()
        val dTagsJson = APP_DATA_D_TAGS.joinToString(",") { "\"$it\"" }
        val filter =
            """{"kinds":[${KIND_APP_DATA}],"authors":["${signer.pubkeyHex}"],"#d":[$dTagsJson],"limit":$RELAY_APP_DATA_EVENT_LIMIT}"""
        val reqMsg = """["REQ","$subId",$filter]"""
        Log.d(TAG, "fetchAllAppDataEvents: connecting to $wsUrl")
        /**
         * EOSE is the only signal that says "you have everything you asked for". If a path completes
         * the fetch without ever seeing EOSE, the events list is by definition partial — the
         * per-list decoders silently treat absent d-tags as empty, so returning `success(partial)`
         * would silently drop data. Instead we fail and let [withRelayReadRetries] try again.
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
        /**
         * If the relay sends a few events then falls silent without EOSE (observed: a Synology-
         * hosted relay delivering 5 UTXO events then nothing for the full hard-timeout window),
         * fail fast at [STALL_TIMEOUT_MS] so the retry can run instead of waiting the full
         * [FETCH_EVENTS_HARD_TIMEOUT_MS]. Reset on every EVENT and cancelled at EOSE.
         */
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
        fun sendReqIfNeeded(webSocket: WebSocket) {
            if (reqSent.compareAndSet(false, true)) {
                Log.d(TAG, "fetchAllAppDataEvents: sending REQ")
                webSocket.send(reqMsg)
                scheduleStallCheck()
            }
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
            val count = events.size
            lastRelayNotice.getAndSet(null)?.let { n ->
                if (n.isNotBlank()) Log.w(TAG, "fetchAllAppDataEvents: relay NOTICE before completion: $n")
            }
            Log.d(TAG, "fetchAllAppDataEvents: complete with $count events")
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
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
                Log.d(TAG, "fetchAllAppDataEvents: WebSocket opened")
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val arr = json.parseToJsonElement(text).jsonArray
                    if (arr.size < 2) return
                    when (arr[0].jsonPrimitive.content) {
                        "AUTH" -> {
                            Log.d(TAG, "fetchAllAppDataEvents: received AUTH challenge")
                            authReceived.set(true)
                            val challenge = arr.getOrNull(1)?.jsonPrimitive?.content
                                ?: (arr.getOrNull(1)?.jsonObject?.get("challenge")?.jsonPrimitive?.content)
                            if (challenge.isNullOrBlank()) return@onMessage
                            val ws = wsRef.get()
                            scope.launch {
                                val unsigned = buildUnsignedAuthEvent(wsUrl, challenge)
                                val signed = signer.signEvent(unsigned)
                                Log.d(TAG, "fetchAllAppDataEvents: signEvent returned ${if (signed != null) "${signed.length} chars" else "null"}")
                                if (!signed.isNullOrBlank()) {
                                    ws?.send("""["AUTH",$signed]""")
                                    Log.d(TAG, "fetchAllAppDataEvents: AUTH response sent")
                                } else {
                                    Log.w(TAG, "fetchAllAppDataEvents: signEvent returned null, skipping AUTH")
                                }
                                ws?.let { sendReqIfNeeded(it) }
                            }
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
                            Log.d(TAG, "fetchAllAppDataEvents: received event d=$d (${events.size} total)")
                            if (eoseSeen.get()) {
                                schedulePostEoseDrain()
                            } else {
                                scheduleStallCheck()
                            }
                        }
                        "EOSE" -> {
                            Log.d(TAG, "fetchAllAppDataEvents: received EOSE")
                            if (arr[1].jsonPrimitive.content == subId) {
                                eoseSeen.set(true)
                                stallTaskRef.getAndSet(null)?.cancel()
                                schedulePostEoseDrain()
                            }
                        }
                        "OK" -> {
                            Log.d(TAG, "fetchAllAppDataEvents: received OK: $text")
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
                } catch (e: Throwable) {
                    Log.e(TAG, "fetchAllAppDataEvents: error parsing message: ${e.message}")
                }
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
                Log.e(TAG, "fetchAllAppDataEvents: WebSocket failure: ${t.message}")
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
            override fun run() {
                if (!authReceived.get()) {
                    Log.d(TAG, "fetchAllAppDataEvents: no AUTH after 7s, sending REQ directly")
                    wsRef.get()?.let { sendReqIfNeeded(it) }
                }
            }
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

    private fun buildUnsignedAuthEvent(relayUrl: String, challenge: String): String {
        val createdAt = System.currentTimeMillis() / 1000
        val relayEsc = relayUrl.replace("\\", "\\\\").replace("\"", "\\\"")
        val challengeEsc = challenge.replace("\\", "\\\\").replace("\"", "\\\"")
        return """{"pubkey":"${signer.pubkeyHex}","created_at":$createdAt,"kind":$KIND_AUTH,"tags":[["relay","$relayEsc"],["challenge","$challengeEsc"]],"content":"","id":"","sig":""}"""
    }
}

private const val KIND_APP_DATA = 30078
private const val KIND_AUTH = 22242

/** Kind 30078 events per REQ; must cover legacy manifest+chunks plus all sharded d-tags. */
private const val RELAY_APP_DATA_EVENT_LIMIT = 1024

/** Max wait for relay stream; after this we close with whatever events we have. */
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
 * silent mid-subscription without sending EOSE — that has been observed in the wild from a
 * Synology-hosted relay that trickled out a handful of events then never sent EOSE. Failing
 * here lets [withRelayReadRetries] try again instead of waiting the full hard timeout and
 * caching a partial event set as a silent success.
 */
private const val STALL_TIMEOUT_MS = 15_000L
