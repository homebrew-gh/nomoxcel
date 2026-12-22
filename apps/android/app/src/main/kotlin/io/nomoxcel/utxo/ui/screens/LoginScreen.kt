package io.nomoxcel.utxo.ui.screens

import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.activity.result.ActivityResult
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.NsecKeys

/**
 * Parses NIP-55 get_public_key result. Returns (pubkey, signerPackage) or (null, null).
 * Safe to call from activity result callback; never throws.
 */
fun parseAmberResult(result: ActivityResult): Pair<String?, String?> {
    return try {
        Log.d("AmberLogin", "parseAmberResult: resultCode=${result.resultCode}, hasData=${result.data != null}")
        if (result.resultCode != android.app.Activity.RESULT_OK) {
            Log.w("AmberLogin", "parseAmberResult: result not OK (code=${result.resultCode})")
            return Pair(null, null)
        }
        val data = result.data ?: return Pair(null, null)
        if (data.extras != null) {
            Log.d("AmberLogin", "parseAmberResult: extras keys=${data.extras?.keySet()}")
        }
        val pubkey = safeGetStringExtra(data, "result")
            ?: safeGetStringExtra(data, "pubkey")
            ?: safeGetStringExtra(data, "signature")
            ?: data.data?.getQueryParameter("result")
            ?: data.data?.getQueryParameter("pubkey")
            ?: ""
        val signerPkg = safeGetStringExtra(data, "package")
            ?: safeGetStringExtra(data, "signer_package")
            ?: data.data?.getQueryParameter("package")
            ?: ""
        val pk = pubkey.trim().take(128).takeIf { it.isNotBlank() }
        val pkg = signerPkg.trim().take(256).takeIf { it.isNotBlank() }
        Log.d("AmberLogin", "parseAmberResult: pk=${pk?.take(8)}..., pkg=$pkg")
        Pair(pk, pkg)
    } catch (e: Throwable) {
        Log.e("AmberLogin", "parseAmberResult: exception: ${e.message}")
        Pair(null, null)
    }
}

@Composable
fun LoginScreen(
    onLoginSuccess: () -> Unit,
    onNsecSubmit: (String) -> Boolean,
    onLaunchAmber: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    var nsec by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var passwordVisible by remember { mutableStateOf(false) }
    var generatedIdentity by remember { mutableStateOf<GeneratedIdentity?>(null) }
    var generatedSaveError by remember { mutableStateOf<String?>(null) }

    val isAmberInstalled = remember(context) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"))
        context.packageManager.queryIntentActivities(intent, 0).isNotEmpty()
    }

    generatedIdentity?.let { identity ->
        NewIdentityScreen(
            identity = identity,
            saveError = generatedSaveError,
            onBack = {
                generatedIdentity = null
                generatedSaveError = null
                error = null
            },
            onContinue = { nsecValue ->
                if (onNsecSubmit(nsecValue)) {
                    generatedIdentity = null
                    generatedSaveError = null
                    onLoginSuccess()
                } else {
                    generatedSaveError = "Could not save key"
                }
            },
            modifier = modifier,
        )
        return
    }

    Surface(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Text(
                text = "NoMoXcel",
                style = MaterialTheme.typography.headlineMedium,
                color = MaterialTheme.colorScheme.primary
            )
            Text(
                text = "Bitcoin UTXO & purchase tracker",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(modifier = Modifier.height(32.dp))

            if (isAmberInstalled) {
                Button(
                    onClick = {
                        error = null
                        onLaunchAmber()
                    },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("Log in with Amber")
                }
                Text(
                    text = "Use the Amber signer app (NIP-55). Your key stays in Amber.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(modifier = Modifier.height(24.dp))
                Text(
                    text = "Or paste your nsec",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(modifier = Modifier.height(8.dp))
            } else {
                Text(
                    text = "Install Amber from F-Droid to sign in with your Nostr key without pasting it here. Or paste your nsec below.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(modifier = Modifier.height(16.dp))
            }

            OutlinedTextField(
                value = nsec,
                onValueChange = {
                    nsec = it
                    error = null
                },
                label = { Text("Secret key (nsec1... or hex)") },
                placeholder = { Text("nsec1...") },
                singleLine = true,
                isError = error != null,
                supportingText = error?.let { { Text(it) } },
                visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(8.dp))

            OutlinedButton(
                onClick = {
                    val trimmed = nsec.trim()
                    if (trimmed.isBlank()) {
                        error = "Enter your nsec"
                        return@OutlinedButton
                    }
                    if (!isValidNsecFormat(trimmed)) {
                        error = "Invalid format. Use nsec1... or 64-character hex."
                        return@OutlinedButton
                    }
                    if (onNsecSubmit(trimmed)) {
                        nsec = ""
                        onLoginSuccess()
                    } else {
                        error = "Could not save key"
                    }
                },
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(if (isAmberInstalled) "Log in with nsec" else "Log in")
            }
            Spacer(modifier = Modifier.height(16.dp))
            Text(
                text = "Don't have a Nostr key? Create a private identity used only for NoMoXcel.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = {
                    error = null
                    try {
                        val keys = NsecKeys.generate()
                        val nsecValue = NsecKeys.secretToNsec(keys.secretKeyHex)
                            ?: return@OutlinedButton
                        val npubValue = NsecKeys.publicToNpub(keys.publicKeyHex)
                            ?: return@OutlinedButton
                        generatedIdentity = GeneratedIdentity(nsec = nsecValue, npub = npubValue)
                    } catch (_: Throwable) {
                        error = "Could not generate key"
                    }
                },
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("Create new identity")
            }
        }
    }
}

private data class GeneratedIdentity(
    val nsec: String,
    val npub: String,
)

@Composable
private fun NewIdentityScreen(
    identity: GeneratedIdentity,
    saveError: String?,
    onBack: () -> Unit,
    onContinue: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var savedConfirmed by remember { mutableStateOf(false) }

    Surface(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = "Your new identity",
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.primary
            )
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = "Save your secret key now. If you lose it, your encrypted data cannot be recovered.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "This key is generated on your device and never sent anywhere until you connect to your relay.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(24.dp))
            OutlinedTextField(
                value = identity.npub,
                onValueChange = {},
                readOnly = true,
                label = { Text("Public key (npub)") },
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(modifier = Modifier.height(12.dp))
            OutlinedTextField(
                value = identity.nsec,
                onValueChange = {},
                readOnly = true,
                label = { Text("Secret key (nsec)") },
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(modifier = Modifier.height(16.dp))
            saveError?.let { msg ->
                Text(
                    text = msg,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
                Spacer(modifier = Modifier.height(8.dp))
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Checkbox(
                    checked = savedConfirmed,
                    onCheckedChange = { savedConfirmed = it },
                )
                Text(
                    text = "I have saved my secret key in a secure place",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Spacer(modifier = Modifier.height(16.dp))
            Button(
                onClick = { onContinue(identity.nsec) },
                enabled = savedConfirmed,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Continue")
            }
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = onBack,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Back")
            }
        }
    }
}

private fun isValidNsecFormat(s: String): Boolean {
    return s.startsWith("nsec1", ignoreCase = true) ||
            (s.length == 64 && s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' })
}

/** Read string extra without throwing (e.g. if value is wrong type). */
private fun safeGetStringExtra(intent: Intent, key: String): String? = try {
    intent.getStringExtra(key)?.takeIf { it.isNotBlank() }
} catch (_: Throwable) {
    null
}
