package io.nomoxcel.utxo.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

private const val ANDROID_KEYSTORE = "AndroidKeyStore"
private const val KEY_ALIAS = "nomoxcel_utxo_nsec_wrap"
private const val AES_GCM = "AES/GCM/NoPadding"
private const val GCM_TAG_LENGTH_BITS = 128
private const val GCM_IV_LENGTH_BYTES = 12

/**
 * Encrypts/decrypts the nsec with a key stored in Android Keystore.
 * The key never leaves the Keystore; only encrypt/decrypt operations are performed.
 * Used to wrap the nsec before storing in EncryptedSharedPreferences.
 */
object NsecKeystore {

    private fun getOrCreateKey(context: Context): javax.crypto.SecretKey? {
        return try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            (keyStore.getKey(KEY_ALIAS, null) as? javax.crypto.SecretKey)
                ?: run {
                    val keyGen = KeyGenerator.getInstance(
                        KeyProperties.KEY_ALGORITHM_AES,
                        ANDROID_KEYSTORE
                    )
                    val spec = KeyGenParameterSpec.Builder(
                        KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                    )
                        .setKeySize(256)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .build()
                    keyGen.init(spec)
                    keyGen.generateKey()
                }
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Encrypts plaintext with the Keystore key. Returns IV (12 bytes) + ciphertext + tag,
     * so the blob can be stored and later passed to decrypt.
     */
    fun encrypt(context: Context, plaintext: String): ByteArray? {
        val key = getOrCreateKey(context) ?: return null
        return try {
            val cipher = Cipher.getInstance(AES_GCM)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
            iv + ciphertext
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Decrypts a blob produced by encrypt (IV + ciphertext + tag). Returns the nsec string.
     */
    fun decrypt(context: Context, encrypted: ByteArray): String? {
        if (encrypted.size <= GCM_IV_LENGTH_BYTES) return null
        val key = getOrCreateKey(context) ?: return null
        return try {
            val iv = encrypted.copyOfRange(0, GCM_IV_LENGTH_BYTES)
            val ciphertext = encrypted.copyOfRange(GCM_IV_LENGTH_BYTES, encrypted.size)
            val cipher = Cipher.getInstance(AES_GCM)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
            String(cipher.doFinal(ciphertext), Charsets.UTF_8)
        } catch (_: Throwable) {
            null
        }
    }
}
