package io.nomoxcel.utxo.data

import java.security.MessageDigest

/**
 * Sharding constants and helpers for splitting large list-shaped d-tags across [SHARD_COUNT]
 * replaceable events keyed by `hash(id) % K`. Applies to purchases, utxos, and spends.
 *
 * Why shard:
 *  - Per-write encrypted payload size drops from O(N) to O(N/K).
 *  - Concurrent write-write races between two devices on different ids shrink by 1/K (only
 *    races on items that hash to the same shard can clobber).
 *  - Avoids the manifest+chunks code path entirely for typical users (each shard stays well
 *    under 50KB).
 *
 * Cost:
 *  - Cold-load decrypt count goes from 1 to up to K+1 per sharded list (legacy + K shards).
 *
 * Migration (eager-silent, per list, on first write):
 *  - Reads merge legacy + shards. Shard wins on id collision.
 *  - The first add/update/delete after deploy redistributes all legacy items into shards in K
 *    publishes and tombstones the legacy d-tag (publishes empty legacy payload). Subsequent
 *    mutations target only the affected shard (1 publish).
 *
 * Naming:
 *  - Legacy d-tags keep their existing names (e.g. `io.nomoxcel.utxo.purchases`) so older
 *    devices keep reading them while migration is in flight.
 *  - Shard d-tags use the `.s.<index>` segment to avoid colliding with the legacy chunked
 *    scheme (`<legacy>.<chunk>`).
 */
const val SHARD_COUNT = 4

/**
 * Stable hash of an item id into `[0, SHARD_COUNT)`. UUIDs are uniform-random enough that any
 * good hash works; SHA-256 is used because the codebase already depends on it.
 */
fun shardOf(id: String): Int {
    val hash = MessageDigest.getInstance("SHA-256").digest(id.toByteArray(Charsets.UTF_8))
    return (hash[0].toInt() and 0xff) % SHARD_COUNT
}

/** Legacy (pre-sharding) d-tags. Read-only after the eager migration completes. */
const val D_TAG_PURCHASES_LEGACY = "io.nomoxcel.utxo.purchases"
const val D_TAG_UTXOS_LEGACY = "io.nomoxcel.utxo.utxos"
const val D_TAG_SPENDS_LEGACY = "io.nomoxcel.utxo.spends"

/** Un-sharded singleton d-tags. */
const val D_TAG_WALLETS = "io.nomoxcel.utxo.wallets"
const val D_TAG_FUNDS = "io.nomoxcel.utxo.funds"
const val D_TAG_PURCHASE_GROUPS = "io.nomoxcel.utxo.purchase_groups"
const val D_TAG_TAX_PROFILE = "io.nomoxcel.utxo.tax_profile"
const val D_TAG_SAVINGS_GOALS = "io.nomoxcel.utxo.savings_goals"

private const val PURCHASES_SHARD_PREFIX = "io.nomoxcel.utxo.purchases.s."
private const val UTXOS_SHARD_PREFIX = "io.nomoxcel.utxo.utxos.s."
private const val SPENDS_SHARD_PREFIX = "io.nomoxcel.utxo.spends.s."

fun purchasesShardDTag(i: Int): String = PURCHASES_SHARD_PREFIX + i
fun utxosShardDTag(i: Int): String = UTXOS_SHARD_PREFIX + i
fun spendsShardDTag(i: Int): String = SPENDS_SHARD_PREFIX + i

/**
 * Closed set of d-tags this app stores under kind 30078. Used as the `#d` filter on relay
 * reads so that EOSE is a deterministic "you have everything" signal instead of a heuristic
 * "EOSE plus debounce" that can silently drop events when the relay paces delivery.
 *
 * Includes a generous block of legacy chunked-purchase d-tags (`<legacy>.<idx>`) for the
 * pre-sharding manifest scheme — most users have none, but covering up to 16 chunks lets
 * any pre-migration device still load without an extra round-trip. Users with > 16 chunks
 * are rare (~3000+ purchases) and self-heal on the next write via the eager migration.
 */
private const val LEGACY_PURCHASE_CHUNK_HINT = 16

val APP_DATA_D_TAGS: List<String> = buildList {
    add(D_TAG_PURCHASES_LEGACY)
    add(D_TAG_UTXOS_LEGACY)
    add(D_TAG_SPENDS_LEGACY)
    for (i in 0 until SHARD_COUNT) add(purchasesShardDTag(i))
    for (i in 0 until SHARD_COUNT) add(utxosShardDTag(i))
    for (i in 0 until SHARD_COUNT) add(spendsShardDTag(i))
    add(D_TAG_WALLETS)
    add(D_TAG_FUNDS)
    add(D_TAG_PURCHASE_GROUPS)
    add(D_TAG_TAX_PROFILE)
    add(D_TAG_SAVINGS_GOALS)
    for (i in 0 until LEGACY_PURCHASE_CHUNK_HINT) add("$D_TAG_PURCHASES_LEGACY.$i")
}

/**
 * In-memory representation of one sharded list ([SHARD_COUNT] shards plus the legacy d-tag).
 *
 * Invariant after [readPurchasesShardedState] / [readUtxosShardedState] / [readSpendsShardedState]:
 *   - [legacy] never contains an id that is also present in any [shards] entry.
 *   - [shards] has size [SHARD_COUNT].
 * Mutation helpers preserve this invariant.
 *
 * [all] returns the merged view used by the UI / repository fetch methods.
 */
data class PurchasesShardedState(
    val legacy: List<Purchase>,
    val shards: List<List<Purchase>>,
) {
    val all: List<Purchase> get() = legacy + shards.flatten()
}

data class UtxosShardedState(
    val legacy: List<Utxo>,
    val shards: List<List<Utxo>>,
) {
    val all: List<Utxo> get() = legacy + shards.flatten()
}

data class SpendsShardedState(
    val legacy: List<Spend>,
    val shards: List<List<Spend>>,
) {
    val all: List<Spend> get() = legacy + shards.flatten()
}

/**
 * Apply the eager-silent migration: redistribute every [legacy] item into its target shard and
 * empty the legacy bucket. The result has [legacy] = empty, [shards] = original-shard ∪ migrated.
 * No-op when [legacy] is already empty.
 */
private fun migrateLegacyPurchases(state: PurchasesShardedState): PurchasesShardedState {
    if (state.legacy.isEmpty()) return state
    val grouped = state.legacy.groupBy { shardOf(it.id) }
    val migratedShards = (0 until SHARD_COUNT).map { i ->
        state.shards[i] + (grouped[i] ?: emptyList())
    }
    return PurchasesShardedState(legacy = emptyList(), shards = migratedShards)
}

private fun migrateLegacyUtxos(state: UtxosShardedState): UtxosShardedState {
    if (state.legacy.isEmpty()) return state
    val grouped = state.legacy.groupBy { shardOf(it.id) }
    val migratedShards = (0 until SHARD_COUNT).map { i ->
        state.shards[i] + (grouped[i] ?: emptyList())
    }
    return UtxosShardedState(legacy = emptyList(), shards = migratedShards)
}

private fun migrateLegacySpends(state: SpendsShardedState): SpendsShardedState {
    if (state.legacy.isEmpty()) return state
    val grouped = state.legacy.groupBy { shardOf(it.id) }
    val migratedShards = (0 until SHARD_COUNT).map { i ->
        state.shards[i] + (grouped[i] ?: emptyList())
    }
    return SpendsShardedState(legacy = emptyList(), shards = migratedShards)
}

// ---- Purchase mutations ----

fun applyPurchaseAdd(state: PurchasesShardedState, purchase: Purchase): PurchasesShardedState {
    val migrated = migrateLegacyPurchases(state)
    val s = shardOf(purchase.id)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s] + purchase
    return migrated.copy(shards = updated)
}

fun applyPurchaseUpdate(state: PurchasesShardedState, purchase: Purchase): PurchasesShardedState {
    val migrated = migrateLegacyPurchases(state)
    val s = shardOf(purchase.id)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s].map { if (it.id == purchase.id) purchase else it }
    return migrated.copy(shards = updated)
}

fun applyPurchaseDelete(state: PurchasesShardedState, purchaseId: String): PurchasesShardedState {
    val migrated = migrateLegacyPurchases(state)
    val s = shardOf(purchaseId)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s].filter { it.id != purchaseId }
    return migrated.copy(shards = updated)
}

/**
 * Build a fresh sharded state from a flat list, dropping the legacy bucket entirely. Used by
 * bulk operations (e.g. assignPurchasesToUtxo) that compute the desired full list and need it
 * laid out across shards.
 */
fun redistributePurchases(purchases: List<Purchase>): PurchasesShardedState {
    val grouped = purchases.groupBy { shardOf(it.id) }
    val shards = (0 until SHARD_COUNT).map { i -> grouped[i] ?: emptyList() }
    return PurchasesShardedState(legacy = emptyList(), shards = shards)
}

// ---- UTXO mutations ----

fun applyUtxoAdd(state: UtxosShardedState, utxo: Utxo): UtxosShardedState {
    val migrated = migrateLegacyUtxos(state)
    val s = shardOf(utxo.id)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s] + utxo
    return migrated.copy(shards = updated)
}

fun applyUtxoUpdate(state: UtxosShardedState, utxo: Utxo): UtxosShardedState {
    val migrated = migrateLegacyUtxos(state)
    val s = shardOf(utxo.id)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s].map { if (it.id == utxo.id) utxo else it }
    return migrated.copy(shards = updated)
}

fun applyUtxoDelete(state: UtxosShardedState, utxoId: String): UtxosShardedState {
    val migrated = migrateLegacyUtxos(state)
    val s = shardOf(utxoId)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s].filter { it.id != utxoId }
    return migrated.copy(shards = updated)
}

fun redistributeUtxos(utxos: List<Utxo>): UtxosShardedState {
    val grouped = utxos.groupBy { shardOf(it.id) }
    val shards = (0 until SHARD_COUNT).map { i -> grouped[i] ?: emptyList() }
    return UtxosShardedState(legacy = emptyList(), shards = shards)
}

// ---- Spend mutations ----

fun applySpendAdd(state: SpendsShardedState, spend: Spend): SpendsShardedState {
    val migrated = migrateLegacySpends(state)
    val s = shardOf(spend.id)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s] + spend
    return migrated.copy(shards = updated)
}

fun applySpendUpdate(state: SpendsShardedState, spend: Spend): SpendsShardedState {
    val migrated = migrateLegacySpends(state)
    val s = shardOf(spend.id)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s].map { if (it.id == spend.id) spend else it }
    return migrated.copy(shards = updated)
}

fun applySpendDelete(state: SpendsShardedState, spendId: String): SpendsShardedState {
    val migrated = migrateLegacySpends(state)
    val s = shardOf(spendId)
    val updated = migrated.shards.toMutableList()
    updated[s] = updated[s].filter { it.id != spendId }
    return migrated.copy(shards = updated)
}
