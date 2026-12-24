package io.nomoxcel.utxo.data.server

import fr.acinq.secp256k1.Secp256k1
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** NIP-44 version 2, as other Nostr programs have it. */
object Nip44 {
    private const val VERSION: Byte = 2
    private const val NONCE = 32
    private const val MAC = 32

    /** The key two people share: from one's secret key and the other's public key. */
    fun conversationKey(privateKey: ByteArray, publicKey: ByteArray): ByteArray {
        // The plain x coordinate: the library's own ecdh() gives a hash of the point instead.
        val point = Secp256k1.get().pubKeyTweakMul(byteArrayOf(2) + publicKey, privateKey)
        return hmac("nip44-v2".toByteArray(), Secp256k1.get().pubKeyCompress(point).copyOfRange(1, 33))
    }

    fun encrypt(text: String, conversationKey: ByteArray, nonce: ByteArray = ByteArray(NONCE).also { SecureRandom().nextBytes(it) }): String {
        val plain = text.toByteArray()
        require(plain.size in 1..65535) { "wrong length" }
        val padded = ByteBuffer.allocate(2 + paddedLength(plain.size)).putShort(plain.size.toShort()).put(plain).array()
        val keys = expand(conversationKey, nonce)
        val body = chacha20(keys.copyOfRange(0, 32), keys.copyOfRange(32, 44), padded)
        return Base64.getEncoder().encodeToString(byteArrayOf(VERSION) + nonce + body + hmac(keys.copyOfRange(44, 76), nonce + body))
    }

    /** Throws [IllegalArgumentException] for anything not encrypted with this key. */
    fun decrypt(payload: String, conversationKey: ByteArray): String {
        val data = Base64.getDecoder().decode(payload)
        require(data.size >= 1 + NONCE + 34 + MAC && data[0] == VERSION) { "not NIP-44 version 2" }
        val nonce = data.copyOfRange(1, 1 + NONCE)
        val body = data.copyOfRange(1 + NONCE, data.size - MAC)
        val keys = expand(conversationKey, nonce)
        require(MessageDigest.isEqual(hmac(keys.copyOfRange(44, 76), nonce + body), data.copyOfRange(data.size - MAC, data.size))) { "wrong key, or changed on the way" }
        val padded = chacha20(keys.copyOfRange(0, 32), keys.copyOfRange(32, 44), body)
        val length = ByteBuffer.wrap(padded).short.toInt() and 0xffff
        require(length > 0 && padded.size == 2 + paddedLength(length)) { "wrong padding" }
        return String(padded, 2, length)
    }

    private fun paddedLength(length: Int): Int {
        if (length <= 32) return 32
        val power = Integer.highestOneBit(length - 1) shl 1
        val chunk = if (power <= 256) 32 else power / 8
        return chunk * ((length - 1) / chunk + 1)
    }

    /** HKDF-expand to 76 bytes: cipher key, cipher nonce, authentication key. */
    private fun expand(key: ByteArray, nonce: ByteArray): ByteArray {
        var block = ByteArray(0)
        var all = ByteArray(0)
        for (i in 1..3) { block = hmac(key, block + nonce + byteArrayOf(i.toByte())); all += block }
        return all.copyOf(76)
    }

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

    /** RFC 8439, counting from 0. Android has it built in only from version 9. */
    private fun chacha20(key: ByteArray, nonce: ByteArray, data: ByteArray): ByteArray {
        val start = IntArray(16)
        intArrayOf(0x61707865, 0x3320646e, 0x79622d32, 0x6b206574).copyInto(start)
        ByteBuffer.wrap(key).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().get(start, 4, 8)
        ByteBuffer.wrap(nonce).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().get(start, 13, 3)
        val out = data.copyOf()
        for (at in data.indices step 64) {
            val s = start.copyOf()
            fun quarter(a: Int, b: Int, c: Int, d: Int) {
                s[a] += s[b]; s[d] = (s[d] xor s[a]).rotateLeft(16)
                s[c] += s[d]; s[b] = (s[b] xor s[c]).rotateLeft(12)
                s[a] += s[b]; s[d] = (s[d] xor s[a]).rotateLeft(8)
                s[c] += s[d]; s[b] = (s[b] xor s[c]).rotateLeft(7)
            }
            repeat(10) {
                quarter(0, 4, 8, 12); quarter(1, 5, 9, 13); quarter(2, 6, 10, 14); quarter(3, 7, 11, 15)
                quarter(0, 5, 10, 15); quarter(1, 6, 11, 12); quarter(2, 7, 8, 13); quarter(3, 4, 9, 14)
            }
            for (i in 0 until minOf(64, data.size - at)) {
                val word = s[i / 4] + start[i / 4]
                out[at + i] = (out[at + i].toInt() xor (word ushr (8 * (i % 4)))).toByte()
            }
            start[12]++
        }
        return out
    }
}
