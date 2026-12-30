package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.UnknownHostException
import java.security.cert.CertPathValidatorException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import javax.net.ssl.SSLPeerUnverifiedException

/** The server answered, and it wasn't a yes. [code] is its own word for why. */
class ApiError(val status: Int, val code: String) : Exception("$status $code".trim())

/** No answer came. [reason] says whether the person can do something about it. */
class Unreachable(val reason: Reason, cause: Throwable? = null) : Exception(cause) {
    enum class Reason { OFFLINE, NOT_FOUND, UNTRUSTED_CERTIFICATE, WRONG_NAME }
}

/** What the record store needs of the network. Tests can put a broken one in its place. */
fun interface Sender {
    suspend fun send(method: String, path: String, body: JsonElement?): JsonElement
}

/** `/api/v1` at one server address. It trusts what the phone trusts (network_security_config). */
class ServerHttp(val address: HttpUrl, private val token: () -> String?, client: OkHttpClient = CLIENT) : Sender {
    private val http = client

    /** How the server knows a sign-in comes from its own app and not from another website. */
    val origin: String = address.toString().trimEnd('/')

    override suspend fun send(method: String, path: String, body: JsonElement?): JsonElement {
        val bytes = call(method, path, body?.toString()?.toByteArray(), "application/json")
        val text = bytes.decodeToString()
        return if (text.isBlank()) JsonNull else try {
            Json.parseToJsonElement(text)
        } catch (e: Exception) {
            // Another page answered: a router's, or StartOS's own.
            throw ApiError(0, "not_nomoxcel")
        }
    }

    private suspend fun call(method: String, path: String, body: ByteArray?, mime: String?): ByteArray = withContext(Dispatchers.IO) {
        val payload = body ?: if (method == "GET") null else "{}".toByteArray()
        val request = Request.Builder().url("$origin/api/v1$path").header("Accept", "application/json").header("Origin", origin).apply {
            token()?.let { header("Authorization", "Bearer $it") }
            val type = (if (body == null) "application/json" else mime ?: "application/json").toMediaType()
            method(method, payload?.toRequestBody(type))
        }.build()
        try {
            http.newCall(request).execute().use { r ->
                val out = r.body?.bytes() ?: ByteArray(0)
                if (!r.isSuccessful) throw ApiError(r.code, errorCode(out))
                out
            }
        } catch (e: IOException) {
            throw Unreachable(reasonFor(e), e)
        }
    }

    private fun errorCode(body: ByteArray): String = runCatching {
        ((Json.parseToJsonElement(body.decodeToString()) as JsonObject)["error"] as? JsonPrimitive)?.contentOrNull
    }.getOrNull().orEmpty()

    companion object {
        val CLIENT: OkHttpClient by lazy {
            OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS).build()
        }

        /** An address as someone types it: `https://` is assumed, and nothing else is accepted over the air. */
        fun parseAddress(typed: String, allowHttp: Boolean = false): HttpUrl? {
            val text = typed.trim().trimEnd('/')
            if (text.isEmpty()) return null
            val url = (if ("://" in text) text else "https://$text").toHttpUrlOrNull() ?: return null
            if (!url.isHttps && !allowHttp) return null
            // Someone may paste the address of a page inside the app.
            return bare(url)
        }

        /** The host and port alone. */
        fun bare(url: HttpUrl): HttpUrl = url.newBuilder().encodedPath("/").query(null).fragment(null).username("").password("").build()

        fun reasonFor(e: Throwable): Unreachable.Reason {
            val causes = generateSequence(e) { it.cause }.take(10).toList()
            return when {
                causes.any { it is SSLPeerUnverifiedException } -> Unreachable.Reason.WRONG_NAME
                causes.any { it is CertPathValidatorException || it is java.security.cert.CertificateException } -> Unreachable.Reason.UNTRUSTED_CERTIFICATE
                causes.any { it is SSLException && it.message.orEmpty().contains("trust", ignoreCase = true) } -> Unreachable.Reason.UNTRUSTED_CERTIFICATE
                causes.any { it is UnknownHostException } -> Unreachable.Reason.NOT_FOUND
                else -> Unreachable.Reason.OFFLINE
            }
        }
    }
}
