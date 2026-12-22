package io.nomoxcel.utxo.data

import org.bouncycastle.crypto.engines.ChaCha7539Engine
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.math.ec.ECPoint
import org.bouncycastle.util.BigIntegers
import java.security.SecureRandom
import java.security.Security
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import java.math.BigInteger

/**
 * NIP-44 v2 encrypt and decrypt. Encrypt-to-self / decrypt-from-self (same keypair).
 * Uses: secp256k1 ECDH (unhashed x), HKDF extract/expand, ChaCha20, HMAC-SHA256.
 */
object Nip44 {
    /**
     * Encrypt plaintext to self (same keypair). Returns base64-encoded NIP-44 v2 payload.
     */
    fun encrypt(
        plaintext: String,
        secretKeyHex: String,
        publicKeyHex: String,
    ): Result<String> {
        return runCatching {
            val secretBytes = hexToBytes(secretKeyHex) ?: throw IllegalArgumentException("Invalid secret key hex")
            val publicKeyBytes = hexToBytes(publicKeyHex) ?: throw IllegalArgumentException("Invalid public key hex")
            if (secretBytes.size != 32 || publicKeyBytes.size != 32) throw IllegalArgumentException("Key must be 32 bytes")
            val conversationKey = getConversationKey(secretBytes, publicKeyBytes)
            val nonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
            val (chachaKey, chachaNonce, hmacKey) = getMessageKeys(conversationKey, nonce)
            val padded = pad(plaintext)
            val ciphertext = chacha20(chachaKey, chachaNonce, padded)
            val mac = hmacAad(hmacKey, ciphertext, nonce)
            val payload = byteArrayOf(2) + nonce + ciphertext + mac
            android.util.Base64.encodeToString(payload, android.util.Base64.NO_WRAP)
        }
    }
    init {
        if (Security.getProvider(BouncyCastleProvider.PROVIDER_NAME) == null) {
            Security.addProvider(BouncyCastleProvider())
        }
    }

    /**
     * Decrypt NIP-44 v2 payload. Uses secretKeyHex and publicKeyHex from the same keypair (decrypt-from-self).
     */
    fun decrypt(
        payloadBase64: String,
        secretKeyHex: String,
        publicKeyHex: String,
    ): Result<String> {
        return runCatching {
            val secretBytes = hexToBytes(secretKeyHex) ?: throw IllegalArgumentException("Invalid secret key hex")
            val publicKeyBytes = hexToBytes(publicKeyHex) ?: throw IllegalArgumentException("Invalid public key hex")
            if (secretBytes.size != 32 || publicKeyBytes.size != 32) throw IllegalArgumentException("Key must be 32 bytes")
            val (nonce, ciphertext, mac) = decodePayload(payloadBase64)
            val conversationKey = getConversationKey(secretBytes, publicKeyBytes)
            val (chachaKey, chachaNonce, hmacKey) = getMessageKeys(conversationKey, nonce)
            val calculatedMac = hmacAad(hmacKey, ciphertext, nonce)
            if (!constantTimeEquals(calculatedMac, mac)) throw SecurityException("Invalid MAC")
            val padded = chacha20(chachaKey, chachaNonce, ciphertext)
            unpad(padded)
        }
    }

    private fun decodePayload(payload: String): Triple<ByteArray, ByteArray, ByteArray> {
        if (payload.isEmpty() || payload[0] == '#') throw IllegalArgumentException("Unknown version")
        if (payload.length < 132 || payload.length > 87472) throw IllegalArgumentException("Invalid payload size")
        val data = android.util.Base64.decode(payload, android.util.Base64.DEFAULT)
            ?: throw IllegalArgumentException("Invalid base64")
        if (data.size < 99 || data.size > 65603) throw IllegalArgumentException("Invalid data size")
        if (data[0].toInt() and 0xff != 2) throw IllegalArgumentException("Unknown version")
        val nonce = data.copyOfRange(1, 33)
        val mac = data.copyOfRange(data.size - 32, data.size)
        val ciphertext = data.copyOfRange(33, data.size - 32)
        return Triple(nonce, ciphertext, mac)
    }

    /** ECDH: shared_x = x coordinate of (our_priv * their_pub). Then HKDF extract. */
    private fun getConversationKey(secretKeyBytes: ByteArray, publicKeyBytes: ByteArray): ByteArray {
        val sharedX = ecdhSharedX(secretKeyBytes, publicKeyBytes)
            ?: throw IllegalArgumentException("ECDH failed")
        return hkdfExtract(sharedX, "nip44-v2".toByteArray(Charsets.UTF_8))
    }

    /** secp256k1 ECDH: multiply their public point by our private scalar; return 32-byte x (unhashed). */
    private fun ecdhSharedX(ourSecret: ByteArray, theirPublicX: ByteArray): ByteArray? {
        val curve = org.bouncycastle.asn1.x9.ECNamedCurveTable.getByName("secp256k1") ?: return null
        val ourScalar = BigIntegers.fromUnsignedByteArray(ourSecret)
        val theirPoint = pointFromX(curve.curve, theirPublicX) ?: return null
        val sharedPoint = theirPoint.multiply(ourScalar).normalize()
        val x = sharedPoint.affineXCoord.toBigInteger()
        return bigIntegerTo32Bytes(x)
    }

    /** secp256k1 field prime (SEC 2). */
    private val SECP256K1_P = BigInteger("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16)

    /** Recover secp256k1 point from 32-byte x (use even y). */
    private fun pointFromX(curve: org.bouncycastle.math.ec.ECCurve, xBytes: ByteArray): ECPoint? {
        val x = BigInteger(1, xBytes)
        val x3 = x.multiply(x).multiply(x)
        val seven = BigInteger.valueOf(7)
        val rhs = x3.add(seven).mod(SECP256K1_P)
        val y = modSqrt(rhs) ?: return null
        return curve.createPoint(x, y)
    }

    /** Tonelli–Shanks style: return even y such that y^2 = n mod p, or null. */
    private fun modSqrt(n: BigInteger): BigInteger? {
        val p = SECP256K1_P
        if (n.modPow(p.subtract(BigInteger.ONE).divide(BigInteger.TWO), p) != BigInteger.ONE) return null
        val exp = p.add(BigInteger.ONE).divide(BigInteger.valueOf(4))
        var y = n.modPow(exp, p)
        if (y.testBit(0)) y = p.subtract(y)
        return y
    }

    private fun bigIntegerTo32Bytes(n: BigInteger): ByteArray {
        val bytes = n.toByteArray()
        return when {
            bytes.size > 32 -> bytes.copyOfRange(bytes.size - 32, bytes.size)
            bytes.size < 32 -> ByteArray(32 - bytes.size) { 0 } + bytes
            else -> bytes
        }
    }

    /** HKDF-extract: PRK = HMAC-SHA256(salt, IKM) per RFC 5869. */
    private fun hkdfExtract(ikm: ByteArray, salt: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(salt, "HmacSHA256"))
        mac.update(ikm)
        return mac.doFinal()
    }

    /** HKDF-expand: OKM from PRK with info=nonce, L=76. */
    private fun getMessageKeys(conversationKey: ByteArray, nonce: ByteArray): Triple<ByteArray, ByteArray, ByteArray> {
        if (conversationKey.size != 32 || nonce.size != 32) throw IllegalArgumentException("Invalid key or nonce length")
        val gen = HKDFBytesGenerator(org.bouncycastle.crypto.digests.SHA256Digest())
        gen.init(HKDFParameters.skipExtractParameters(conversationKey, nonce))
        val out = ByteArray(76)
        gen.generateBytes(out, 0, 76)
        val chachaKey = out.copyOfRange(0, 32)
        val chachaNonce = out.copyOfRange(32, 44)
        val hmacKey = out.copyOfRange(44, 76)
        return Triple(chachaKey, chachaNonce, hmacKey)
    }

    /** HMAC-SHA256(key, concat(aad, message)); AAD must be 32 bytes. */
    private fun hmacAad(key: ByteArray, message: ByteArray, aad: ByteArray): ByteArray {
        if (aad.size != 32) throw IllegalArgumentException("AAD must be 32 bytes")
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        mac.update(aad)
        mac.update(message)
        return mac.doFinal()
    }

    private fun chacha20(key: ByteArray, nonce: ByteArray, data: ByteArray): ByteArray {
        val engine = ChaCha7539Engine()
        engine.init(false, org.bouncycastle.crypto.params.ParametersWithIV(KeyParameter(key), nonce))
        val out = ByteArray(data.size)
        engine.processBytes(data, 0, data.size, out, 0)
        return out
    }

    /** Padding: [plaintext_length: u16 BE][plaintext][zero_bytes] per NIP-44. */
    private fun pad(plaintext: String): ByteArray {
        val plainBytes = plaintext.toByteArray(Charsets.UTF_8)
        val len = plainBytes.size
        if (len < 1 || len > 65535) throw IllegalArgumentException("Plaintext length must be 1..65535")
        val suffixLen = calcPaddedLen(len) - len
        val prefix = byteArrayOf((len shr 8).toByte(), (len and 0xff).toByte())
        return prefix + plainBytes + ByteArray(suffixLen)
    }

    /** First 2 bytes BE = plaintext length; then plaintext; verify padding. */
    private fun unpad(padded: ByteArray): String {
        if (padded.size < 2) throw IllegalArgumentException("Invalid padding")
        val len = ((padded[0].toInt() and 0xff) shl 8) or (padded[1].toInt() and 0xff)
        if (len == 0 || len > 65535 || 2 + len > padded.size) throw IllegalArgumentException("Invalid padding length")
        val plainBytes = padded.copyOfRange(2, 2 + len)
        val expectedPaddedLen = calcPaddedLen(len)
        if (padded.size != 2 + expectedPaddedLen) throw IllegalArgumentException("Invalid padding size")
        return plainBytes.toString(Charsets.UTF_8)
    }

    private fun calcPaddedLen(unpaddedLen: Int): Int {
        if (unpaddedLen <= 32) return 32
        val nextPower = Integer.highestOneBit(unpaddedLen - 1) * 2
        val chunk = if (nextPower <= 256) 32 else nextPower / 8
        return chunk * ((unpaddedLen - 1) / chunk + 1)
    }

    private fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
        if (a.size != b.size) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].toInt() xor b[i].toInt())
        return diff == 0
    }

    private fun hexToBytes(hex: String): ByteArray? {
        if (hex.length % 2 != 0) return null
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }
}
