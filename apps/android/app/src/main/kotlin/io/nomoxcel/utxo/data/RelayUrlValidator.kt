package io.nomoxcel.utxo.data

/**
 * Relay URL validation. Matches Linux [is_safe_relay_url]: only wss:// is allowed.
 * ws:// would send private data (including NIP-44 ciphertext) unencrypted in transit
 * between relay and client.
 */
object RelayUrlValidator {
    /**
     * Returns true if the URL is allowed for user data (wss:// only, with a valid host).
     */
    fun isSafeRelayUrl(url: String?): Boolean {
        val u = url?.trim() ?: return false
        return errorMessage(u) == null
    }

    /**
     * User-facing error message when URL is blank, ws://, missing host, or otherwise invalid.
     */
    fun errorMessage(url: String?): String? {
        val u = url?.trim() ?: return "Enter a relay URL"
        if (u.isEmpty()) return "Enter a relay URL"
        if (u.startsWith("ws://")) return "Only wss:// is allowed. ws:// would send private data unencrypted between relay and client."
        if (!u.startsWith("wss://")) return "Relay URL must start with wss:// (encrypted connection)"
        val host = u.removePrefix("wss://").split("/").firstOrNull()?.split(":")?.firstOrNull()?.trim() ?: ""
        if (host.isEmpty()) return "Enter a relay hostname after wss:// (e.g. wss://relay.example.com)"
        if (!host.contains(".") && host != "localhost") return "Relay hostname doesn't look valid — check for typos"
        return null
    }

    /** Non-blank lines; each must pass [errorMessage]. Returns first problem as `Line N: …` or null if OK. */
    fun errorMessageForLines(text: String): String? {
        val lines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        if (lines.isEmpty()) return "Enter at least one relay URL (one wss:// URL per line)"
        lines.forEachIndexed { index, line ->
            errorMessage(line)?.let { return "Line ${index + 1}: $it" }
        }
        return null
    }

    fun relayUrlsFromMultiline(text: String): List<String> {
        val lines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        val out = LinkedHashSet<String>()
        for (line in lines) {
            if (isSafeRelayUrl(line)) out.add(line)
        }
        return out.toList()
    }
}
