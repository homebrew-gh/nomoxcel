package io.nomoxcel.utxo

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import io.nomoxcel.utxo.ui.screens.PinLockScreen
import io.nomoxcel.utxo.NomoxcelApplication
import io.nomoxcel.utxo.data.AmberRelayRepository
import io.nomoxcel.utxo.data.AmberSigner
import io.nomoxcel.utxo.data.amberPubkeyToHex
import io.nomoxcel.utxo.data.BtcPriceHistoryStore
import io.nomoxcel.utxo.data.BtcPriceService
import io.nomoxcel.utxo.data.NostrRelayRepository
import io.nomoxcel.utxo.data.RelayRepository
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.StubRelayRepository
import io.nomoxcel.utxo.data.getThemeMode
import io.nomoxcel.utxo.data.setThemeMode
import io.nomoxcel.utxo.ui.MainAppScaffold
import io.nomoxcel.utxo.ui.screens.LoginScreen
import io.nomoxcel.utxo.ui.screens.RelaySetupScreen
import io.nomoxcel.utxo.ui.screens.parseAmberResult
import io.nomoxcel.utxo.ui.theme.NomoxcelUtxoTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private fun buildRepository(
    activity: MainActivity,
    prefs: SecurePrefs,
    amberPubkey: String?,
    amberPackage: String?,
): RelayRepository {
    val nsec = prefs.getNsec()
    val relayUrls = prefs.getRelayUrls()
    val app = activity.applicationContext as? NomoxcelApplication
    val publishOutbox = app?.publishOutbox
    return when {
        nsec != null && relayUrls.isNotEmpty() -> {
            try {
                NostrRelayRepository(nsec, relayUrls, publishOutbox, activity.applicationContext)
            } catch (_: Throwable) {
                StubRelayRepository()
            }
        }
        amberPubkey != null && amberPackage != null && relayUrls.isNotEmpty() -> {
            val pubkeyHex = amberPubkeyToHex(amberPubkey)
            val signer = AmberSigner(activity, pubkeyHex, amberPackage).apply {
                setLaunchDecrypt { activity.decryptLauncher.launch(it) }
                setLaunchEncrypt { activity.encryptLauncher.launch(it) }
                setLaunchSign { activity.signLauncher.launch(it) }
            }
            activity.amberSignerRef.set(signer)
            AmberRelayRepository(relayUrls, signer, activity.lifecycleScope, publishOutbox, activity.applicationContext)
        }
        else -> StubRelayRepository()
    }
}

class MainActivity : ComponentActivity() {
    val amberSignerRef = java.util.concurrent.atomic.AtomicReference<AmberSigner?>(null)
    lateinit var decryptLauncher: ActivityResultLauncher<Intent>
    lateinit var encryptLauncher: ActivityResultLauncher<Intent>
    lateinit var signLauncher: ActivityResultLauncher<Intent>

    private lateinit var prefs: SecurePrefs
    private val needsPinUnlockState = mutableStateOf(false)
    private val inMainAppState = mutableStateOf(false)

    // Amber pubkey/package mirrored in [SecurePrefs] for rotation/process restore; kept in
    // Compose state so the UI rebuilds the signer without another Amber prompt.
    private var amberPubkeyState = mutableStateOf<String?>(null)
    private var amberPackageState = mutableStateOf<String?>(null)

    /**
     * Monotonically incrementing trigger that the main scaffold observes. Each increment marks
     * a freshly-detected data-retention expiry on `onResume`. The scaffold reacts by clearing its
     * in-memory lists and triggering a relay refresh; we do not need a reset signal because the
     * scaffold keys a [androidx.compose.runtime.LaunchedEffect] on the value.
     */
    private val dataExpiryTriggerState = mutableStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        )
        prefs = (applicationContext as NomoxcelApplication).securePrefs
        if (prefs.hasAmberSession()) {
            amberPubkeyState.value = prefs.getAmberPubkey()
            amberPackageState.value = prefs.getSignerPackage()
        }
        needsPinUnlockState.value = prefs.isPinLockEnabled()
        val btcPriceHistoryStore = BtcPriceHistoryStore(applicationContext)
        val btcPriceService = BtcPriceService(applicationContext, btcPriceHistoryStore)
        var refresh by mutableStateOf(0)
        val mainHandler = Handler(Looper.getMainLooper())

        decryptLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            amberSignerRef.get()?.onDecryptResult(result)
        }
        encryptLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            amberSignerRef.get()?.onEncryptResult(result)
        }
        signLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            amberSignerRef.get()?.onSignResult(result)
        }

        var resolvedSignerPackage: String? = null
        var amberAutoLaunched = false

        val amberLauncher = registerForActivityResult(
            ActivityResultContracts.StartActivityForResult()
        ) { result ->
            val (pk, pkg) = parseAmberResult(result)
            val effectivePkg = pkg ?: resolvedSignerPackage
            Log.d("AmberLogin", "parseAmberResult: pk=${pk?.take(8)}..., pkg=$pkg, resolvedPkg=$resolvedSignerPackage, effectivePkg=$effectivePkg")
            if (pk != null && effectivePkg != null) {
                prefs.setAmberSession(pk, effectivePkg)
                amberPubkeyState.value = pk
                amberPackageState.value = effectivePkg
                mainHandler.post { refresh++ }
            } else {
                Log.w("AmberLogin", "Login failed: pk=${pk != null}, pkg=${effectivePkg != null}")
            }
        }

        fun launchAmber() {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"))
            intent.putExtra("type", "get_public_key")
            intent.putExtra("permissions", """[{"type":"nip44_decrypt"},{"type":"nip44_encrypt"},{"type":"sign_event","kind":22242},{"type":"sign_event","kind":30078}]""")
            resolvedSignerPackage = packageManager
                .queryIntentActivities(intent, 0)
                .firstOrNull()?.activityInfo?.packageName
            Log.d("AmberLogin", "Launching Amber, resolved package: $resolvedSignerPackage")
            amberLauncher.launch(intent)
        }

        setContent {
            val context = this@MainActivity
            var themeMode by remember { mutableStateOf(getThemeMode(context)) }
            val darkTheme = when (themeMode) {
                "dark" -> true
                "light" -> false
                else -> isSystemInDarkTheme()
            }
            NomoxcelUtxoTheme(darkTheme = darkTheme) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    var wantsToChangeRelay by remember { mutableStateOf(false) }
                    val amberPk = amberPubkeyState.value
                    val amberPkg = amberPackageState.value
                    val isLoggedIn = remember(refresh, amberPk, amberPkg) {
                        prefs.hasNsec() ||
                            prefs.hasAmberSession() ||
                            (amberPk != null && amberPkg != null)
                    }
                    val hasRelay = remember(refresh) { prefs.hasRelayUrl() }
                    val relayUrls = remember(refresh) { prefs.getRelayUrls() }
                    var relayInsecureTls by remember(refresh) { mutableStateOf(prefs.getRelayInsecureTls()) }
                    val effectiveAmberPk = amberPk ?: prefs.getAmberPubkey()
                    val effectiveAmberPkg = amberPkg ?: prefs.getSignerPackage()
                    val repository = remember(refresh, effectiveAmberPk, effectiveAmberPkg, relayInsecureTls) {
                        buildRepository(this@MainActivity, prefs, effectiveAmberPk, effectiveAmberPkg)
                    }

                    var btcPriceUsd by remember { mutableStateOf<Double?>(null) }
                    LaunchedEffect(Unit) {
                        while (true) {
                            val live = withContext(Dispatchers.IO) { btcPriceService.fetchBtcUsd() }
                            if (live != null) {
                                btcPriceUsd = live
                            } else if (btcPriceUsd == null) {
                                btcPriceUsd = withContext(Dispatchers.IO) { btcPriceService.latestCachedSpotUsd() }
                            }
                            delay(30_000)
                        }
                    }

                    val isAmberInstalled = remember {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"))
                        packageManager.queryIntentActivities(intent, 0).isNotEmpty()
                    }

                    when {
                        !isLoggedIn -> {
                            SideEffect { inMainAppState.value = false }

                            // Auto-launch Amber only when no saved credentials exist yet.
                            if (!amberAutoLaunched && !prefs.hasNsec() && !prefs.hasAmberSession() && hasRelay && isAmberInstalled) {
                                LaunchedEffect(Unit) {
                                    amberAutoLaunched = true
                                    launchAmber()
                                }
                            }

                            LoginScreen(
                                onLoginSuccess = { mainHandler.post { refresh++ } },
                                onNsecSubmit = { nsec ->
                                    try {
                                        prefs.setNsec(nsec)
                                        true
                                    } catch (_: Throwable) {
                                        false
                                    }
                                },
                                onLaunchAmber = { launchAmber() }
                            )
                        }
                        wantsToChangeRelay || !hasRelay -> {
                            SideEffect { inMainAppState.value = false }
                            RelaySetupScreen(
                                initialRelayUrls = prefs.getRelayUrls(),
                                relayInsecureTls = relayInsecureTls,
                                onRelayInsecureTlsChange = { enabled ->
                                    relayInsecureTls = enabled
                                    prefs.setRelayInsecureTls(enabled)
                                },
                                onRelaySaved = {
                                    wantsToChangeRelay = false
                                    refresh++
                                },
                                onSaveRelays = { urls -> prefs.setRelayUrls(urls) },
                                onCancel = if (wantsToChangeRelay) ({ wantsToChangeRelay = false }) else null
                            )
                        }
                        else -> {
                            SideEffect { inMainAppState.value = true }
                            if (prefs.isPinLockEnabled() && needsPinUnlockState.value) {
                                PinLockScreen(
                                    onUnlocked = { needsPinUnlockState.value = false },
                                    onVerifyPin = { pin -> prefs.verifyPin(pin) }
                                )
                            } else {
                                val app = applicationContext as NomoxcelApplication
                                MainAppScaffold(
                                    relayUrls = relayUrls,
                                    onSaveRelays = { urls ->
                                        prefs.setRelayUrls(urls)
                                        refresh++
                                    },
                                    repository = repository,
                                    btcPriceUsd = btcPriceUsd,
                                    fetchBtcHistory = { minStartMs ->
                                        btcPriceService.fetchBtcUsdMarketChart(
                                            minStartTimeMillis = minStartMs,
                                            maxPoints = 1600,
                                        )
                                    },
                                    themeMode = themeMode,
                                    onThemeModeChange = { setThemeMode(context, it); themeMode = it },
                                    prefs = prefs,
                                    dataExpiryTrigger = dataExpiryTriggerState.value,
                                    publishOutbox = app.publishOutbox,
                                    publishScope = app.applicationScope,
                                    onChangeRelay = { wantsToChangeRelay = true },
                                    relayInsecureTls = relayInsecureTls,
                                    onRelayInsecureTlsChange = { enabled ->
                                        relayInsecureTls = enabled
                                        prefs.setRelayInsecureTls(enabled)
                                        refresh++
                                    },
                                    onLogout = {
                                        prefs.logout()
                                        prefs.clearBackgroundedAtMillis()
                                        app.clearPublishOutboxFile()
                                        amberPubkeyState.value = null
                                        amberPackageState.value = null
                                        amberSignerRef.set(null)
                                        refresh++
                                    }
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onPause() {
        super.onPause()
        if (::prefs.isInitialized && inMainAppState.value) {
            // Stamp the moment we leave the main UI so onResume can decide whether the cached
            // data has aged past the user's chosen retention window. We write this even when the
            // PIN lock is off — it is the only signal that survives process death.
            prefs.setBackgroundedAtMillis(System.currentTimeMillis())
            if (prefs.isPinLockEnabled()) {
                runOnUiThread { needsPinUnlockState.value = true }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (!::prefs.isInitialized) return
        val bgAt = prefs.getBackgroundedAtMillis()
        if (bgAt <= 0L) return

        // Always clear the timestamp; either we acted on it now, or the user came back inside
        // the window and the next onPause will write a fresh one.
        prefs.clearBackgroundedAtMillis()

        val retention = prefs.getDataRetentionMinutes()
        if (retention == SecurePrefs.DATA_RETENTION_NEVER) return

        val elapsedMs = System.currentTimeMillis() - bgAt
        val retentionMs = retention.toLong() * 60_000L
        if (elapsedMs >= retentionMs) {
            runOnUiThread {
                dataExpiryTriggerState.value = dataExpiryTriggerState.value + 1
            }
        }
    }
}
