package io.nomoxcel.utxo.data

import android.content.Context
import okhttp3.OkHttpClient
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * OkHttp clients for Nostr relay WebSockets.
 *
 * Public relays use the system trust store. Self-hosted LAN relays (e.g. Start9) often serve
 * `wss://` with a private CA that Android does not trust — enable [SecurePrefs.getRelayInsecureTls]
 * for relays you control on your LAN/VPN only.
 */
object RelayOkHttpClient {

    fun create(appContext: Context): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .pingInterval(25, TimeUnit.SECONDS)
        if (SecurePrefs(appContext).getRelayInsecureTls()) {
            applyInsecureRelayTls(builder)
        }
        return builder.build()
    }

    private fun applyInsecureRelayTls(builder: OkHttpClient.Builder) {
        val trustAll = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val trustManagers = arrayOf<TrustManager>(trustAll)
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, trustManagers, SecureRandom())
        builder.sslSocketFactory(sslContext.socketFactory, trustAll)
        builder.hostnameVerifier { _, _ -> true }
    }
}
