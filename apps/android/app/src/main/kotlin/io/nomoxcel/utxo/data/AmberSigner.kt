package io.nomoxcel.utxo.data

import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResult
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicReference

private const val TAG = "AmberSigner"

/**
 * NIP-55 signer implementation that prefers the Content Resolver approach (silent, no UI)
 * and falls back to Intent-based approach (launches Amber activity) when the resolver returns null.
 *
 * Content Resolver works when the user has previously approved permissions via the
 * get_public_key intent and checked "remember my choice" in Amber.
 */
class AmberSigner(
    private val activity: ComponentActivity,
    override val pubkeyHex: String,
    private val signerPackage: String,
) : NostrSigner {

    private val launchDecryptRef = AtomicReference<(Intent) -> Unit>({})
    private val launchEncryptRef = AtomicReference<(Intent) -> Unit>({})
    private val launchSignRef = AtomicReference<(Intent) -> Unit>({})

    private val pendingDecrypt = AtomicReference<Continuation<String?>?>(null)
    private val pendingEncrypt = AtomicReference<Continuation<String?>?>(null)
    private val pendingSign = AtomicReference<Continuation<String?>?>(null)

    private val decryptMutex = Mutex()
    private val encryptMutex = Mutex()
    private val signMutex = Mutex()

    fun setLaunchDecrypt(launch: (Intent) -> Unit) { launchDecryptRef.set(launch) }
    fun setLaunchEncrypt(launch: (Intent) -> Unit) { launchEncryptRef.set(launch) }
    fun setLaunchSign(launch: (Intent) -> Unit) { launchSignRef.set(launch) }

    /** Call from Activity result callback for nip44_decrypt. */
    fun onDecryptResult(result: ActivityResult) {
        val cont = pendingDecrypt.getAndSet(null)
        if (cont == null) {
            Log.w(TAG, "onDecryptResult: no pending continuation")
            return
        }
        val plain = if (result.resultCode == android.app.Activity.RESULT_OK) {
            result.data?.getStringExtra("result")?.takeIf { it.isNotBlank() }
        } else {
            Log.w(TAG, "onDecryptResult: resultCode=${result.resultCode} (not OK)")
            null
        }
        Log.d(TAG, "onDecryptResult via intent: got ${if (plain != null) "${plain.length} chars" else "null"}")
        (cont as Continuation<String?>).resume(plain)
    }

    /** Call from Activity result callback for sign_event. */
    fun onSignResult(result: ActivityResult) {
        val cont = pendingSign.getAndSet(null)
        if (cont == null) {
            Log.w(TAG, "onSignResult: no pending continuation")
            return
        }
        val signed = if (result.resultCode == android.app.Activity.RESULT_OK) {
            val event = result.data?.getStringExtra("event")?.takeIf { it.isNotBlank() }
            val res = result.data?.getStringExtra("result")?.takeIf { it.isNotBlank() }
            event ?: res
        } else {
            Log.w(TAG, "onSignResult: resultCode=${result.resultCode} (not OK)")
            null
        }
        Log.d(TAG, "onSignResult via intent: got ${if (signed != null) "${signed.length} chars" else "null"}")
        (cont as Continuation<String?>).resume(signed)
    }

    /** Call from Activity result callback for nip44_encrypt. */
    fun onEncryptResult(result: ActivityResult) {
        val cont = pendingEncrypt.getAndSet(null)
        if (cont == null) {
            Log.w(TAG, "onEncryptResult: no pending continuation")
            return
        }
        val cipher = if (result.resultCode == android.app.Activity.RESULT_OK) {
            result.data?.getStringExtra("result")?.takeIf { it.isNotBlank() }
        } else {
            Log.w(TAG, "onEncryptResult: resultCode=${result.resultCode} (not OK)")
            null
        }
        Log.d(TAG, "onEncryptResult via intent: got ${if (cipher != null) "${cipher.length} chars" else "null"}")
        (cont as Continuation<String?>).resume(cipher)
    }

    override suspend fun nip44Encrypt(plaintext: String, otherPubkeyHex: String): String? {
        Log.d(TAG, "nip44Encrypt: attempting content resolver (${plaintext.length} chars)")
        val fromResolver = withContext(Dispatchers.IO) {
            resolverEncrypt(plaintext, otherPubkeyHex)
        }
        if (fromResolver != null) {
            Log.d(TAG, "nip44Encrypt: content resolver succeeded (${fromResolver.length} chars)")
            return fromResolver
        }

        Log.w(TAG, "nip44Encrypt: content resolver returned null, falling back to intent")
        val result = encryptViaIntent(plaintext, otherPubkeyHex)
        Log.d(TAG, "nip44Encrypt: intent result=${if (result != null) "${result.length} chars" else "null"}")
        return result
    }

    override suspend fun nip44Decrypt(ciphertext: String, otherPubkeyHex: String): String? {
        Log.d(TAG, "nip44Decrypt: attempting content resolver (${ciphertext.length} chars)")
        val fromResolver = withContext(Dispatchers.IO) {
            resolverDecrypt(ciphertext, otherPubkeyHex)
        }
        if (fromResolver != null) {
            Log.d(TAG, "nip44Decrypt: content resolver succeeded")
            return fromResolver
        }

        Log.w(TAG, "nip44Decrypt: content resolver returned null, falling back to intent")
        val result = decryptViaIntent(ciphertext, otherPubkeyHex)
        Log.d(TAG, "nip44Decrypt: intent result=${if (result != null) "${result.length} chars" else "null"}")
        return result
    }

    override suspend fun signEvent(unsignedEventJson: String): String? {
        Log.d(TAG, "signEvent: attempting content resolver")
        val fromResolver = withContext(Dispatchers.IO) {
            resolverSignEvent(unsignedEventJson)
        }
        if (fromResolver != null) {
            Log.d(TAG, "signEvent: content resolver succeeded (${fromResolver.length} chars)")
            return fromResolver
        }

        Log.w(TAG, "signEvent: content resolver returned null, falling back to intent")
        val result = signViaIntent(unsignedEventJson)
        Log.d(TAG, "signEvent: intent result=${if (result != null) "${result.length} chars" else "null"}")
        return result
    }

    // ── Content Resolver approach (silent, no Amber UI) ──

    /**
     * NIP-55 Content Resolver for nip44_encrypt.
     * Returns ciphertext or null if resolver is unavailable / user hasn't granted permission.
     */
    private fun resolverEncrypt(plaintext: String, otherPubkeyHex: String): String? = try {
        val uri = Uri.parse("content://$signerPackage.NIP44_ENCRYPT")
        val cursor = activity.contentResolver.query(
            uri,
            arrayOf(plaintext, otherPubkeyHex, pubkeyHex),
            null, null, null
        )
        cursor?.use {
            if (it.getColumnIndex("rejected") >= 0) {
                Log.w(TAG, "resolverEncrypt: permission rejected")
                return null
            }
            if (it.moveToFirst()) {
                val idx = it.getColumnIndex("result")
                if (idx >= 0) {
                    val result = it.getString(idx)
                    Log.d(TAG, "resolverEncrypt: got ${result?.length ?: 0} chars")
                    return result?.takeIf { s -> s.isNotBlank() }
                }
            }
            null
        }
    } catch (e: Throwable) {
        Log.d(TAG, "resolverEncrypt: not available (${e.javaClass.simpleName}: ${e.message})")
        null
    }

    /**
     * NIP-55 Content Resolver for nip44_decrypt.
     * Returns plaintext or null if resolver is unavailable / user hasn't granted permission.
     */
    private fun resolverDecrypt(ciphertext: String, otherPubkeyHex: String): String? = try {
        val uri = Uri.parse("content://$signerPackage.NIP44_DECRYPT")
        val cursor = activity.contentResolver.query(
            uri,
            arrayOf(ciphertext, otherPubkeyHex, pubkeyHex),
            null, null, null
        )
        cursor?.use {
            if (it.getColumnIndex("rejected") >= 0) {
                Log.w(TAG, "resolverDecrypt: permission rejected")
                return null
            }
            if (it.moveToFirst()) {
                val idx = it.getColumnIndex("result")
                if (idx >= 0) {
                    val result = it.getString(idx)
                    Log.d(TAG, "resolverDecrypt: got ${result?.length ?: 0} chars")
                    return result?.takeIf { s -> s.isNotBlank() }
                }
            }
            null
        }
    } catch (e: Throwable) {
        Log.d(TAG, "resolverDecrypt: not available (${e.javaClass.simpleName}: ${e.message})")
        null
    }

    /**
     * NIP-55 Content Resolver for sign_event.
     * Returns signed event JSON or null if resolver is unavailable / user hasn't granted permission.
     */
    private fun resolverSignEvent(unsignedEventJson: String): String? = try {
        val uri = Uri.parse("content://$signerPackage.SIGN_EVENT")
        val cursor = activity.contentResolver.query(
            uri,
            arrayOf(unsignedEventJson, "", pubkeyHex),
            null, null, null
        )
        cursor?.use {
            if (it.getColumnIndex("rejected") >= 0) {
                Log.w(TAG, "resolverSignEvent: permission rejected")
                return null
            }
            if (it.moveToFirst()) {
                val eventIdx = it.getColumnIndex("event")
                val resultIdx = it.getColumnIndex("result")
                val event = if (eventIdx >= 0) it.getString(eventIdx)?.takeIf { s -> s.isNotBlank() } else null
                val result = if (resultIdx >= 0) it.getString(resultIdx)?.takeIf { s -> s.isNotBlank() } else null
                val signed = event ?: result
                Log.d(TAG, "resolverSignEvent: got ${signed?.length ?: 0} chars")
                return signed
            }
            null
        }
    } catch (e: Throwable) {
        Log.d(TAG, "resolverSignEvent: not available (${e.javaClass.simpleName}: ${e.message})")
        null
    }

    // ── Intent-based fallback (launches Amber activity) ──

    private suspend fun encryptViaIntent(plaintext: String, otherPubkeyHex: String): String? = encryptMutex.withLock {
        Log.d(TAG, "encryptViaIntent: launching Amber intent")
        withContext(Dispatchers.Main) {
            withTimeoutOrNull(INTENT_TIMEOUT_MS) {
                suspendCancellableCoroutine { cont ->
                    pendingEncrypt.set(cont as Continuation<String?>)
                    cont.invokeOnCancellation {
                        Log.w(TAG, "encryptViaIntent: cancelled/timed out")
                        pendingEncrypt.compareAndSet(cont, null)
                    }
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:${Uri.encode(plaintext)}"))
                    intent.`package` = signerPackage
                    intent.putExtra("type", "nip44_encrypt")
                    intent.putExtra("current_user", pubkeyHex)
                    intent.putExtra("pubkey", otherPubkeyHex)
                    intent.putExtra("id", "encrypt_${System.currentTimeMillis()}")
                    launchEncryptRef.get().invoke(intent)
                }
            }
        }
    }

    private suspend fun decryptViaIntent(ciphertext: String, otherPubkeyHex: String): String? = decryptMutex.withLock {
        Log.d(TAG, "decryptViaIntent: launching Amber intent")
        withContext(Dispatchers.Main) {
            withTimeoutOrNull(INTENT_TIMEOUT_MS) {
                suspendCancellableCoroutine { cont ->
                    pendingDecrypt.set(cont as Continuation<String?>)
                    cont.invokeOnCancellation {
                        Log.w(TAG, "decryptViaIntent: cancelled/timed out")
                        pendingDecrypt.compareAndSet(cont, null)
                    }
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:${Uri.encode(ciphertext)}"))
                    intent.`package` = signerPackage
                    intent.putExtra("type", "nip44_decrypt")
                    intent.putExtra("current_user", pubkeyHex)
                    intent.putExtra("pubkey", otherPubkeyHex)
                    intent.putExtra("id", "decrypt_${System.currentTimeMillis()}")
                    launchDecryptRef.get().invoke(intent)
                }
            }
        }
    }

    private suspend fun signViaIntent(unsignedEventJson: String): String? = signMutex.withLock {
        Log.d(TAG, "signViaIntent: launching Amber intent")
        withContext(Dispatchers.Main) {
            withTimeoutOrNull(INTENT_TIMEOUT_MS) {
                suspendCancellableCoroutine { cont ->
                    pendingSign.set(cont as Continuation<String?>)
                    cont.invokeOnCancellation {
                        Log.w(TAG, "signViaIntent: cancelled/timed out")
                        pendingSign.compareAndSet(cont, null)
                    }
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:${Uri.encode(unsignedEventJson)}"))
                    intent.`package` = signerPackage
                    intent.putExtra("type", "sign_event")
                    intent.putExtra("current_user", pubkeyHex)
                    intent.putExtra("id", "sign_${System.currentTimeMillis()}")
                    launchSignRef.get().invoke(intent)
                }
            }
        }
    }

    companion object {
        private const val INTENT_TIMEOUT_MS = 30_000L
    }
}
