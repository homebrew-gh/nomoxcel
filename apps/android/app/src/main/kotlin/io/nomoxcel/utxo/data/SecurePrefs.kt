package io.nomoxcel.utxo.data

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

private const val PREFS_NAME = "nomoxcel_secure"
private val OLD_KEYS = listOf("nsec", "local_funds", "local_spends", "relay_url", "relay_urls", "relay_insecure_tls", "signer_pubkey", "signer_package")
private const val KEY_PIN_LOCK_ENABLED = "pin_lock_enabled"
private const val KEY_PIN_SALT = "pin_salt"
private const val KEY_PIN_HASH = "pin_hash"
private const val PIN_LENGTH_MIN = 4
private const val PIN_LENGTH_MAX = 12

/** Auto-clear cached data after the user backgrounds the app for this many minutes. */
private const val KEY_DATA_RETENTION_MINUTES = "data_retention_minutes"

/** Wall-clock millis when the user last backgrounded the app while logged into the main UI. */
private const val KEY_BACKGROUNDED_AT_MILLIS = "backgrounded_at_millis"

/**
 * The PIN lock and how long the phone's copy is kept, in EncryptedSharedPreferences. If that store is
 * corrupted, reads return safe defaults.
 */
class SecurePrefs(context: Context) {

    companion object {
        /** Sentinel value for [getDataRetentionMinutes] meaning "never auto-clear". */
        const val DATA_RETENTION_NEVER: Int = -1

        /** Default retention used on first run and as a safe fallback. */
        const val DATA_RETENTION_DEFAULT_MINUTES: Int = DATA_RETENTION_NEVER
    }

    private val appContext = context.applicationContext
    private val oldOutbox = java.io.File(appContext.filesDir, "relay_publish_outbox.json")

    private val prefs = try {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    } catch (_: Throwable) {
        // Corrupted or incompatible storage: delete the prefs file so next launch can create a fresh one.
        try {
            appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
            @Suppress("DEPRECATION")
            java.io.File(appContext.applicationInfo.dataDir + "/shared_prefs/" + PREFS_NAME + ".xml").delete()
        } catch (_: Throwable) { }
        null
    }

    private fun <T> withPrefs(default: T, block: (android.content.SharedPreferences) -> T): T {
        val p = prefs ?: return default
        return try {
            block(p)
        } catch (_: Throwable) {
            default
        }
    }

    /** If a write fails, we try to delete the prefs file so the next launch can start clean. */
    private fun deletePrefsFileOnFailure() {
        try {
            @Suppress("DEPRECATION")
            java.io.File(appContext.applicationInfo.dataDir + "/shared_prefs/" + PREFS_NAME + ".xml").delete()
        } catch (_: Throwable) { }
    }

    // --- What the app left behind from before it had a server ---

    /** The relay app's secret key, relay list and unsent changes. This app reads none of them. */
    fun hasOldFiles(): Boolean = withPrefs(false) { p -> OLD_KEYS.any(p::contains) } || oldOutbox.exists()

    fun removeOldFiles() {
        prefs?.edit()?.also { edit -> OLD_KEYS.forEach(edit::remove) }?.commit()
        oldOutbox.delete()
    }

    // --- App PIN lock (separate from device PIN) ---

    fun isPinLockEnabled(): Boolean = withPrefs(false) { it.getBoolean(KEY_PIN_LOCK_ENABLED, false) }

    fun setPinLockEnabled(enabled: Boolean) {
        try {
            prefs?.edit()?.putBoolean(KEY_PIN_LOCK_ENABLED, enabled)?.apply()
            if (!enabled) {
                prefs?.edit()?.remove(KEY_PIN_SALT)?.remove(KEY_PIN_HASH)?.apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    /** True if a PIN has been set (even if lock is currently disabled). */
    fun hasPinSet(): Boolean = withPrefs(false) { p ->
        val hash = p.getString(KEY_PIN_HASH, null)
        if (hash.isNullOrBlank()) return@withPrefs false
        !p.getString(KEY_PIN_SALT, null).isNullOrBlank()
    }

    /**
     * Set or change the app PIN. Caller must pass a non-empty PIN (digits only, 4–12 chars).
     * Stores only a salt and hash; never stores the plain PIN.
     */
    fun setPin(pin: String): Boolean {
        val cleaned = pin.trim().filter { it.isDigit() }
        if (cleaned.length !in PIN_LENGTH_MIN..PIN_LENGTH_MAX) return false
        val salt = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }
        val hash = pinHash(cleaned, salt)
        val saltHex = salt.joinToString("") { "%02x".format(it) }
        val hashHex = hash.joinToString("") { "%02x".format(it) }
        return try {
            prefs?.edit()?.apply {
                putString(KEY_PIN_SALT, saltHex)
                putString(KEY_PIN_HASH, hashHex)
                putBoolean(KEY_PIN_LOCK_ENABLED, true)
                apply()
            }
            true
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
            false
        }
    }

    /** Verify the entered PIN. Returns true if it matches the stored PIN. */
    fun verifyPin(pin: String): Boolean {
        val (saltHex, storedHashHex) = withPrefs(null to null) {
            it.getString(KEY_PIN_SALT, null) to it.getString(KEY_PIN_HASH, null)
        }
        if (saltHex == null || storedHashHex == null) return false
        val salt = hexToBytes(saltHex) ?: return false
        val storedHash = hexToBytes(storedHashHex) ?: return false
        val computed = pinHash(pin.filter { it.isDigit() }, salt)
        return computed.size == storedHash.size && computed.indices.all { computed[it] == storedHash[it] }
    }

    private fun pinHash(pin: String, salt: ByteArray): ByteArray {
        val md = java.security.MessageDigest.getInstance("SHA-256")
        md.update(salt)
        md.update(pin.toByteArray(Charsets.UTF_8))
        return md.digest()
    }

    private fun hexToBytes(hex: String): ByteArray? {
        if (hex.length % 2 != 0) return null
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    // --- Auto-clear cached data ----------------------------------------------------------------
    //
    // The phone keeps a sealed copy of the records, so that they can be read away from the server. A
    // person who would rather not have it there can have it removed after some time away from the app:
    // the time of leaving is kept here, because it has to outlive the process.

    /** User-chosen minutes; [DATA_RETENTION_NEVER] disables auto-clear. */
    fun getDataRetentionMinutes(): Int = withPrefs(DATA_RETENTION_DEFAULT_MINUTES) {
        it.getInt(KEY_DATA_RETENTION_MINUTES, DATA_RETENTION_DEFAULT_MINUTES)
    }

    fun setDataRetentionMinutes(minutes: Int) {
        try {
            prefs?.edit()?.putInt(KEY_DATA_RETENTION_MINUTES, minutes)?.apply()
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    /** Wall-clock millis written on the last [android.app.Activity.onPause]; 0 if not set. */
    fun getBackgroundedAtMillis(): Long = withPrefs(0L) {
        it.getLong(KEY_BACKGROUNDED_AT_MILLIS, 0L)
    }

    fun setBackgroundedAtMillis(timestampMillis: Long) {
        try {
            prefs?.edit()?.putLong(KEY_BACKGROUNDED_AT_MILLIS, timestampMillis)?.apply()
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    fun clearBackgroundedAtMillis() {
        try {
            prefs?.edit()?.remove(KEY_BACKGROUNDED_AT_MILLIS)?.apply()
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }
}
