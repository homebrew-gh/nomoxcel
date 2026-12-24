package io.nomoxcel.utxo.ui.screens

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.ActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.server.AmberSigner
import io.nomoxcel.utxo.data.server.ApiError
import io.nomoxcel.utxo.data.server.NostrSigner
import io.nomoxcel.utxo.data.server.RemoteSigner
import io.nomoxcel.utxo.data.server.RemoteSignerException
import io.nomoxcel.utxo.data.server.ServerSession
import io.nomoxcel.utxo.data.server.SignInProblem
import io.nomoxcel.utxo.data.server.Syncer
import io.nomoxcel.utxo.data.server.Unreachable
import io.nomoxcel.utxo.data.server.amberPubkeyToHex
import io.nomoxcel.utxo.data.server.explain
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val TRUST_GUIDE = "https://docs.start9.com/start-os/trust-ca.html"

data class SignInState(
    val busy: Boolean = false,
    val problem: String? = null,
    /** The phone has to be told to trust the server's certificate first. */
    val untrusted: Boolean = false,
    /** True while the address is being entered or changed. */
    val askAddress: Boolean = false,
    /** A page the remote signer wants approval on. */
    val approve: String? = null,
)

/** Signing in, which goes on while a signer app is in front of this one. */
class SignIn(private val session: ServerSession, private val syncer: Syncer, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(SignInState(askAddress = session.account.value.address.isEmpty()))
    val state: StateFlow<SignInState> = _state
    val account = session.account

    fun changeAddress() = _state.update { SignInState(askAddress = true) }
    fun useAddress(typed: String) = run {
        session.useAddress(typed)
        _state.update { SignInState() }
    }
    fun withPassword(username: String, password: String) = run { session.signInWithPassword(username, password); syncer.request() }
    fun withSigner(signer: NostrSigner) = run { session.signInWithNostr(signer); syncer.request() }
    fun withLink(link: String) = run {
        RemoteSigner.use(link, { page -> _state.update { it.copy(approve = page) } }) { session.signInWithNostr(it) }
        syncer.request()
    }
    fun failed(problem: String) = _state.update { it.copy(problem = problem) }
    fun checkAgain() = run { session.refresh() }
    fun signOut() = run { session.signOut() }

    private fun run(work: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, problem = null, untrusted = false, approve = null) }
        scope.launch {
            try {
                work()
            } catch (e: Unreachable) {
                _state.update { it.copy(problem = e.explain(), untrusted = e.reason == Unreachable.Reason.UNTRUSTED_CERTIFICATE) }
            } catch (e: SignInProblem) {
                failed(e.message.orEmpty())
            } catch (e: RemoteSignerException) {
                failed(e.message.orEmpty())
            } catch (e: ApiError) {
                failed("Your server had a problem (${e.code.ifEmpty { e.status.toString() }}). Try again.")
            } finally {
                _state.update { it.copy(busy = false, approve = null) }
            }
        }
    }
}

/** Everything before the app itself: the server's address, trusting its certificate, and who this is. */
@Composable
fun SignInScreen(signIn: SignIn, waiting: Int, modifier: Modifier = Modifier) {
    val state by signIn.state.collectAsState()
    val account by signIn.account.collectAsState()
    Column(
        modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text("NoMoXcel", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary)
        if (waiting > 0) {
            Note("$waiting change${if (waiting == 1) "" else "s"} on this phone still need${if (waiting == 1) "s" else ""} to reach your server. Sign in as the same person to send ${if (waiting == 1) "it" else "them"}.")
        }
        when {
            account.signedIn -> NoHousehold(state, account.address, signIn)
            state.askAddress -> AddressStep(state, account.address, signIn::useAddress)
            else -> SignInStep(state, account.address, signIn)
        }
    }
}

@Composable
private fun AddressStep(state: SignInState, current: String, onUse: (String) -> Unit) {
    var address by rememberSaveable { mutableStateOf(current) }
    Lead("Where is your NoMoXcel server? In StartOS, open NoMoXcel and copy one of its Web UI addresses. Any of them works.")
    Field(address, { address = it }, "Server address", "https://your-server.local:12345", KeyboardType.Uri)
    Outcome(state)
    if (state.untrusted) TrustSteps()
    Go(if (state.untrusted) "Try again" else "Continue", state, address.isNotBlank()) { onUse(address) }
}

/** Android 13 and later name the menus this way; older versions differ a little. */
@Composable
private fun TrustSteps() {
    val context = LocalContext.current
    val links = LocalUriHandler.current
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Trust your server's certificate", style = MaterialTheme.typography.titleMedium)
            listOf(
                "Get your server's Root CA file onto this phone. Start9's guide shows where to download it.",
                "In this phone's Settings, open Security & privacy, then More security & privacy (or More security settings), then Encryption & credentials.",
                "Tap Install a certificate, then CA certificate, then Install anyway, and pick the file.",
                "Come back here and try again."
            ).forEachIndexed { i, step -> Text("${i + 1}. $step", style = MaterialTheme.typography.bodyMedium) }
            Text("Android will warn that the certificate's owner could watch your traffic. The owner here is your own server.", style = MaterialTheme.typography.bodySmall)
            OutlinedButton(onClick = { runCatching { links.openUri(TRUST_GUIDE) } }, modifier = Modifier.fillMaxWidth()) { Text("Open Start9's guide") }
            OutlinedButton(
                onClick = { runCatching { context.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) } },
                modifier = Modifier.fillMaxWidth()
            ) { Text("Open security settings") }
        }
    }
}

@Composable
private fun SignInStep(state: SignInState, address: String, signIn: SignIn) {
    val context = LocalContext.current
    val links = LocalUriHandler.current
    var link by remember { mutableStateOf("") }
    var username by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val amber = rememberAmber(signIn)
    val installed = remember { context.packageManager.queryIntentActivities(signerIntent(), 0).isNotEmpty() }

    Text(address, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    TextButton(onClick = signIn::changeAddress, enabled = !state.busy) { Text("Change address") }
    Outcome(state)
    if (state.untrusted) TrustSteps()

    Text("With your Nostr key", style = MaterialTheme.typography.titleMedium, modifier = Modifier.fillMaxWidth())
    if (installed) Go("Sign in with Amber", state, true, amber)
    Field(link, { link = it }, if (installed) "Or a signer link" else "Signer link", "bunker://", KeyboardType.Uri)
    state.approve?.takeIf { it.startsWith("https://") }?.let { page ->
        Note("The signer wants you to approve this first.")
        OutlinedButton(onClick = { runCatching { links.openUri(page) } }, modifier = Modifier.fillMaxWidth()) { Text("Open its page") }
    }
    OutlinedButton(onClick = { signIn.withLink(link) }, enabled = link.isNotBlank() && !state.busy, modifier = Modifier.fillMaxWidth()) { Text("Sign in with signer link") }

    HorizontalDivider()
    Text("With a password", style = MaterialTheme.typography.titleMedium, modifier = Modifier.fillMaxWidth())
    val go = { if (username.isNotBlank() && password.isNotEmpty()) signIn.withPassword(username, password) }
    Field(username, { username = it }, "Username", "", KeyboardType.Text)
    OutlinedTextField(
        value = password,
        onValueChange = { password = it },
        label = { Text("Password") },
        singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
        keyboardActions = KeyboardActions(onGo = { go() }),
        modifier = Modifier.fillMaxWidth()
    )
    Go("Sign in", state, username.isNotBlank() && password.isNotEmpty(), go)
}

private fun signerIntent() = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"))

/** Asks Amber (NIP-55) who the person is, then has it sign the sign-in. The key stays in Amber. */
@Composable
private fun rememberAmber(signIn: SignIn): () -> Unit {
    val context = LocalContext.current
    var signer by remember { mutableStateOf<AmberSigner?>(null) }
    val sign = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { signer?.onSignResult(it) }
    val who = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val (key, named) = parseAmberResult(result)
        val app = named ?: context.packageManager.queryIntentActivities(signerIntent(), 0).firstOrNull()?.activityInfo?.packageName
        if (key == null || app == null) signIn.failed("Amber didn't share your public key. Try again and approve the request.")
        else {
            val amber = AmberSigner(context.applicationContext, amberPubkeyToHex(key), app).apply { setLaunchSign(sign::launch) }
            signer = amber
            signIn.withSigner(amber)
        }
    }
    return {
        val ask = signerIntent().putExtra("type", "get_public_key").putExtra("permissions", """[{"type":"sign_event","kind":27235}]""")
        runCatching { who.launch(ask) }.onFailure { signIn.failed("Amber couldn't be opened.") }
    }
}

/** The public key and app name in Amber's answer, or nulls. */
private fun parseAmberResult(result: ActivityResult): Pair<String?, String?> {
    val data = result.data?.takeIf { result.resultCode == Activity.RESULT_OK } ?: return null to null
    fun read(vararg names: String) = names.firstNotNullOfOrNull { n ->
        (runCatching { data.getStringExtra(n) }.getOrNull() ?: runCatching { data.data?.getQueryParameter(n) }.getOrNull())?.trim()?.takeIf { it.isNotEmpty() }
    }
    return read("result", "pubkey", "signature") to read("package", "signer_package")
}

@Composable
private fun NoHousehold(state: SignInState, address: String, signIn: SignIn) {
    val links = LocalUriHandler.current
    Lead("You're signed in, but this account has no records to open yet. Finish setting it up in NoMoXcel's web app.")
    Outcome(state)
    OutlinedButton(onClick = { runCatching { links.openUri(address) } }, modifier = Modifier.fillMaxWidth()) { Text("Open the web app") }
    Go("Check again", state, true, signIn::checkAgain)
    TextButton(onClick = signIn::signOut, enabled = !state.busy) { Text("Sign out") }
}

@Composable
private fun Field(value: String, onChange: (String) -> Unit, label: String, example: String, type: KeyboardType) = OutlinedTextField(
    value = value,
    onValueChange = onChange,
    label = { Text(label) },
    placeholder = { Text(example) },
    singleLine = true,
    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = type),
    modifier = Modifier.fillMaxWidth()
)

@Composable
private fun Lead(text: String) = Text(text, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)

@Composable
private fun Note(text: String) = Card(Modifier.fillMaxWidth()) { Text(text, Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium) }

@Composable
private fun Outcome(state: SignInState) {
    if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    state.problem?.let {
        Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
            Text(it, Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onErrorContainer)
        }
    }
}

@Composable
private fun Go(label: String, state: SignInState, enabled: Boolean, onClick: () -> Unit) =
    Button(onClick = onClick, enabled = enabled && !state.busy, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(label) }
