package io.nomoxcel.utxo.data.server

import fr.acinq.secp256k1.Secp256k1
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.Closeable
import java.net.URI
import java.net.URLDecoder
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

class RemoteSignerException(message: String) : Exception(message)

/**
 * A signer elsewhere, reached over a relay by its `bunker://` link (NIP-46), for one sign-in. Only
 * the sign-in request goes over that relay, encrypted to the signer.
 */
class RemoteSigner private constructor(private val remote: String, private val secret: String, private val onApprove: (String) -> Unit) : NostrSigner, Closeable {
    private val key = ByteArray(32).also { bytes -> do SecureRandom().nextBytes(bytes) while (!Secp256k1.get().secKeyVerify(bytes)) }
    private val shared = Nip44.conversationKey(key, remote.hexToByteArray())
    private val me = NostrEvent.pubkeyOf(key)
    private val client = OkHttpClient()
    private val sockets = mutableListOf<WebSocket>()
    private val asked = ConcurrentHashMap<String, CompletableDeferred<String>>()
    private val open = CompletableDeferred<Unit>()

    override var pubkeyHex: String = ""
        private set

    private suspend fun start(relays: List<String>) {
        val left = AtomicInteger(relays.size)
        for (relay in relays) {
            val request = runCatching { Request.Builder().url(relay).build() }.getOrElse { throw RemoteSignerException(BAD_LINK) }
            sockets += client.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    val filter = buildJsonObject {
                        put("kinds", buildJsonArray { add(JsonPrimitive(KIND)) })
                        put("#p", buildJsonArray { add(JsonPrimitive(me)) })
                        put("since", System.currentTimeMillis() / 1000 - 60)
                    }
                    webSocket.send(JsonArray(listOf(JsonPrimitive("REQ"), JsonPrimitive("signer"), filter)).toString())
                    open.complete(Unit)
                }

                override fun onMessage(webSocket: WebSocket, text: String) { runCatching { hear(text) } }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (left.decrementAndGet() == 0) {
                        val lost = RemoteSignerException("The signer's relay can't be reached.")
                        open.completeExceptionally(lost)
                        asked.values.forEach { it.completeExceptionally(lost) }
                    }
                }
            })
        }
        waiting { open.await() }
        ask("connect", remote, secret, "sign_event:27235")
        pubkeyHex = ask("get_public_key").also { if (!KEY.matches(it)) throw RemoteSignerException("The signer's answer made no sense.") }
    }

    private fun hear(text: String) {
        val message = Json.parseToJsonElement(text).jsonArray
        if (message[0].jsonPrimitive.content != "EVENT") return
        val event = message[2].jsonObject
        if (event["pubkey"]?.jsonPrimitive?.content != remote) return
        // Only the signer could have encrypted this to us.
        val answer = Json.parseToJsonElement(Nip44.decrypt(event.getValue("content").jsonPrimitive.content, shared)).jsonObject
        val reply = asked[answer["id"]?.jsonPrimitive?.content] ?: return
        val result = answer["result"]?.jsonPrimitive?.contentOrNull
        val error = answer["error"]?.jsonPrimitive?.contentOrNull
        when {
            result == "auth_url" && error != null -> onApprove(error)
            !error.isNullOrBlank() -> reply.completeExceptionally(RemoteSignerException("The signer answered: ${error.take(200)}"))
            else -> reply.complete(result.orEmpty())
        }
    }

    private suspend fun ask(method: String, vararg params: String): String {
        val id = UUID.randomUUID().toString()
        val reply = CompletableDeferred<String>().also { asked[id] = it }
        val request = buildJsonObject {
            put("id", id)
            put("method", method)
            put("params", buildJsonArray { params.forEach { add(JsonPrimitive(it)) } })
        }
        val event = NostrEvent.create(key, KIND, Nip44.encrypt(request.toString(), shared), listOf(listOf("p", remote)))
        val text = JsonArray(listOf(JsonPrimitive("EVENT"), JSON.encodeToJsonElement(NostrEvent.serializer(), event))).toString()
        sockets.forEach { it.send(text) }
        return waiting { reply.await() }
    }

    private suspend fun <T> waiting(work: suspend () -> T): T = try {
        withTimeout(60_000) { work() }
    } catch (e: TimeoutCancellationException) {
        throw RemoteSignerException("The signer didn't answer. Open it, check that it's online, and try again.")
    }

    override suspend fun signEvent(unsignedEventJson: String): String = ask("sign_event", unsignedEventJson)

    override fun close() {
        sockets.forEach { it.cancel() }
        client.dispatcher.executorService.shutdown()
    }

    companion object {
        private const val KIND = 24133
        private const val BAD_LINK = "That isn't a signer link. It starts with bunker://"
        private val KEY = Regex("^[0-9a-f]{64}$")
        private val JSON = Json { encodeDefaults = true }

        /** [onApprove] is given a page to open when the signer wants to be asked there first. */
        suspend fun <T> use(link: String, onApprove: (String) -> Unit, work: suspend (NostrSigner) -> T): T {
            val uri = runCatching { URI(link.trim()) }.getOrNull()?.takeIf { it.scheme == "bunker" } ?: throw RemoteSignerException(BAD_LINK)
            val remote = uri.rawAuthority?.lowercase()?.takeIf { KEY.matches(it) } ?: throw RemoteSignerException(BAD_LINK)
            val query = uri.rawQuery.orEmpty().split('&').map { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8") }
            val relays = query.filter { it.first == "relay" && it.second.startsWith("wss://") }.map { it.second }
            if (relays.isEmpty()) throw RemoteSignerException("That signer link has no relay this app can use. It needs one that starts with wss://")
            // Making it fails when the link's key isn't a real one.
            val signer = runCatching { RemoteSigner(remote, query.firstOrNull { it.first == "secret" }?.second.orEmpty(), onApprove) }.getOrElse { throw RemoteSignerException(BAD_LINK) }
            return signer.use { it.start(relays); work(it) }
        }
    }
}
