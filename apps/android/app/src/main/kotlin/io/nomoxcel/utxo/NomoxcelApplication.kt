package io.nomoxcel.utxo

import android.app.Application
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.sync.RelayOutboxFileStore
import io.nomoxcel.utxo.data.sync.RelayPublishOutbox
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import java.io.File
import java.util.concurrent.CountDownLatch

class NomoxcelApplication : Application() {

    lateinit var publishOutbox: RelayPublishOutbox
        private set

    /**
     * Process-lifetime [CoroutineScope] used for background work that must outlive the current
     * Composition / Activity (e.g. relay publish jobs after an optimistic UI insert). A
     * [SupervisorJob] keeps unrelated jobs from cancelling each other if one fails. We do not
     * cancel this scope at any point — the only thing that ends it is process death, after which
     * the durable [publishOutbox] queue picks up where we left off on next start.
     */
    val applicationScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @Volatile private var _securePrefs: SecurePrefs? = null
    private val securePrefsLatch = CountDownLatch(1)

    /**
     * Pre-warmed [SecurePrefs] backed by [androidx.security.crypto.EncryptedSharedPreferences].
     *
     * The encrypted store does real cryptographic work in its constructor (Keystore-backed master
     * key derivation, AES-GCM/SIV setup) that can take 100–300 ms on cold start. Building it on a
     * background thread overlapped with Activity launch eliminates that block from the UI thread.
     * Activities that read this property after Application.onCreate will normally find it ready;
     * if not, they wait briefly on [securePrefsLatch].
     */
    val securePrefs: SecurePrefs
        get() {
            _securePrefs?.let { return it }
            securePrefsLatch.await()
            return _securePrefs!!
        }

    override fun onCreate() {
        super.onCreate()
        publishOutbox = RelayPublishOutbox(RelayOutboxFileStore(this), this)
        Thread(
            {
                try {
                    _securePrefs = SecurePrefs(this)
                } finally {
                    securePrefsLatch.countDown()
                }
            },
            "SecurePrefs-init",
        ).start()
    }

    /** Remove queued signed events (e.g. on logout). */
    fun clearPublishOutboxFile() {
        runCatching { File(filesDir, "relay_publish_outbox.json").delete() }
    }
}
