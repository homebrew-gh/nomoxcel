package io.nomoxcel.utxo.data

import org.bouncycastle.math.ec.ECPoint
import org.bouncycastle.util.BigIntegers
import java.math.BigInteger
import java.security.SecureRandom

/**
 * Parse nsec (hex or nsec1 bech32) to get 32-byte secret and hex public key for Nostr.
 * Nostr uses secp256k1; public key is the 32-byte x coordinate of (G * secret).
 */
object NsecKeys {
    data class Keys(val secretKeyHex: String, val publicKeyHex: String)

    /** Generate a fresh secp256k1 keypair for a private NoMoXcel identity. */
    fun generate(): Keys {
        val secretBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val pubKeyBytes = secretToPublicKey(secretBytes)
            ?: throw IllegalStateException("Failed to derive public key")
        return Keys(
            secretKeyHex = bytesToHex(secretBytes),
            publicKeyHex = bytesToHex(pubKeyBytes),
        )
    }

    /** Encode a 64-char hex secret as nsec1 bech32. */
    fun secretToNsec(secretKeyHex: String): String? {
        val bytes = hexToBytes(secretKeyHex) ?: return null
        if (bytes.size != 32) return null
        return Bech32.encode("nsec", bytes)
    }

    /** Encode a 64-char hex public key as npub1 bech32. */
    fun publicToNpub(publicKeyHex: String): String? {
        val bytes = hexToBytes(publicKeyHex) ?: return null
        if (bytes.size != 32) return null
        return Bech32.encode("npub", bytes)
    }

    fun parse(nsec: String): Result<Keys> {
        val trimmed = nsec.trim()
        val secretBytes = when {
            trimmed.startsWith("nsec1", ignoreCase = true) -> {
                val decoded = Bech32.decode(trimmed) ?: return Result.failure(IllegalArgumentException("Invalid nsec bech32"))
                if (decoded.second.size != 32) return Result.failure(IllegalArgumentException("Invalid nsec length"))
                decoded.second
            }
            trimmed.length == 64 && trimmed.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' } -> {
                hexToBytes(trimmed) ?: return Result.failure(IllegalArgumentException("Invalid hex"))
            }
            else -> return Result.failure(IllegalArgumentException("Expected nsec1... or 64-char hex"))
        }
        val pubKeyBytes = secretToPublicKey(secretBytes) ?: return Result.failure(IllegalArgumentException("Invalid key"))
        return Result.success(
            Keys(
                secretKeyHex = bytesToHex(secretBytes),
                publicKeyHex = bytesToHex(pubKeyBytes)
            )
        )
    }

    /** Derive Nostr public key (32-byte x coordinate) from 32-byte secret using secp256k1. */
    private fun secretToPublicKey(secret: ByteArray): ByteArray? {
        return try {
            val curve = org.bouncycastle.asn1.x9.ECNamedCurveTable.getByName("secp256k1") ?: return null
            val bigInt: BigInteger = BigIntegers.fromUnsignedByteArray(secret)
            val point: ECPoint = curve.g.multiply(bigInt).normalize()
            val encoded = point.getEncoded(false)
            if (encoded.size != 65 || encoded[0] != 0x04.toByte()) return null
            encoded.copyOfRange(1, 33)
        } catch (e: Exception) {
            null
        }
    }

    private fun hexToBytes(hex: String): ByteArray? {
        if (hex.length % 2 != 0) return null
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    private fun bytesToHex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }
}
