package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URLEncoder
import java.util.UUID

/** Where the [Ledger] is kept between runs. */
interface Shelf {
    suspend fun read(): Ledger
    suspend fun write(ledger: Ledger)
}

/**
 * The records behind the screens. Reading never needs the network. An edit is on disk when it returns
 * and is sent when the server can be reached; every request can be sent twice without harm, because new
 * records carry an `external_id` and changes the version they were made from.
 */
class RecordStore(private val shelf: Shelf, private val clock: () -> Long = System::currentTimeMillis) {
    private val state = MutableStateFlow(Ledger())
    val ledger: StateFlow<Ledger> = state

    private val writing = Mutex()
    private val syncing = Mutex()
    private var opened = false

    suspend fun open(): Ledger = writing.withLock {
        if (!opened) { state.value = shelf.read(); opened = true }
        state.value
    }

    private suspend fun change(f: (Ledger) -> Ledger) {
        open()
        writing.withLock {
            val new = f(state.value)
            if (new !== state.value) { shelf.write(new); state.value = new }
        }
    }

    /** Start on a household, keeping what's here when it is the same person in the same one. */
    suspend fun enter(me: String, household: String) = change { if (it.me == me && it.household == household) it else Ledger(me = me, household = household) }
    suspend fun clear() = change { Ledger() }

    /** Take the records off this phone, to be fetched again. False, and nothing is taken, while something still has to be sent. */
    suspend fun forget(): Boolean {
        change { if (it.edits.isEmpty()) Ledger(me = it.me, household = it.household) else it }
        return state.value.edits.isEmpty()
    }

    /** Forget the server's rows, to be fetched again. What it hasn't been sent stays. */
    suspend fun refetch() = change { it.copy(cursor = null) }

    // ---- Simple edits, which can wait ----

    suspend fun create(type: String, cols: Map<String, JsonElement>): String =
        UUID.randomUUID().toString().also { id -> change { it.create(type, id, cols, clock()) } }
    suspend fun edit(id: String, cols: Map<String, JsonElement>) = change { it.edit(id, cols, clock()) }
    suspend fun delete(id: String) = change { it.delete(id, clock()) }
    suspend fun settle(id: String, mine: Boolean) = change { it.settle(id, mine) }

    // ---- With the server ----

    /** Fetch what's new, then send what's waiting. Throws [Unreachable] or [ApiError] when it has to stop; nothing is lost by that. */
    suspend fun sync(net: Sender) = syncing.withLock { both(net) }

    /** What was sent can change other records: a deleted coin gives its purchases back. So the news is fetched again after it. */
    private suspend fun both(net: Sender) { open(); pull(net); if (push(net)) pull(net) }

    /**
     * Assign, sell or undo: the server works out what changes, so this needs it now. What waits goes
     * first, because the operation may be about it. [mark] names one attempt by a person, so that trying
     * again after a lost answer finds what the first try made; an undo has none. [body] is given a way to
     * turn a screen's id into the server's.
     */
    suspend fun operate(net: Sender, path: String, mark: String?, body: (id: (String) -> String) -> JsonObject) = syncing.withLock {
        both(net)
        val said = body(state.value::idOf)
        net.send("POST", "${home()}/$path", if (mark == null) said else JsonObject(said + ("external_id" to JsonPrimitive(Ledger.MARK + mark))))
        // It is done. If the news of it doesn't arrive now, the next sync brings it.
        try { pull(net) } catch (_: Unreachable) { } catch (_: ApiError) { }
    }

    private fun home() = "/households/${URLEncoder.encode(state.value.household, "UTF-8")}"
    private fun path(type: String, id: String? = null) = "${home()}/${EDITABLE.getValue(type)}" + (id?.let { "/$it" } ?: "")

    private suspend fun pull(net: Sender) {
        try {
            follow(net)
        } catch (e: ApiError) {
            // The server's history doesn't reach back to where this phone was, or it was restored from a backup.
            if (e.status != 410) throw e
            refetch()
            follow(net)
        }
    }

    private suspend fun follow(net: Sender) {
        var cursor = state.value.cursor
        val whole = if (cursor == null) LinkedHashMap<String, JsonObject>() else null
        do {
            val page = net.send("GET", "${home()}/changes?limit=500" + (cursor?.let { "&cursor=${URLEncoder.encode(it, "UTF-8")}" } ?: ""), null).obj()
            val next = page.str("next_cursor") ?: throw ApiError(0, "not_nomoxcel")
            // In the order things happened: a record can be taken away and given back.
            val news = (page.objects("changed").map { it to it.isTrue("deleted") } + page.objects("removed").map { it to true }).sortedBy { it.first.long("pos") ?: 0L }
            val more = page.isTrue("more")
            cursor = next
            if (whole != null) {
                for ((n, dead) in news) n.str("id")!!.let { if (dead) whole.remove(it) else whole[it] = n }
                if (!more) change { it.replaced(whole.values.toList()).copy(cursor = next) }
            } else {
                // The last thing that happened to each record is all that counts.
                val last = news.associateBy { it.first.str("id")!! }.values
                change { l -> last.filter { it.second }.fold(l) { a, (n, _) -> a.gone(n.str("id")!!) }.arrived(last.filter { !it.second }.map { it.first }).copy(cursor = next) }
            }
        } while (more)
    }

    /** True when anything was sent. */
    private suspend fun push(net: Sender): Boolean {
        val tried = mutableMapOf<String, Int>()
        while (true) {
            // A link between two new records takes a second turn; more than a few is a server that never agrees.
            val id = state.value.ready().firstOrNull { (tried[it] ?: 0) < 5 && (state.value.edits.getValue(it).deleted || state.value.wire(it) != null) } ?: return tried.isNotEmpty()
            tried[id] = (tried[id] ?: 0) + 1
            try {
                sendOne(net, id)
            } catch (e: ApiError) {
                if (e.status !in 400..499 || e.status in STOP) throw e
                change { l -> l.edits[id]?.let { l.put(id, it.copy(stuck = Stuck.REFUSED, code = e.code.ifEmpty { e.status.toString() })) } ?: l }
            }
        }
    }

    private suspend fun sendOne(net: Sender, id: String) {
        val l = state.value
        val e = l.edits.getValue(id)
        val row = l.rows[id]
        when {
            // Made and deleted here, and the server never had it: the pull before this would have found it.
            e.deleted && row == null -> change { it.copy(edits = it.edits - id) }
            e.deleted -> {
                try {
                    net.send("DELETE", path(e.type, id), null)
                } catch (x: ApiError) {
                    if (x.status != 404) throw x
                }
                change { it.gone(id) }
            }
            e.create -> {
                val cols = l.wire(id)!!
                sending(id, cols)
                val made = net.send("POST", path(e.type), JsonObject(cols + mapOf("external_id" to JsonPrimitive(Ledger.MARK + id), "visibility" to JsonPrimitive(Ledger.visibilityOf(e.type))))).obj()
                // An answer to an earlier try may not have what was changed since.
                change { it.answered(id, cols.filter { (k, v) -> made.version == 1L || l.same(k, made[k], v) }, made) }
            }
            row == null -> change { it.copy(edits = it.edits - id) }
            else -> {
                val cols = l.wire(id)!!
                sending(id, cols)
                try {
                    val now = net.send("PATCH", path(e.type, id), JsonObject(cols + ("expected_version" to JsonPrimitive(row.version)))).obj()
                    change { it.answered(id, cols, now) }
                } catch (x: ApiError) {
                    when (x.status) {
                        404 -> change { it.gone(id) }
                        409 -> {
                            val now = net.send("GET", path(e.type, id), null).obj()
                            // The same version means it wasn't about a change made elsewhere.
                            if (now.version == row.version) throw x
                            change { it.arrived(listOf(now)) }
                        }
                        else -> throw x
                    }
                }
            }
        }
    }

    private suspend fun sending(id: String, cols: Map<String, JsonElement>) = change { l -> l.edits[id]?.let { l.put(id, it.copy(sent = cols)) } ?: l }

    /** Keep this phone's version of a stuck edit. A record deleted elsewhere is brought back first. */
    suspend fun keepMine(net: Sender, anyId: String) = syncing.withLock {
        val id = open().idOf(anyId)
        val e = state.value.edits[id] ?: return@withLock
        if (e.stuck != Stuck.DELETED_THERE) { settle(id, true); return@withLock }
        val back = net.send("POST", "${path(e.type, id)}/restore", null).obj()
        change { l -> l.put(id, e.copy(stuck = null, last = null)).arrived(listOf(back)) }
    }

    private fun JsonElement.obj(): JsonObject = this as? JsonObject ?: throw ApiError(0, "not_nomoxcel")

    private companion object {
        /** Not about this record: signed out, too fast, or a request that never fully arrived. */
        val STOP = setOf(401, 408, 429)
    }
}
