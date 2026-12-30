package io.nomoxcel.utxo

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import io.nomoxcel.utxo.data.SecurePrefs
import io.nomoxcel.utxo.data.getThemeMode
import io.nomoxcel.utxo.data.setThemeMode
import io.nomoxcel.utxo.ui.MainAppScaffold
import io.nomoxcel.utxo.ui.screens.PinLockScreen
import io.nomoxcel.utxo.ui.screens.SignIn
import io.nomoxcel.utxo.ui.screens.SignInScreen
import io.nomoxcel.utxo.ui.theme.NomoxcelUtxoTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val parts by lazy { (applicationContext as NomoxcelApplication).parts }
    private val needsPinUnlockState = mutableStateOf(false)
    private val inMainAppState = mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        )
        val prefs = parts.prefs
        needsPinUnlockState.value = prefs.isPinLockEnabled()

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) {
                    parts.prices.refresh()
                    delay(60_000)
                }
            }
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
                    val account by parts.session.account.collectAsState()
                    val opened by parts.syncer.opened.collectAsState()
                    val ledger by parts.store.ledger.collectAsState()
                    val inside = account.signedIn && account.household != null
                    SideEffect { inMainAppState.value = inside }
                    // The first price after signing in shouldn't wait for the next minute.
                    LaunchedEffect(inside) { if (inside) parts.prices.refresh() }
                    val signIn = remember { SignIn(parts.session, parts.syncer, parts.scope) }
                    val signingIn by signIn.state.collectAsState()
                    when {
                        !inside -> SignInScreen(signIn, waiting = ledger.edits.size)
                        // The state is read first, so that this screen follows it even when the PIN is set later.
                        needsPinUnlockState.value && prefs.isPinLockEnabled() -> PinLockScreen(
                            onUnlocked = { needsPinUnlockState.value = false },
                            onVerifyPin = { pin -> prefs.verifyPin(pin) }
                        )
                        signingIn.changing -> SignInScreen(signIn, waiting = ledger.edits.size)
                        opened -> MainAppScaffold(
                            parts = parts,
                            themeMode = themeMode,
                            onThemeModeChange = { setThemeMode(context, it); themeMode = it },
                            onChangeAddress = signIn::changeAddress,
                        )
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        forgetIfAwayTooLong()
        parts.syncer.visible(true)
    }

    override fun onStop() {
        parts.syncer.visible(false)
        super.onStop()
    }

    override fun onPause() {
        super.onPause()
        if (inMainAppState.value) {
            // Written even when the PIN lock is off, because it has to outlive the process.
            parts.prefs.setBackgroundedAtMillis(System.currentTimeMillis())
            if (parts.prefs.isPinLockEnabled()) needsPinUnlockState.value = true
        }
    }

    /** Someone who chose not to keep the records on this phone has them removed after that long away. */
    private fun forgetIfAwayTooLong() {
        val prefs = parts.prefs
        val left = prefs.getBackgroundedAtMillis()
        if (left <= 0L) return
        prefs.clearBackgroundedAtMillis()
        val minutes = prefs.getDataRetentionMinutes()
        if (minutes == SecurePrefs.DATA_RETENTION_NEVER || System.currentTimeMillis() - left < minutes * 60_000L) return
        parts.scope.launch { parts.store.forget(); parts.syncer.request() }
    }
}
