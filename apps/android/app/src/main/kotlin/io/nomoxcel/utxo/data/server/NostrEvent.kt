package io.nomoxcel.utxo.data.server

import fr.acinq.secp256k1.Secp256k1
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import java.security.MessageDigest

@Serializable
data class NostrEvent(
    val id: String = "",
    val pubkey: String = "",
    val created_at: Long = 0L,
    val kind: Int = 0,
    val tags: List<List<String>> = emptyList(),
    val content: String = "",
    val sig: String = ""
) {
    companion object {
        /** The public key of [privateKey], in hex. */
        fun pubkeyOf(privateKey: ByteArray): String = Secp256k1.get().run {
            pubKeyCompress(pubkeyCreate(privateKey)).drop(1).toByteArray().toHex()
        }

        fun create(
            privateKey: ByteArray,
            kind: Int,
            content: String,
            tags: List<List<String>> = emptyList()
        ): NostrEvent {
            val secp256k1 = Secp256k1.get()
            val pubkey = pubkeyOf(privateKey)
            val createdAt = System.currentTimeMillis() / 1000

            val serializedForId = buildJsonArray {
                add(0)
                add(pubkey)
                add(createdAt)
                add(kind)
                add(buildJsonArray {
                    tags.forEach { tag ->
                        add(buildJsonArray { tag.forEach { add(it) } })
                    }
                })
                add(content)
            }.toString()

            val id = sha256(serializedForId.toByteArray())
            val sig = secp256k1.signSchnorr(id, privateKey, null).toHex()

            return NostrEvent(
                id = id.toHex(),
                pubkey = pubkey,
                created_at = createdAt,
                kind = kind,
                tags = tags,
                content = content,
                sig = sig
            )
        }

        /**
         * Build an unsigned event JSON string suitable for passing to [NostrSigner.signEvent].
         * The id and sig fields are empty placeholders.
         */
        fun buildUnsignedJson(
            pubkeyHex: String,
            kind: Int,
            content: String,
            tags: List<List<String>> = emptyList()
        ): String {
            val createdAt = System.currentTimeMillis() / 1000
            return buildJsonObject {
                put("id", "")
                put("pubkey", pubkeyHex)
                put("created_at", createdAt)
                put("kind", kind)
                put("tags", buildJsonArray {
                    tags.forEach { tag ->
                        add(buildJsonArray { tag.forEach { add(it) } })
                    }
                })
                put("content", content)
                put("sig", "")
            }.toString()
        }

        private fun sha256(data: ByteArray): ByteArray {
            return MessageDigest.getInstance("SHA-256").digest(data)
        }
    }
}

fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

fun String.hexToByteArray(): ByteArray {
    check(length % 2 == 0) { "Hex string must have even length" }
    return chunked(2).map { it.toInt(16).toByte() }.toByteArray()
}
