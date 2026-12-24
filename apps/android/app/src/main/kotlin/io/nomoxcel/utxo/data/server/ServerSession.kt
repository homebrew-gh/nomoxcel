package io.nomoxcel.utxo.data.server

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import java.io.File

private const val TAG = "ServerSession"

@Serializable
data class Member(val user_id: String, val username: String = "", val display_name: String = "", val role: String = "")

@Serializable
data class Household(val slug: String, val title: String = "", val role: String = "")

/** Who is signed in, where, and in which household: everything needed to open the app without the server. */
@Serializable
data class Account(
    val address: String = "",
    val token: String? = null,
    val userId: String = "",
    val username: String = "",
    val displayName: String = "",
    val household: Household? = null,
    val members: List<Member> = emptyList(),
    /** The Nostr keys that sign in to this account, as npub1… */
    val npubs: List<String> = emptyList()
) {
    val signedIn get() = token != null
    /** The name to show for a user id, or null for someone who has left. */
    fun nameOf(id: String?): String? = members.firstOrNull { it.user_id == id }?.display_name
}

/** What the sign-in screen says when it didn't work. */
class SignInProblem(message: String) : Exception(message)

interface AccountShelf {
    fun read(): String?
    /** False when it couldn't be kept: the person then has to sign in again next time. */
    fun write(value: String): Boolean
}

/** Encrypted with a key that never leaves the phone's keystore. */
class EncryptedAccountShelf(context: Context) : AccountShelf {
    private val prefs: SharedPreferences? = open(context) ?: run {
        // The key was lost (a restore onto another phone does this). Start over: signing in again is all it takes.
        File(context.applicationInfo.dataDir, "shared_prefs/$NAME.xml").delete()
        open(context)
    }

    private fun open(context: Context): SharedPreferences? = runCatching {
        EncryptedSharedPreferences.create(
            context, NAME, MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV, EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        ).also { it.getString("account", null) }
    }.onFailure { Log.w(TAG, "The saved sign-in can't be read: ${it.javaClass.simpleName}") }.getOrNull()

    override fun read(): String? = prefs?.getString("account", null)
    override fun write(value: String): Boolean = prefs?.edit()?.putString("account", value)?.commit() ?: false

    private companion object { const val NAME = "nomoxcel_server_account" }
}

/** The server's address and the signed-in person. */
class ServerSession(private val shelf: AccountShelf, private val store: RecordStore, private val allowHttp: Boolean = false) {
    private val json = Json { ignoreUnknownKeys = true }
    private val state = MutableStateFlow(shelf.read()?.let { runCatching { json.decodeFromString(Account.serializer(), it) }.getOrNull() } ?: Account())
    val account: StateFlow<Account> = state

    private fun keep(a: Account) { state.value = a; shelf.write(json.encodeToString(Account.serializer(), a)) }

    /** The connection as the signed-in person, or null before an address is set. */
    fun http(): ServerHttp? = ServerHttp.parseAddress(state.value.address, allowHttp)?.let { url -> ServerHttp(url, { state.value.token }) }

    private fun connected() = http() ?: throw SignInProblem("Enter your server's address first.")

    /** Check that a NoMoXcel server answers at [typed], and use it from now on. */
    suspend fun useAddress(typed: String) {
        val url = ServerHttp.parseAddress(typed, allowHttp)
            ?: throw SignInProblem("That isn't an address NoMoXcel can use. It looks like https://your-server.local:12345")
        val http = ServerHttp(url, { null })
        val health = try {
            http.send("GET", "/health", null) as? JsonObject
        } catch (e: ApiError) {
            null
        }
        if (health?.str("app") != "nomoxcel") throw SignInProblem("Something answered at that address, but it isn't NoMoXcel. Copy the address from NoMoXcel's page in StartOS.")
        keep(state.value.copy(address = http.origin))
    }

    suspend fun signInWithPassword(username: String, password: String) {
        val body = buildJsonObject {
            put("username", JsonPrimitive(username.trim().lowercase()))
            put("password", JsonPrimitive(password))
            put("bearer", JsonPrimitive(true))
        }
        finish(explained("That username or password is not right.") { connected().asNobody().send("POST", "/auth/login", body) })
    }

    /** Sign in with a Nostr key, which stays in its signer. */
    suspend fun signInWithNostr(signer: NostrSigner) {
        val http = connected().asNobody()
        val challenge = (http.send("POST", "/auth/nostr/challenge", buildJsonObject { put("purpose", JsonPrimitive("sign_in")) }) as JsonObject).str("challenge")!!
        val tags = listOf(listOf("u", "${http.origin}/api/v1/auth/nostr/verify"), listOf("method", "POST"), listOf("challenge", challenge))
        val signed = signer.signEvent(NostrEvent.buildUnsignedJson(signer.pubkeyHex, 27235, "", tags)) ?: throw SignInProblem("The signer didn't sign. Try again and approve the request.")
        val answer = explained("The server didn't accept that signature. Check this phone's clock, then try again.") {
            http.send("POST", "/auth/nostr/verify", buildJsonObject {
                put("event", Json.parseToJsonElement(signed))
                put("bearer", JsonPrimitive(true))
            })
        }
        if ((answer as JsonObject).str("signup_ticket") != null) throw SignInProblem("This key is invited but has no account yet. Open NoMoXcel in a web browser once to make it.")
        finish(answer)
    }

    private suspend fun finish(answer: JsonElement) {
        val token = (answer as? JsonObject)?.str("token") ?: throw SignInProblem("The server didn't finish the sign-in. Try again.")
        val before = state.value
        state.value = before.copy(token = token)
        try {
            refresh()
        } catch (e: Exception) {
            state.value = before
            throw e
        }
    }

    /** Who this is and who else is in the household, as the server has it now. */
    suspend fun refresh() {
        val http = connected()
        val me = http.send("GET", "/me/profile", null) as JsonObject
        val households = (http.send("GET", "/households", null) as JsonObject).objects("households").map { json.decodeFromJsonElement(Household.serializer(), it) }
        val household = households.firstOrNull { it.slug == state.value.household?.slug } ?: households.firstOrNull()
        val members = household?.let { h -> (http.send("GET", "/households/${h.slug}/members", null) as JsonObject).objects("members").map { json.decodeFromJsonElement(Member.serializer(), it) } }.orEmpty()
        val npubs = (http.send("GET", "/me/nostr-keys", null) as JsonObject).objects("keys").mapNotNull { it.str("npub") }
        if (household != null) store.enter(me.str("id")!!, household.slug)
        keep(state.value.copy(userId = me.str("id")!!, username = me.str("username").orEmpty(), displayName = me.str("display_name").orEmpty(), household = household, members = members, npubs = npubs))
    }

    /** The server no longer knows this sign-in. What's on the phone stays, for the same person to sign in to. */
    fun expired() { keep(state.value.copy(token = null)) }

    suspend fun signOut() {
        runCatching { http()?.send("POST", "/auth/logout", null) }
        store.clear()
        keep(Account(address = state.value.address))
    }

    private fun ServerHttp.asNobody() = ServerHttp(address, { null })

    private suspend fun explained(rejected: String, work: suspend () -> JsonElement): JsonElement = try {
        work()
    } catch (e: ApiError) {
        throw SignInProblem(
            when (e.status) {
                401 -> rejected
                403 -> "This key has no account here. Sign in with the key your account was made for, or ask for an invitation."
                429 -> "Too many tries. Wait a minute, then try again."
                else -> "The server said no (${e.code.ifEmpty { e.status.toString() }})."
            }
        )
    }
}

/** Why the server couldn't be reached, for a person. */
fun Unreachable.explain(): String = when (reason) {
    Unreachable.Reason.UNTRUSTED_CERTIFICATE -> "This phone doesn't trust your server's certificate yet."
    Unreachable.Reason.WRONG_NAME -> "Your server's certificate isn't for this address. Use one of the addresses StartOS lists for NoMoXcel."
    Unreachable.Reason.NOT_FOUND -> "This phone can't find that address. A .local address works only on your home network; try your server's IP address or your VPN."
    Unreachable.Reason.OFFLINE -> "Your server didn't answer. Check that this phone is on your home network or VPN and that NoMoXcel is running."
}
