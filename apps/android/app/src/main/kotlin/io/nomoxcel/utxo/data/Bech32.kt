package io.nomoxcel.utxo.data

/**
 * Minimal Bech32 decode for nsec (Nostr secret key). Decodes "nsec1..." to 32-byte secret.
 * Based on BIP-173 bech32; charset is "qpzry9x8gf2tvdw0s3jn54khce6mua7l".
 */
object Bech32 {
    private const val CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

    fun encode(hrp: String, data: ByteArray): String? {
        val converted = convertBits(data, 8, 5, true) ?: return null
        val checksum = createChecksum(hrp, converted)
        val combined = converted + checksum
        return hrp + "1" + combined.map { CHARSET[it.toInt() and 0xff] }.joinToString("")
    }

    fun decode(bech32: String): Pair<String, ByteArray>? {
        val lower = bech32.lowercase()
        val pos = lower.lastIndexOf('1')
        if (pos < 1 || pos + 7 > lower.length) return null
        val hrp = lower.substring(0, pos)
        val dataPart = lower.substring(pos + 1)
        val values = ByteArray(dataPart.length)
        for (i in dataPart.indices) {
            val idx = CHARSET.indexOf(dataPart[i])
            if (idx < 0) return null
            values[i] = idx.toByte()
        }
        if (!verifyChecksum(hrp, values)) return null
        val data = convertBits(values.copyOfRange(0, values.size - 6), 5, 8, false) ?: return null
        return hrp to data
    }

    private fun polymod(values: ByteArray): Int {
        var chk = 1
        val GEN = intArrayOf(0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3)
        for (v in values) {
            val b = chk shr 25
            chk = (chk and 0x1ffffff) shl 5 xor (v.toInt() and 0xff)
            for (i in 0..4) if ((b shr i) and 1 != 0) chk = chk xor GEN[i]
        }
        return chk
    }

    private fun verifyChecksum(hrp: String, data: ByteArray): Boolean {
        val exp = hrpExpand(hrp) + data
        return polymod(exp) == 1
    }

    private fun createChecksum(hrp: String, data: ByteArray): ByteArray {
        val values = hrpExpand(hrp) + data + ByteArray(6)
        val mod = polymod(values) xor 1
        return ByteArray(6) { i -> ((mod shr (5 * (5 - i))) and 31).toByte() }
    }

    private fun hrpExpand(hrp: String): ByteArray {
        val out = ByteArray(hrp.length * 2 + 1)
        for (i in hrp.indices) {
            out[i] = (hrp[i].code shr 5).toByte()
            out[hrp.length + 1 + i] = (hrp[i].code and 31).toByte()
        }
        return out
    }

    private fun convertBits(data: ByteArray, fromBits: Int, toBits: Int, pad: Boolean): ByteArray? {
        var acc = 0
        var bits = 0
        val result = mutableListOf<Int>()
        val maxv = (1 shl toBits) - 1
        for (value in data) {
            acc = (acc shl fromBits) or (value.toInt() and 0xff)
            bits += fromBits
            while (bits >= toBits) {
                bits -= toBits
                result.add((acc shr bits) and maxv)
            }
        }
        if (pad && bits > 0) result.add((acc shl (toBits - bits)) and maxv)
        else if (bits >= fromBits || ((acc shl (toBits - bits)) and maxv) != 0) return null
        return result.map { it.toByte() }.toByteArray()
    }
}

/**
 * Converts npub (bech32) to 64-char hex for use in Nostr filters. Returns null if not valid npub.
 */
fun npubToHex(npub: String): String? {
    if (!npub.startsWith("npub1", ignoreCase = true)) return null
    val decoded = Bech32.decode(npub) ?: return null
    if (decoded.first != "npub" || decoded.second.size != 32) return null
    return NostrSign.bytesToHex(decoded.second)
}

/**
 * Normalizes pubkey from Amber (may be hex or npub) to 64-char hex for relay filters.
 */
fun amberPubkeyToHex(value: String): String {
    val trimmed = value.trim()
    if (trimmed.length == 64 && trimmed.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return trimmed
    if (trimmed.startsWith("npub1", ignoreCase = true)) return npubToHex(trimmed) ?: trimmed
    return trimmed
}
