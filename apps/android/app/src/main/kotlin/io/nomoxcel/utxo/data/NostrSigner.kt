package io.nomoxcel.utxo.data

import androidx.activity.result.ActivityResult

/**
 * Abstraction for NIP-55 signer (e.g. Amber). Keeps the private key in the signer app;
 * this app only requests decrypt/sign via intents.
 */
interface NostrSigner {
    /** Our pubkey (from get_public_key). */
    val pubkeyHex: String

    /**
     * Decrypt NIP-44 payload. For decrypt-from-self, pass our pubkey as both sides.
     * Returns plaintext or null if user rejected or error.
     */
    suspend fun nip44Decrypt(ciphertext: String, otherPubkeyHex: String): String?

    /**
     * Encrypt plaintext with NIP-44. For encrypt-to-self, pass our pubkey as otherPubkeyHex.
     * Returns base64-encoded ciphertext or null if user rejected or error.
     */
    suspend fun nip44Encrypt(plaintext: String, otherPubkeyHex: String): String?

    /**
     * Sign an unsigned Nostr event (JSON without "id" and "sig").
     * Returns full signed event JSON or null if user rejected or error.
     */
    suspend fun signEvent(unsignedEventJson: String): String?
}
