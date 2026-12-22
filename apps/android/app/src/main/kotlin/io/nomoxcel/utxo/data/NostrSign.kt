package io.nomoxcel.utxo.data

import org.bouncycastle.util.BigIntegers
import java.math.BigInteger
import java.security.MessageDigest

/**
 * BIP-340 Schnorr signing for Nostr (secp256k1). Used for NIP-42 relay auth and (future) event publishing.
 */
object NostrSign {
    private val SECP256K1_N = BigInteger("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16)

    /** Sign 32-byte message (e.g. event id) with 32-byte secret key. Returns 64-byte signature (r || s). */
    fun sign(secretKeyBytes: ByteArray, messageHash32: ByteArray): ByteArray {
        require(secretKeyBytes.size == 32 && messageHash32.size == 32)
        val curve = org.bouncycastle.asn1.x9.ECNamedCurveTable.getByName("secp256k1") ?: throw IllegalStateException("secp256k1")
        val d = BigIntegers.fromUnsignedByteArray(secretKeyBytes)
        require(d.signum() > 0 && d < SECP256K1_N)

        val pubPoint = curve.g.multiply(d).normalize()
        val pubKeyXBytes = bigIntegerTo32Bytes(pubPoint.affineXCoord.toBigInteger())

        val aux = ByteArray(32) { 0 }
        var kBytes = taggedHash("BIP0340/nonce", aux + secretKeyBytes + messageHash32)
        var k = BigIntegers.fromUnsignedByteArray(kBytes).mod(SECP256K1_N)
        if (k == BigInteger.ZERO) {
            aux[0] = 1
            kBytes = taggedHash("BIP0340/nonce", aux + secretKeyBytes + messageHash32)
            k = BigIntegers.fromUnsignedByteArray(kBytes).mod(SECP256K1_N)
        }

        var R = curve.g.multiply(k).normalize()
        if (R.affineYCoord.toBigInteger().testBit(0)) {
            k = SECP256K1_N.subtract(k)
            R = curve.g.multiply(k).normalize()
        }
        val r = bigIntegerTo32Bytes(R.affineXCoord.toBigInteger())

        val eBytes = taggedHash("BIP0340/challenge", r + pubKeyXBytes + messageHash32)
        val e = BigIntegers.fromUnsignedByteArray(eBytes).mod(SECP256K1_N)

        val s = k.add(e.multiply(d)).mod(SECP256K1_N)
        return r + bigIntegerTo32Bytes(s)
    }

    private fun taggedHash(tag: String, msg: ByteArray): ByteArray {
        val h = MessageDigest.getInstance("SHA-256")
        val tagHash = h.digest(tag.toByteArray(Charsets.UTF_8))
        h.update(tagHash)
        h.update(tagHash)
        h.update(msg)
        return h.digest()
    }

    private fun bigIntegerTo32Bytes(n: BigInteger): ByteArray {
        val bytes = n.toByteArray()
        return when {
            bytes.size > 32 -> bytes.copyOfRange(bytes.size - 32, bytes.size)
            bytes.size < 32 -> ByteArray(32 - bytes.size) { 0 } + bytes
            else -> bytes
        }
    }

    fun bytesToHex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }
}
