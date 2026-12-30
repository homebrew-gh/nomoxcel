package io.nomoxcel.utxo.data.server

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** What a scanned code turned out to be. Anyone can print a code, so only an address comes out of here. */
sealed interface AddressCode {
    data class Address(val url: HttpUrl) : AddressCode
    /** It holds a private key. Nothing of it is kept, shown or passed on. */
    data object WireGuard : AddressCode
    data object Other : AddressCode

    companion object {
        /** One `https://` address and nothing around it. Everything after the host and port is dropped. */
        fun read(code: String): AddressCode {
            val text = code.trim().trimStart('\uFEFF')
            if (isWireGuard(text)) return WireGuard
            if (!text.startsWith("https://", ignoreCase = true) || text.length > 2000 || text.any { it.isWhitespace() || it.isISOControl() }) return Other
            return text.toHttpUrlOrNull()?.let { Address(ServerHttp.bare(it)) } ?: Other
        }

        fun isWireGuard(text: String) = text.trim().trimStart('\uFEFF').startsWith("[Interface]", ignoreCase = true)
    }
}
