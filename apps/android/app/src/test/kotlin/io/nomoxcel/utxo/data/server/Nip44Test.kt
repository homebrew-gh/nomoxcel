package io.nomoxcel.utxo.data.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.MessageDigest

/** Expected values made with nostr-tools, from the same conversation key and nonces. */
class Nip44Test {
    private fun hex(s: String) = s.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private val key = hex("36a9d301de27e0848a0b3dee678aa7810f5294cd3e46a2306e21ce7d71068e8a")
    private fun nonce(n: Int) = ByteArray(32) { n.toByte() }
    private fun sha(s: String) = MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    private val short = "AgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBdLZNBKZuTsMJWs9NWf4DJ+dk7+ZSyCvPuSX/MGSzQB7wkqY6l6rNHGVGKd5pRjCWwz4qH1ZiBn0fHL9JGDYeaQt/"

    @Test fun encryptsLikeOtherNostrPrograms() {
        assertEquals(short, Nip44.encrypt("a", key, nonce(1)))
        assertEquals("AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICxG+YjLszgwxFVZAQhhWCPd63c2PgVrdup67E0jz2lVXdFQzFqimkbCYgoKq2rpDdb43gzrd+eKjuykVsVmRZ1csh", Nip44.encrypt("é ünï 🙂", key, nonce(2)))
        assertEquals("AgMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDCYsNQcNO0CsD5im501tYlRHdJTESXq8quqFxP3VOvEm3EnRYakTOpQgE0+f7GDT4zM2h7FPMDrO8ysaaf8tGABZvFJw5Udb1kuMk83TTufaui1HoL5Sbz+Ma6Vn39/VlkHg=", Nip44.encrypt("x".repeat(33), key, nonce(3)))
        assertEquals("43b1f54432d05106d80e284e1a652d318820f8af38548aae2a02cec01f6a8968", sha(Nip44.encrypt("{\"id\":\"1\"}".repeat(40), key, nonce(4))))
        assertEquals("17a01e48ed3a08d143fcbe4442ad430d195f7b666d63754ac8e1c117bc19458b", sha(Nip44.encrypt("y".repeat(5000), key, nonce(5))))
    }

    @Test fun decryptsItAndRefusesWhatWasChanged() {
        assertEquals("a", Nip44.decrypt(short, key))
        assertEquals("y".repeat(5000), Nip44.decrypt(Nip44.encrypt("y".repeat(5000), key), key))
        assertThrows(IllegalArgumentException::class.java) { Nip44.decrypt(short.replace("dLZN", "dLZM"), key) }
        assertThrows(IllegalArgumentException::class.java) { Nip44.decrypt("AgEB", key) }
    }
}
