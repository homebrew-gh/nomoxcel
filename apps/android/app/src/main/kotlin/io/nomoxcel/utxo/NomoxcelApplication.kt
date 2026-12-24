package io.nomoxcel.utxo

import android.app.Application
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.server.Changes
import io.nomoxcel.utxo.data.server.DeviceKey
import io.nomoxcel.utxo.data.server.EncryptedAccountShelf
import io.nomoxcel.utxo.data.server.Prices
import io.nomoxcel.utxo.data.server.RecordStore
import io.nomoxcel.utxo.data.server.SealedFileShelf
import io.nomoxcel.utxo.data.server.ServerSession
import io.nomoxcel.utxo.data.server.Syncer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import java.io.File
import java.util.concurrent.FutureTask

/** What the app keeps and talks to, one of each for as long as it runs. */
class Parts(app: Application, val scope: CoroutineScope) {
    val prefs = SecurePrefs(app)
    val store = RecordStore(SealedFileShelf(File(app.filesDir, "records.sealed"), DeviceKey::get))
    val session = ServerSession(EncryptedAccountShelf(app), store)
    /** The connection as the signed-in person, or null. */
    private fun signedIn() = session.http()?.takeIf { session.account.value.signedIn }
    val changes = Changes(store, ::signedIn)
    val prices = Prices(File(app.filesDir, "btc_prices.json"), ::signedIn)
    val syncer = Syncer(session, store, scope)
}

class NomoxcelApplication : Application() {
    /** Work that must outlive a screen, such as sending a change. Only the end of the process ends it. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Opening the phone's keystore takes a while, so it starts before the first screen does. */
    private val making = FutureTask { Parts(this, scope).also { it.syncer.start() } }
    val parts: Parts get() = making.get()

    override fun onCreate() {
        super.onCreate()
        Thread(making, "open-parts").start()
    }
}
