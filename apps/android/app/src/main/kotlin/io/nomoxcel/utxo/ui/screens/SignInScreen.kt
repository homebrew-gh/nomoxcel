package io.nomoxcel.utxo.ui.screens

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.BackHandler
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
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import io.nomoxcel.utxo.data.server.AddressCode
import io.nomoxcel.utxo.data.server.AmberSigner
import io.nomoxcel.utxo.data.server.ApiError
import io.nomoxcel.utxo.data.server.NostrSigner
import io.nomoxcel.utxo.data.server.OtherPersonsChanges
import io.nomoxcel.utxo.data.server.RemoteSigner
import io.nomoxcel.utxo.data.server.RemoteSignerException
import io.nomoxcel.utxo.data.server.ServerSession
import io.nomoxcel.utxo.data.server.SignInProblem
import io.nomoxcel.utxo.data.server.Syncer
import io.nomoxcel.utxo.data.server.Unreachable
import io.nomoxcel.utxo.data.server.WIREGUARD
import io.nomoxcel.utxo.data.server.amberPubkeyToHex
import io.nomoxcel.utxo.data.server.explain
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val TRUST_GUIDE = "https://scrappletown.com/start9/#root-ca"
private const val SETUP_GUIDE = "https://scrappletown.com/get-started/"

/** Finding the server. [SIGN_IN] is where it ends. */
enum class Step { WELCOME, FIND, TYPE, SCAN, CONNECT, SIGN_IN }

data class SignInState(
    val step: Step = Step.SIGN_IN,
    /** The address that is asked about in [Step.CONNECT]. */
    val address: String = "",
    val busy: Boolean = false,
    val problem: String? = null,
    /** The phone has to be told to trust the server's certificate first. */
    val untrusted: Boolean = false,
    /** A page the remote signer wants approval on. */
    val approve: String? = null,
    /** Someone else's unsent changes are in the way of this sign-in. */
    val others: OtherPersonsChanges? = null,
    /** The address is being changed from Settings, by someone who is signed in until the new one answers. */
    val changing: Boolean = false,
)

/** Signing in, which goes on while a signer app is in front of this one. */
class SignIn(private val session: ServerSession, private val syncer: Syncer, private val scope: CoroutineScope) {
    val account = session.account
    private val _state = MutableStateFlow(
        account.value.let {
            when {
                it.address.isNotEmpty() -> SignInState()
                // Setup goes on where it stopped, for example at installing the certificate.
                it.trying.isNotEmpty() -> SignInState(Step.CONNECT, it.trying)
                else -> SignInState(Step.WELCOME)
            }
        }
    )
    val state: StateFlow<SignInState> = _state

    fun go(step: Step) = _state.update { SignInState(step, it.address, changing = it.changing) }
    fun changeAddress() = _state.update { SignInState(Step.FIND, changing = account.value.signedIn) }
    fun keepAddress() = _state.update { SignInState() }

    /** The code is only looked at here. Nothing is sent before the person has agreed to the address. */
    fun scanned(code: String) = when (val read = AddressCode.read(code)) {
        is AddressCode.Address -> _state.update { SignInState(Step.CONNECT, read.url.toString().trimEnd('/'), changing = it.changing) }
        AddressCode.WireGuard -> notFound(WIREGUARD)
        AddressCode.Other -> notFound("That code isn't a server address. In StartOS, open NoMoXcel, choose Interfaces and click QR.")
    }
    private fun notFound(problem: String) = _state.update { SignInState(Step.FIND, problem = problem, changing = it.changing) }

    fun typed(address: String) = try {
        val read = session.readAddress(address)
        _state.update { SignInState(Step.CONNECT, read, changing = it.changing) }
    } catch (e: SignInProblem) {
        failed(e.message.orEmpty())
    }

    fun connect() = run {
        val old = session.leaving()
        session.useAddress(_state.value.address)
        _state.update { SignInState() }
        // The old sign-in isn't used again. It ends by itself if it can't be reached now.
        if (old != null && !account.value.signedIn) scope.launch { runCatching { old.send("POST", "/auth/logout", null) } }
        syncer.request()
    }
    fun withPassword(username: String, password: String) = run { session.signInWithPassword(username, password); syncer.request() }
    fun withSigner(signer: NostrSigner) = run { session.signInWithNostr(signer); syncer.request() }
    fun withLink(link: String) = run {
        RemoteSigner.use(link, { page -> _state.update { it.copy(approve = page) } }) { session.signInWithNostr(it) }
        syncer.request()
    }
    fun answerOthers(goOn: Boolean) {
        val asked = _state.value.others ?: return
        _state.update { it.copy(others = null) }
        run { if (goOn) { session.signInAnyway(asked); syncer.request() } else session.decline(asked) }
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
            } catch (e: OtherPersonsChanges) {
                _state.update { it.copy(others = e) }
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

/** Everything before the app itself: finding the server, trusting its certificate, and who this is. */
@Composable
fun SignInScreen(signIn: SignIn, waiting: Int, modifier: Modifier = Modifier) {
    val state by signIn.state.collectAsState()
    val account by signIn.account.collectAsState()
    if (state.step == Step.SCAN) {
        ScanScreen(
            onCode = signIn::scanned,
            onFailed = { signIn.go(Step.TYPE); signIn.failed("The camera can't be used, so type the address.") },
            onType = { signIn.go(Step.TYPE) },
            onBack = { signIn.go(Step.FIND) }
        )
        return
    }
    state.others?.let { asked ->
        AlertDialog(
            onDismissRequest = { signIn.answerOthers(false) },
            title = { Text("Drop someone else's changes?") },
            text = { Text("This phone holds ${changes(asked.count)} by another person that never reached the server. Signing in as you removes ${if (asked.count == 1) "it" else "them"} for good. To keep ${if (asked.count == 1) "it" else "them"}, let that person sign in here first.") },
            confirmButton = { TextButton(onClick = { signIn.answerOthers(true) }) { Text("Drop and sign in", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { signIn.answerOthers(false) }) { Text("Cancel") } }
        )
    }
    val back: (() -> Unit)? = when (state.step) {
        Step.TYPE, Step.CONNECT -> { { signIn.go(Step.FIND) } }
        Step.FIND -> if (account.address.isEmpty()) { { signIn.go(Step.WELCOME) } } else signIn::keepAddress
        else -> null
    }
    BackHandler(back != null) { back?.invoke() }
    Column(
        modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text("NoMoXcel", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary)
        if (waiting > 0 && !state.changing) {
            Note("${changes(waiting).replaceFirstChar(Char::uppercase)} on this phone still need${if (waiting == 1) "s" else ""} to reach your server. Sign in as the same person to send ${if (waiting == 1) "it" else "them"}.")
        }
        when (state.step) {
            Step.WELCOME -> WelcomeStep(signIn)
            Step.FIND -> FindStep(state, signIn)
            Step.TYPE -> TypeStep(state, account.address, signIn::typed)
            Step.CONNECT -> ConnectStep(state, signIn)
            else -> if (account.signedIn) NoHousehold(state, account.address, signIn) else SignInStep(state, account.address, signIn)
        }
        if (back != null) TextButton(onClick = back, enabled = !state.busy) { Text(if (state.step == Step.FIND && account.address.isNotEmpty()) "Cancel" else "Back") }
    }
}

private fun changes(n: Int) = if (n == 1) "1 change" else "$n changes"

@Composable
private fun WelcomeStep(signIn: SignIn) {
    val links = LocalUriHandler.current
    Lead("What you paid for your bitcoin, coin by coin, on a server you own.")
    Lead("NoMoXcel keeps your records on a server you own, so set that up first.")
    Button(onClick = { signIn.go(Step.FIND) }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("My server is ready") }
    OutlinedButton(onClick = { runCatching { links.openUri(SETUP_GUIDE) } }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Show me how") }
}

@Composable
private fun FindStep(state: SignInState, signIn: SignIn) {
    val context = LocalContext.current
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed -> signIn.go(if (allowed) Step.SCAN else Step.TYPE) }
    Title("Find your server")
    Lead("In StartOS, open NoMoXcel, choose Interfaces and click QR next to the address.")
    Outcome(state)
    Go("Scan the code", state, true) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) signIn.go(Step.SCAN)
        else ask.launch(Manifest.permission.CAMERA)
    }
    OutlinedButton(onClick = { signIn.go(Step.TYPE) }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Type the address instead") }
}

@Composable
private fun TypeStep(state: SignInState, current: String, onUse: (String) -> Unit) {
    var address by rememberSaveable { mutableStateOf(current) }
    Title("Type the address")
    Lead("In StartOS, open NoMoXcel and choose Interfaces. Use an address that begins with https://.")
    Field(address, { address = it }, "Server address", "https://your-server.local:12345", KeyboardType.Uri)
    Outcome(state)
    Go("Continue", state, address.isNotBlank()) { onUse(address) }
}

@Composable
private fun ConnectStep(state: SignInState, signIn: SignIn) {
    Title("Connect to ${state.address}?")
    Outcome(state)
    if (state.untrusted) TrustSteps()
    Go(if (state.problem != null) "Try again" else "Connect", state, true, signIn::connect)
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
                "Get your server's Root CA file onto this phone. The guide shows where to download it.",
                "In this phone's Settings, open Security & privacy, then More security & privacy (or More security settings), then Encryption & credentials.",
                "Tap Install a certificate, then CA certificate, then Install anyway, and pick the file.",
                "Come back here and try again."
            ).forEachIndexed { i, step -> Text("${i + 1}. $step", style = MaterialTheme.typography.bodyMedium) }
            Text("Android will warn that the certificate's owner could watch your traffic. The owner here is your own server.", style = MaterialTheme.typography.bodySmall)
            OutlinedButton(onClick = { runCatching { links.openUri(TRUST_GUIDE) } }, modifier = Modifier.fillMaxWidth()) { Text("Open the guide") }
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
    var withKey by rememberSaveable { mutableStateOf(false) }
    val amber = rememberAmber(signIn)
    val installed = remember { context.packageManager.queryIntentActivities(signerIntent(), 0).isNotEmpty() }

    Title("Sign in")
    Lead("Use the username and password you saved when you set up NoMoXcel.")
    Outcome(state)
    if (state.untrusted) TrustSteps()
    val go = { if (username.isNotBlank() && password.isNotEmpty()) signIn.withPassword(username, password) }
    // The marks tell a password manager which field is which.
    Field(username, { username = it }, "Username", "", KeyboardType.Text, Modifier.semantics { contentType = ContentType.Username })
    OutlinedTextField(
        value = password,
        onValueChange = { password = it },
        label = { Text("Password") },
        singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
        keyboardActions = KeyboardActions(onGo = { go() }),
        modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.Password }
    )
    Go("Sign in", state, username.isNotBlank() && password.isNotEmpty(), go)

    HorizontalDivider()
    TextButton(onClick = { withKey = !withKey }) { Text("Use a Nostr key instead") }
    if (withKey) {
        if (installed) OutlinedButton(onClick = amber, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) { Text("Sign in with Amber") }
        Field(link, { link = it }, if (installed) "Or a signer link" else "Signer link", "bunker://", KeyboardType.Uri)
        state.approve?.takeIf { it.startsWith("https://") }?.let { page ->
            Note("The signer wants you to approve this first.")
            OutlinedButton(onClick = { runCatching { links.openUri(page) } }, modifier = Modifier.fillMaxWidth()) { Text("Open its page") }
        }
        OutlinedButton(onClick = { signIn.withLink(link) }, enabled = link.isNotBlank() && !state.busy, modifier = Modifier.fillMaxWidth()) { Text("Sign in with signer link") }
    }
    HorizontalDivider()
    Text(address, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    TextButton(onClick = signIn::changeAddress, enabled = !state.busy) { Text("Change address") }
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
private fun Field(value: String, onChange: (String) -> Unit, label: String, example: String, type: KeyboardType, modifier: Modifier = Modifier) = OutlinedTextField(
    value = value,
    onValueChange = onChange,
    label = { Text(label) },
    placeholder = { Text(example) },
    singleLine = true,
    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = type),
    modifier = modifier.fillMaxWidth()
)

@Composable
private fun Title(text: String) = Text(text, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)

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
