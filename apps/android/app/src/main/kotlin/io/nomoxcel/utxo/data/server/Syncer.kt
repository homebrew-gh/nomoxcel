package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class SyncState(
    val busy: Boolean = false,
    /** Whether the last try got through; null before the first. */
    val reached: Boolean? = null,
    val problem: String? = null,
    val lastSyncedMs: Long = 0L
)

/** Keeps the phone and the server in step: on opening the app, after each change, and every minute while it's open. */
class Syncer(private val session: ServerSession, private val store: RecordStore, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(SyncState())
    val state: StateFlow<SyncState> = _state
    private val _opened = MutableStateFlow(false)
    /** True once what this phone keeps has been read. */
    val opened: StateFlow<Boolean> = _opened

    private var ticking: Job? = null

    /** Call once: opens the phone's copy, and sends each change soon after it's made. */
    fun start() {
        scope.launch {
            store.open()
            // If the copy couldn't be read it is empty now, and edits still have to know whose they are.
            session.account.value.let { a -> if (a.signedIn && a.household != null) store.enter(a.userId, a.household.slug) }
            _opened.value = true
            store.ledger.map { l -> l.edits.filterValues { it.stuck == null }.mapValues { it.value.at } }.distinctUntilChanged().collect { if (it.isNotEmpty()) run() }
        }
    }

    fun request() { scope.launch { run() } }

    /** While the app is on screen, what was changed on the web turns up without asking. */
    fun visible(yes: Boolean) {
        ticking?.cancel()
        if (yes) ticking = scope.launch { run(people = true); while (true) { delay(EVERY_MS); run() } }
    }

    /** True when everything got through. */
    suspend fun run(people: Boolean = false): Boolean {
        val account = session.account.value
        val http = session.http()
        if (!account.signedIn || http == null) return true
        _state.update { it.copy(busy = true) }
        var problem: String? = null
        try {
            if (people || account.household == null) session.refresh()
            if (session.account.value.household != null) store.sync(http)
        } catch (e: Unreachable) {
            problem = e.explain()
        } catch (e: ApiError) {
            if (e.status == 401) session.expired() else problem = "Your server had a problem (${e.code.ifEmpty { e.status.toString() }}). Trying again soon."
        } finally {
            // Also when the app leaves the screen in the middle of it.
            _state.update { it.copy(busy = false) }
        }
        _state.update { SyncState(false, problem == null, problem, if (problem == null) System.currentTimeMillis() else it.lastSyncedMs) }
        return problem == null
    }

    private companion object { const val EVERY_MS = 60_000L }
}
