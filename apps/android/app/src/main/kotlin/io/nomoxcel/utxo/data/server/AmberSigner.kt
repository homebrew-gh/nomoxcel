package io.nomoxcel.utxo.data.server

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.activity.result.ActivityResult
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicReference

private const val TAG = "AmberSigner"

/**
 * NIP-55 signer that has the Amber app sign.
 * Prefers the Content Resolver approach (silent, no UI) and falls back to
 * Intent-based approach (launches Amber activity) when the resolver returns null.
 * Without launchers (background work) only the resolver is used: requests Amber
 * hasn't been set to always allow return null instead of prompting.
 */
class AmberSigner(
    private val context: Context,
    override val pubkeyHex: String,
    private val signerPackage: String,
) : NostrSigner {

    private val launchSignRef = AtomicReference<((Intent) -> Unit)?>(null)
    private val pendingSign = AtomicReference<Continuation<String?>?>(null)
    private val signMutex = Mutex()

    fun setLaunchSign(launch: (Intent) -> Unit) { launchSignRef.set(launch) }

    fun onSignResult(result: ActivityResult) {
        val cont = pendingSign.getAndSet(null)
        if (cont == null) {
            Log.w(TAG, "onSignResult: no pending continuation")
            return
        }
        val event = result.data?.getStringExtra("event")?.takeIf { it.isNotBlank() }
        val res = result.data?.getStringExtra("result")?.takeIf { it.isNotBlank() }
        val err = result.data?.getStringExtra("error")?.takeIf { it.isNotBlank() }
        val msg = result.data?.getStringExtra("message")?.takeIf { it.isNotBlank() }
        val candidate = event ?: res
        val signed = if (result.resultCode == android.app.Activity.RESULT_OK &&
            candidate != null &&
            looksLikeSignedEventJson(candidate)
        ) {
            candidate
        } else {
            Log.d(TAG, "onSignResult: not signed (${err ?: msg ?: "rejected, cancelled or unsupported"})")
            null
        }
        (cont as Continuation<String?>).resume(signed)
    }

    // ── NostrSigner implementation ──

    override suspend fun signEvent(unsignedEventJson: String): String? {
        val fromResolver = withContext(Dispatchers.IO) { resolverSignEvent(unsignedEventJson) }
        if (fromResolver != null && looksLikeSignedEventJson(fromResolver)) return fromResolver
        Log.d(TAG, "signEvent: content resolver returned null, falling back to intent")
        return signViaIntent(unsignedEventJson)
    }

    // ── Content Resolver approach (silent, no Amber UI) ──

    private fun resolverSignEvent(unsignedEventJson: String): String? = try {
        val uri = Uri.parse("content://$signerPackage.SIGN_EVENT")
        val cursor = context.contentResolver.query(
            uri, arrayOf(unsignedEventJson, "", pubkeyHex), null, null, null
        )
        cursor?.use {
            if (it.getColumnIndex("rejected") >= 0) return null
            if (it.moveToFirst()) {
                val eventIdx = it.getColumnIndex("event")
                val resultIdx = it.getColumnIndex("result")
                val event = if (eventIdx >= 0) it.getString(eventIdx)?.takeIf { s -> s.isNotBlank() } else null
                val result = if (resultIdx >= 0) it.getString(resultIdx)?.takeIf { s -> s.isNotBlank() } else null
                event ?: result
            } else null
        }
    } catch (e: Throwable) {
        Log.d(TAG, "resolverSignEvent: not available (${e.javaClass.simpleName}: ${e.message})")
        null
    }

    // ── Intent-based fallback (launches Amber activity) ──

    private suspend fun signViaIntent(unsignedEventJson: String): String? {
        if (launchSignRef.get() == null) return null
        return signMutex.withLock {
            val first = requestSignIntent(
                Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:")).apply {
                    `package` = signerPackage
                    putExtra("type", "sign_event")
                    putExtra("current_user", pubkeyHex)
                    putExtra("event", unsignedEventJson)
                    putExtra("unsigned_event", unsignedEventJson)
                    putExtra("id", "sign_${System.currentTimeMillis()}")
                }
            )
            if (first != null) return@withLock first

            // Fallback for Amber variants expecting encoded payload in URI.
            requestSignIntent(
                Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:${Uri.encode(unsignedEventJson)}")).apply {
                    `package` = signerPackage
                    putExtra("type", "sign_event")
                    putExtra("current_user", pubkeyHex)
                    putExtra("unsigned_event", unsignedEventJson)
                    putExtra("id", "sign_uri_${System.currentTimeMillis()}")
                }
            )
        }
    }

    private suspend fun requestSignIntent(intent: Intent): String? =
        withContext(Dispatchers.Main) {
            suspendCancellableCoroutine { cont ->
                pendingSign.set(cont as Continuation<String?>)
                launchSignRef.get()?.invoke(intent) ?: cont.resume(null)
            }
        }

    private fun looksLikeSignedEventJson(value: String): Boolean {
        val trimmed = value.trim()
        return trimmed.startsWith("{") &&
            trimmed.contains("\"id\"") &&
            trimmed.contains("\"sig\"") &&
            trimmed.contains("\"kind\"")
    }
}
