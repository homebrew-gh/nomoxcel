package io.nomoxcel.utxo.data.sync

import io.nomoxcel.utxo.data.NostrSign
import java.security.MessageDigest

private const val KIND_AUTH = 22242

/** Hex decode for 32-byte secret keys. */
internal fun hexSecretToBytes(hex: String): ByteArray? {
    if (hex.length != 64) return null
    return ByteArray(32) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
}

/** NIP-01 canonical serialization for event id (no whitespace). */
internal fun serializeEventForId(pubkey: String, createdAt: Long, kind: Int, tags: List<List<String>>, content: String): String {
    val tagsJson = tags.joinToString(",") { inner ->
        "[" + inner.joinToString(",") { "\"${it.replace("\\", "\\\\").replace("\"", "\\\"")}\"" } + "]"
    }
    return "[0,\"$pubkey\",$createdAt,$kind,$tagsJson,\"${content.replace("\\", "\\\\").replace("\"", "\\\"")}\"]"
}

/** Build and sign NIP-42 auth event JSON for ["AUTH", event]. */
internal fun buildSignedAuthEventJson(secretKeyBytes: ByteArray, pubkeyHex: String, relayUrl: String, challenge: String): String {
    val createdAt = System.currentTimeMillis() / 1000
    val tags = listOf(listOf("relay", relayUrl), listOf("challenge", challenge))
    val content = ""
    val serialized = serializeEventForId(pubkeyHex, createdAt, KIND_AUTH, tags, content)
    val idBytes = MessageDigest.getInstance("SHA-256").digest(serialized.toByteArray(Charsets.UTF_8))
    val sig = NostrSign.sign(secretKeyBytes, idBytes)
    val idHex = NostrSign.bytesToHex(idBytes)
    val sigHex = NostrSign.bytesToHex(sig)
    val relayEsc = relayUrl.replace("\\", "\\\\").replace("\"", "\\\"")
    val challengeEsc = challenge.replace("\\", "\\\\").replace("\"", "\\\"")
    return """{"id":"$idHex","pubkey":"$pubkeyHex","created_at":$createdAt,"kind":$KIND_AUTH,"tags":[["relay","$relayEsc"],["challenge","$challengeEsc"]],"content":"","sig":"$sigHex"}"""
}
