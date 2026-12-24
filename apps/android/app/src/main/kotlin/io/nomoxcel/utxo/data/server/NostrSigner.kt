package io.nomoxcel.utxo.data.server

/** Something that holds a Nostr key and signs with it: [AmberSigner] or [RemoteSigner]. The key stays there. */
interface NostrSigner {
    val pubkeyHex: String

    /**
     * Sign an unsigned event's JSON (pubkey, created_at, kind, tags and content; id and sig empty).
     * Returns the signed event's JSON, or null when it wasn't signed.
     */
    suspend fun signEvent(unsignedEventJson: String): String?
}
