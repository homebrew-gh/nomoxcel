package io.nomoxcel.utxo.data.sync

import io.nomoxcel.utxo.data.NostrSigner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.Timer
import java.util.TimerTask
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume

private val json = Json { ignoreUnknownKeys = true }

/**
 * Handles NIP-42 AUTH before sending the app-data EVENT. Implementations may be synchronous (nsec)
 * or post async work (Amber signer).
 */
internal fun interface RelayAuthResponder {
    fun onAuthChallenge(
        webSocket: WebSocket,
        relayWsUrl: String,
        challenge: String,
        sendAppDataEventIfNeeded: (WebSocket) -> Unit,
    )
}

/**
 * Sends a pre-signed kind 30078 JSON object to the relay and waits for OK (or timeout).
 * Shared by live publish and the durable outbox (Phase 2).
 */
internal suspend fun sendSignedKind30078Event(
    client: OkHttpClient,
    relayUrl: String,
    signedAppDataEventJson: String,
    authResponder: RelayAuthResponder,
): Result<Unit> = suspendCancellableCoroutine { cont ->
    val eventId = runCatching {
        json.parseToJsonElement(signedAppDataEventJson).jsonObject["id"]?.jsonPrimitive?.content
    }.getOrNull()
    if (eventId.isNullOrBlank()) {
        cont.resume(Result.failure(IllegalArgumentException("signed event missing id")))
        return@suspendCancellableCoroutine
    }
    val wsUrl = relayUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://")
    val request = Request.Builder().url(wsUrl).build()
    val done = AtomicReference(false)
    val wsRef = AtomicReference<WebSocket>(null)
    val eventSent = AtomicReference(false)
    val authReceived = AtomicReference(false)
    // Single daemon Timer powers both the "no AUTH" fallback and the hard publish timeout.
    // It is cancelled in [finish] and on continuation cancellation so we never leak the
    // background thread when either OK arrives early or the request is aborted.
    val timer = Timer("Kind30078Publish-timeout", true)
    fun sendEventIfNeeded(webSocket: WebSocket) {
        if (eventSent.compareAndSet(false, true)) {
            webSocket.send("""["EVENT",$signedAppDataEventJson]""")
        }
    }
    fun finish(success: Boolean, error: String? = null) {
        if (!done.compareAndSet(false, true)) return
        timer.cancel()
        wsRef.getAndSet(null)?.close(1000, null)
        if (success) cont.resume(Result.success(Unit))
        else cont.resume(Result.failure(Exception(error ?: "Relay rejected event")))
    }
    val listener = object : WebSocketListener() {
        override fun onMessage(webSocket: WebSocket, text: String) {
            try {
                val arr = json.parseToJsonElement(text).jsonArray
                if (arr.size < 2) return
                when (arr[0].jsonPrimitive.content) {
                    "AUTH" -> {
                        authReceived.set(true)
                        val challenge = arr[1].jsonPrimitive.content
                        authResponder.onAuthChallenge(webSocket, wsUrl, challenge, ::sendEventIfNeeded)
                    }
                    "OK" -> {
                        if (arr.size >= 2 && arr[1].jsonPrimitive.content == eventId) {
                            val accepted = arr.getOrNull(2)?.jsonPrimitive?.content == "true"
                            val msg = arr.getOrNull(3)?.jsonPrimitive?.content
                            finish(accepted, if (accepted) null else msg)
                        }
                    }
                }
            } catch (_: Throwable) { }
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) {
            finish(false, t.message)
        }
    }
    val ws = client.newWebSocket(request, listener)
    wsRef.set(ws)
    timer.schedule(object : TimerTask() {
        override fun run() {
            if (!authReceived.get()) {
                wsRef.get()?.let { sendEventIfNeeded(it) }
            }
        }
    }, 2500)
    timer.schedule(object : TimerTask() {
        override fun run() {
            if (!done.get()) finish(false, "Publish timeout")
        }
    }, 15000)
    cont.invokeOnCancellation {
        timer.cancel()
        wsRef.getAndSet(null)?.close(1000, null)
    }
}

internal fun nsecAuthResponder(secretKeyBytes: ByteArray, pubkeyHex: String): RelayAuthResponder =
    RelayAuthResponder { webSocket, relayWsUrl, challenge, sendAppData ->
        val authEvent = buildSignedAuthEventJson(secretKeyBytes, pubkeyHex, relayWsUrl, challenge)
        webSocket.send("""["AUTH",$authEvent]""")
        sendAppData(webSocket)
    }

private const val KIND_AUTH = 22242

/** Unsigned NIP-42 AUTH event for Amber `signEvent`. */
internal fun buildUnsignedNip42AuthJson(pubkeyHex: String, relayWsUrl: String, challenge: String): String {
    val createdAt = System.currentTimeMillis() / 1000
    val relayEsc = relayWsUrl.replace("\\", "\\\\").replace("\"", "\\\"")
    val challengeEsc = challenge.replace("\\", "\\\\").replace("\"", "\\\"")
    return """{"pubkey":"$pubkeyHex","created_at":$createdAt,"kind":$KIND_AUTH,"tags":[["relay","$relayEsc"],["challenge","$challengeEsc"]],"content":"","id":"","sig":""}"""
}

internal fun amberAuthResponder(signer: NostrSigner, scope: CoroutineScope): RelayAuthResponder =
    RelayAuthResponder { webSocket, relayWsUrl, challenge, sendAppData ->
        scope.launch {
            val unsigned = buildUnsignedNip42AuthJson(signer.pubkeyHex, relayWsUrl, challenge)
            val signed = signer.signEvent(unsigned)
            if (!signed.isNullOrBlank()) {
                webSocket.send("""["AUTH",$signed]""")
            }
            sendAppData(webSocket)
        }
    }
