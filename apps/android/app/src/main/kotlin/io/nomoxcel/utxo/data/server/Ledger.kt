package io.nomoxcel.utxo.data.server

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import java.time.Instant

/*
 * What this phone knows: the server's rows as it last sent them, and the simple edits made here that
 * it hasn't taken yet. The two are never mixed: a screen sees a row with its edit on top, and a clash
 * still has both sides to show. Assigning, selling and undoing are never edits: the server does those
 * (see RecordStore.operate). Everything here is a plain function from one Ledger to the next.
 */

/** Why an edit is waiting for a person instead of being sent. */
@Serializable
enum class Stuck {
    /** The same fields were changed elsewhere. */
    CLASH,
    /** Changed here, deleted elsewhere. */
    DELETED_THERE,
    /** Deleted here, changed elsewhere. */
    CHANGED_THERE,
    /** The server said no; [Edit.code] is its reason. */
    REFUSED
}

/**
 * Everything unsent about one record. [want] holds the changed columns and [base] what the server had in
 * them when they were changed. [sent] is what was last put on the wire: if the answer got lost, finding
 * those values on the server is not somebody else's edit.
 */
@Serializable
data class Edit(
    val type: String,
    val create: Boolean = false,
    val deleted: Boolean = false,
    val base: Map<String, JsonElement> = emptyMap(),
    val want: Map<String, JsonElement> = emptyMap(),
    val sent: Map<String, JsonElement>? = null,
    val at: Long = 0L,
    val stuck: Stuck? = null,
    val clashing: List<String> = emptyList(),
    val code: String = "",
    /** The record as it was, once the server has deleted it. */
    val last: JsonObject? = null
)

/** The records a person can change without an operation, by the name each has in an address. */
val EDITABLE = mapOf(
    "wallet" to "wallets", "fund" to "funds", "purchase" to "purchases", "utxo" to "utxos",
    "spend" to "spends", "savings_goal" to "savings-goals", "tax_profile" to "tax-profiles"
)
private val ORDER = listOf("wallet", "fund", "purchase", "savings_goal", "tax_profile", "utxo", "spend")
private val REFERENCES = setOf("wallet_id", "fund_id")
private val DECIMALS = setOf(
    "price_usd_per_btc", "sell_price_usd_per_btc", "sale_fees_usd", "target_value", "taxable_ordinary_income_usd",
    "state_cap_gains_rate_pct", "local_cap_gains_rate_pct"
)

/** What the server keeps about a row, as against what the row says. */
private val KEPT = setOf("version", "updated_utc", "updated_by", "deleted_utc", "pos", "links", "deleted", "assigned_sats", "unassigned_sats")

@Serializable
data class Ledger(
    /** The signed-in person's id; [household] is the household's name in addresses. */
    val me: String = "",
    val household: String = "",
    val rows: Map<String, JsonObject> = emptyMap(),
    val edits: Map<String, Edit> = emptyMap(),
    /** The id a record was made with on this phone, to the server's. */
    val ids: Map<String, String> = emptyMap(),
    val cursor: String? = null
) {
    /** The id a record goes by now, whichever of its two a screen still holds. */
    fun idOf(id: String): String = ids[id] ?: id

    // ---- What the screens see ----

    private val view: Map<String, JsonObject> by lazy {
        if (edits.isEmpty()) return@lazy rows
        val out = LinkedHashMap(rows)
        for ((id, e) in edits) {
            val row = rows[id]
            when {
                e.deleted -> if (e.stuck != Stuck.REFUSED) out.remove(id)
                row != null -> out[id] = overlay(row, e)
                e.create -> out[id] = overlay(
                    JsonObject(mapOf(
                        "id" to JsonPrimitive(id), "type" to JsonPrimitive(e.type), "owner_user_id" to JsonPrimitive(me),
                        "visibility" to JsonPrimitive(visibilityOf(e.type)), "created_utc" to JsonPrimitive(iso(e.at))
                    )), e
                )
            }
        }
        out
    }

    private fun overlay(row: JsonObject, e: Edit) = JsonObject(row + e.want.mapValues { (k, v) -> linked(k, v) } + ("updated_utc" to JsonPrimitive(iso(e.at))))
    private fun linked(column: String, v: JsonElement): JsonElement = if (column in REFERENCES) v.text()?.let { JsonPrimitive(idOf(it)) } ?: JsonNull else v

    private val byType: Map<String, List<JsonObject>> by lazy { view.values.groupBy { it.str("type").orEmpty() } }
    fun records(type: String): List<JsonObject> = byType[type].orEmpty()
    fun record(id: String): JsonObject? = view[idOf(id)]

    // ---- Changes made here ----

    fun create(type: String, id: String, cols: Map<String, JsonElement>, now: Long): Ledger =
        put(id, Edit(type, create = true, want = cols.filterValues { it !is JsonNull }, at = now))

    /** Only what differs from what the screen shows is an edit. */
    fun edit(anyId: String, cols: Map<String, JsonElement>, now: Long): Ledger {
        val id = idOf(anyId)
        val seen = view[id] ?: return this
        val changed = cols.filter { (k, v) -> !same(k, seen[k], v) }
        if (changed.isEmpty()) return this
        val old = edits[id] ?: Edit(seen.str("type").orEmpty())
        val row = rows[id]
        if (row == null) return put(id, old.copy(want = old.want + changed, at = now))
        val base = changed.keys.filter { it !in old.base }.associateWith { row[it] ?: JsonNull } + old.base
        return rebased(id, old.copy(deleted = false, base = base, want = old.want + changed, at = now, stuck = null, code = ""), row, keepSent = true)
    }

    fun delete(anyId: String, now: Long): Ledger {
        val id = idOf(anyId)
        val e = edits[id]
        val row = rows[id]
        if (row == null) {
            // Never left this phone, unless its answer got lost: then it has to be found to be deleted.
            return if (e?.sent == null) copy(edits = edits - id) else put(id, e.copy(deleted = true, at = now))
        }
        return put(id, Edit(row.str("type").orEmpty(), deleted = true, base = said(row), at = now))
    }

    /** Keep this phone's version of a stuck edit, or let it go. */
    fun settle(anyId: String, mine: Boolean): Ledger {
        val id = idOf(anyId)
        val e = edits[id] ?: return this
        if (!mine) {
            val left = if (e.stuck == Stuck.CLASH) e.want - e.clashing.toSet() else emptyMap()
            return if (left.isEmpty()) copy(edits = edits - id) else put(id, e.copy(want = left, base = e.base - e.clashing.toSet(), clashing = emptyList(), stuck = null))
        }
        val row = rows[id].orEmpty()
        return when (e.stuck) {
            Stuck.CLASH -> put(id, e.copy(base = e.want.mapValues { (k, _) -> row[k] ?: JsonNull }, clashing = emptyList(), stuck = null, sent = null))
            Stuck.CHANGED_THERE -> put(id, e.copy(base = said(JsonObject(row)), stuck = null))
            else -> put(id, e.copy(stuck = null, code = ""))
        }
    }

    // ---- What the server says ----

    /** Rows as the server now has them, in order. */
    fun arrived(news: List<JsonObject>): Ledger {
        val all = LinkedHashMap(rows)
        val touched = mutableListOf<JsonObject>()
        for (row in news) {
            val id = row.str("id") ?: continue
            if ((all[id]?.version ?: 0L) > row.version) continue
            all[id] = row
            if (id in edits || madeHere(row) != null) touched += row
        }
        return touched.fold(copy(rows = all)) { l, row -> l.met(row) }
    }

    private fun madeHere(row: JsonObject): String? =
        row.str("external_id")?.takeIf { it.startsWith(MARK) }?.removePrefix(MARK)?.takeIf { edits[it]?.create == true }

    /** A record made here goes by the server's id from now on. */
    private fun renamed(from: String, to: String): Ledger {
        if (from == to) return this
        val e = edits[from]
        return copy(ids = ids + (from to to), edits = if (e == null) edits else edits - from + (to to e))
    }

    private fun met(row: JsonObject): Ledger {
        val id = row.str("id")!!
        val l = madeHere(row)?.let { renamed(it, id) } ?: this
        val e = l.edits[id] ?: return l
        if (!e.deleted) return l.rebased(id, e.copy(create = false), row)
        val changed = !e.create && said(row).let { now -> (now.keys + e.base.keys).any { !same(it, now[it], e.base[it]) } }
        return l.put(id, e.copy(create = false, base = if (changed) e.base else said(row), stuck = if (changed) Stuck.CHANGED_THERE else e.stuck))
    }

    /** Lay an edit on the row the server has now. Fields changed elsewhere since stop it. */
    private fun rebased(id: String, e: Edit, row: JsonObject, keepSent: Boolean = false): Ledger {
        val want = e.want.filter { (k, v) -> !same(k, v, row[k]) || (keepSent && e.sent?.containsKey(k) == true) }
        if (want.isEmpty()) return copy(edits = edits - id)
        val clash = mutableListOf<String>()
        val base = want.mapValues { (k, v) ->
            val has = row[k] ?: JsonNull
            val ours = same(k, has, e.base[k]) || same(k, has, v) || (e.sent != null && k in e.sent && same(k, has, e.sent[k]))
            if (ours) has else (e.base[k] ?: JsonNull).also { clash += k }
        }
        return put(id, e.copy(want = want, base = base, clashing = clash, stuck = if (clash.isNotEmpty()) Stuck.CLASH else e.stuck.takeIf { it == Stuck.REFUSED }))
    }

    /** The server's answer to a write of [cols]: what it holds now, however it chose to spell it. */
    fun answered(from: String, cols: Map<String, JsonElement>, row: JsonObject): Ledger {
        val id = row.str("id")!!
        val out = renamed(from, id).let { it.copy(rows = it.rows + (id to row)) }
        val e = out.edits[id] ?: return out
        val left = e.want.filter { (k, v) -> k !in cols || !same(k, v, cols[k]) }
        if (left.isEmpty() && !e.deleted) return out.copy(edits = out.edits - id)
        return out.put(id, e.copy(create = false, want = left, base = if (e.deleted) said(row) else left.mapValues { (k, _) -> row[k] ?: JsonNull }, sent = null))
    }

    /** The server deleted it, or this person can't see it any more. */
    fun gone(id: String): Ledger {
        val row = rows[id] ?: return this
        val out = copy(rows = rows - id)
        val e = edits[id] ?: return out
        if (e.deleted) return out.copy(edits = edits - id)
        return out.put(id, e.copy(stuck = Stuck.DELETED_THERE, last = row, clashing = emptyList(), sent = null))
    }

    /** Everything the server has, in place of what was here. */
    fun replaced(all: List<JsonObject>): Ledger {
        val keep = all.mapNotNull { it.str("id") }.toSet()
        val without = edits.keys.filter { it in rows && it !in keep }.fold(this) { l, id -> l.gone(id) }
        // A restored server may hold older versions than this phone does.
        return without.copy(rows = emptyMap()).arrived(all)
    }

    // ---- What to send ----

    /** Edits ready to go: new records first, in an order their links allow, and deletions last. */
    fun ready(): List<String> = edits.entries.filter { it.value.stuck == null && it.value.type in EDITABLE }
        .sortedWith(compareBy({ if (it.value.deleted) 2 else if (it.value.create) 0 else 1 }, { ORDER.indexOf(it.value.type) }, { it.value.at }))
        .map { it.key }

    /** The columns to put on the wire, or null while something they link to isn't on the server yet. */
    fun wire(id: String): Map<String, JsonElement>? {
        val want = edits.getValue(id).want
        if (want.any { (k, v) -> k in REFERENCES && v.text()?.let { edits[idOf(it)]?.create } == true }) return null
        return want.mapValues { (k, v) -> linked(k, v) }
    }

    fun put(id: String, e: Edit): Ledger = copy(edits = edits + (id to e))

    /** Whether two values of a column mean the same, whoever wrote them down. */
    fun same(column: String, a: JsonElement?, b: JsonElement?): Boolean {
        val x = a ?: JsonNull
        val y = b ?: JsonNull
        if (x == y) return true
        if (x !is JsonPrimitive || y !is JsonPrimitive) return false
        val s = x.contentOrNull ?: return false
        val t = y.contentOrNull ?: return false
        return when (column) {
            in DECIMALS -> s.toBigDecimalOrNull()?.let { m -> t.toBigDecimalOrNull()?.compareTo(m) == 0 } ?: (s == t)
            in REFERENCES -> idOf(s) == idOf(t)
            else -> s == t
        }
    }

    companion object {
        const val MARK = "client:"
        /** Everyone in the household sees a new record, but a tax profile is its owner's alone. */
        fun visibilityOf(type: String) = if (type == "tax_profile") "private" else "household"
        private fun said(row: JsonObject) = row.filterKeys { it !in KEPT }
        private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()
    }
}

internal val JsonObject.version: Long get() = long("version") ?: 0L
internal fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.str(key: String): String? = this[key].text()
internal fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull
internal fun JsonObject.isTrue(key: String): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull == true
internal fun JsonObject.objects(key: String): List<JsonObject> = (this[key] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
