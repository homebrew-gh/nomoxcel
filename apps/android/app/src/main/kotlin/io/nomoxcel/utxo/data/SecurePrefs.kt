package io.nomoxcel.utxo.data

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private const val PREFS_NAME = "nomoxcel_secure"
private const val KEY_NSEC = "nsec"
private const val KEY_LOCAL_FUNDS = "local_funds"
private const val KEY_LOCAL_SPENDS = "local_spends"
private const val KEY_RELAY_URL = "relay_url"
/** Newline-separated wss:// URLs; primary is first line. Replaces legacy [KEY_RELAY_URL] when set. */
private const val KEY_RELAY_URLS = "relay_urls"
/** When true, trust self-signed / private LAN TLS for wss:// relay URLs (Start9, etc.). */
private const val KEY_RELAY_INSECURE_TLS = "relay_insecure_tls"
private const val KEY_SIGNER_PUBKEY = "signer_pubkey"
private const val KEY_SIGNER_PACKAGE = "signer_package"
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
 * Stores nsec (or Amber signer session) and relay URL. Nsec and signer details
 * are in EncryptedSharedPreferences; relay URL is stored there as well so it's
 * only available after login. Only one auth method is active: either nsec or
 * Amber session. If the encrypted store is corrupted, reads return safe defaults.
 */
class SecurePrefs(context: Context) {

    companion object {
        /** Sentinel value for [getDataRetentionMinutes] meaning "never auto-clear". */
        const val DATA_RETENTION_NEVER: Int = -1

        /** Default retention used on first run and as a safe fallback. */
        const val DATA_RETENTION_DEFAULT_MINUTES: Int = 60
    }

    private val appContext = context.applicationContext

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

    fun hasNsec(): Boolean = withPrefs(false) { it.getString(KEY_NSEC, null)?.isNotBlank() == true }

    /**
     * Returns nsec from storage. If stored under Android Keystore wrap, decrypts and returns.
     * If legacy plain nsec is found, migrates it to Keystore wrap and returns the value.
     */
    fun getNsec(): String? = withPrefs(null) {
        val raw = it.getString(KEY_NSEC, null)?.takeIf { s -> s.isNotBlank() } ?: return@withPrefs null
        val decoded = try {
            android.util.Base64.decode(raw, android.util.Base64.NO_WRAP)
        } catch (_: Throwable) {
            null
        }
        if (decoded != null && decoded.size > 12) {
            NsecKeystore.decrypt(appContext, decoded)?.also { return@withPrefs it }
        }
        if (isLegacyNsecFormat(raw)) {
            setNsec(raw)
            return@withPrefs raw
        }
        return@withPrefs null
    }

    fun setNsec(nsec: String) {
        val trimmed = nsec.trim().take(512)
        if (trimmed.isEmpty()) return
        try {
            val encrypted = NsecKeystore.encrypt(appContext, trimmed)
            val toStore = if (encrypted != null) {
                android.util.Base64.encodeToString(encrypted, android.util.Base64.NO_WRAP)
            } else {
                trimmed
            }
            prefs?.edit()?.also { edit ->
                edit.putString(KEY_NSEC, toStore)
                edit.remove(KEY_SIGNER_PUBKEY)
                edit.remove(KEY_SIGNER_PACKAGE)
                edit.apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    fun clearNsec() {
        try {
            prefs?.edit()?.remove(KEY_NSEC)?.apply()
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    private fun isLegacyNsecFormat(s: String): Boolean {
        return s.startsWith("nsec1", ignoreCase = true) ||
            (s.length == 64 && s.all { c -> c in '0'..'9' || c in 'a'..'f' || c in 'A'..'F' })
    }

    fun hasAmberSession(): Boolean = withPrefs(false) {
        it.getString(KEY_SIGNER_PUBKEY, null)?.isNotBlank() == true &&
            it.getString(KEY_SIGNER_PACKAGE, null)?.isNotBlank() == true
    }

    fun getAmberPubkey(): String? = withPrefs(null) {
        it.getString(KEY_SIGNER_PUBKEY, null)?.takeIf { s -> s.isNotBlank() }
    }

    fun getSignerPackage(): String? = withPrefs(null) {
        it.getString(KEY_SIGNER_PACKAGE, null)?.takeIf { s -> s.isNotBlank() }
    }

    fun setAmberSession(pubkey: String, signerPackage: String) {
        val p = pubkey.trim().take(128)
        val pkg = signerPackage.trim().take(256)
        if (p.isEmpty() || pkg.isEmpty()) return
        try {
            prefs?.edit()?.also { edit ->
                edit.remove(KEY_NSEC)
                edit.putString(KEY_SIGNER_PUBKEY, p)
                edit.putString(KEY_SIGNER_PACKAGE, pkg)
                edit.apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    fun clearAmberSession() {
        try {
            prefs?.edit()?.also { edit ->
                edit.remove(KEY_SIGNER_PUBKEY)
                edit.remove(KEY_SIGNER_PACKAGE)
                edit.apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    fun hasRelayUrl(): Boolean = getRelayUrls().isNotEmpty()

    /** Primary relay (first in [getRelayUrls]); used for reads and display. */
    fun getRelayUrl(): String? = getRelayUrls().firstOrNull()

    /** All relays (primary first). Migrates legacy single [KEY_RELAY_URL] when [KEY_RELAY_URLS] is unset. */
    fun getRelayUrls(): List<String> = withPrefs(emptyList()) { p ->
        val multi = p.getString(KEY_RELAY_URLS, null)?.trim()
        if (!multi.isNullOrEmpty()) {
            return@withPrefs RelayUrlValidator.relayUrlsFromMultiline(multi)
        }
        val legacy = p.getString(KEY_RELAY_URL, null)?.trim()?.take(512)
        if (!legacy.isNullOrEmpty() && RelayUrlValidator.isSafeRelayUrl(legacy)) {
            return@withPrefs listOf(legacy)
        }
        emptyList()
    }

    /**
     * Saves one or more wss:// relay URLs (primary = first). Drops invalid lines; caller should validate in UI first.
     */
    fun setRelayUrls(urls: List<String>) {
        val normalized = RelayUrlValidator.relayUrlsFromMultiline(urls.joinToString("\n"))
        if (normalized.isEmpty()) return
        try {
            prefs?.edit()?.apply {
                putString(KEY_RELAY_URLS, normalized.joinToString("\n"))
                remove(KEY_RELAY_URL)
                apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    fun setRelayUrl(url: String) {
        setRelayUrls(listOf(url))
    }

    fun clearRelayUrl() {
        try {
            prefs?.edit()?.apply {
                remove(KEY_RELAY_URL)
                remove(KEY_RELAY_URLS)
                apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    /**
     * Trust self-signed / private LAN certificates for configured wss:// relays.
     * Only enable for relays you control (e.g. Start9 on your LAN). Default false.
     */
    fun getRelayInsecureTls(): Boolean = withPrefs(false) { p ->
        p.getBoolean(KEY_RELAY_INSECURE_TLS, false)
    }

    fun setRelayInsecureTls(enabled: Boolean) {
        try {
            prefs?.edit()?.putBoolean(KEY_RELAY_INSECURE_TLS, enabled)?.apply()
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    /** Clear only auth credentials. Relay URL, PIN lock, and local funds/spends are preserved. */
    fun logout() {
        try {
            prefs?.edit()?.also { edit ->
                edit.remove(KEY_NSEC)
                edit.remove(KEY_SIGNER_PUBKEY)
                edit.remove(KEY_SIGNER_PACKAGE)
                edit.apply()
            }
        } catch (_: Throwable) {
            deletePrefsFileOnFailure()
        }
    }

    // --- Local funds (merged with relay when relay write not yet available) ---

    private val json = Json { ignoreUnknownKeys = true }

    // Decoded results are cached in memory because [io.nomoxcel.utxo.ui.MainAppScaffold]'s
    // refreshData() calls these on every relay refresh, which previously triggered an
    // EncryptedSharedPreferences read + JSON decode for each call. Writes invalidate via
    // [setLocalFundsCache] / [setLocalSpendsCache].
    @Volatile private var localFundsCache: List<Fund>? = null
    @Volatile private var localSpendsCache: List<Spend>? = null

    fun getLocalFunds(): List<Fund> {
        localFundsCache?.let { return it }
        val loaded = withPrefs(emptyList<Fund>()) {
            val str = it.getString(KEY_LOCAL_FUNDS, null) ?: return@withPrefs emptyList()
            runCatching { json.decodeFromString<List<Fund>>(str) }.getOrElse { emptyList() }
        }
        localFundsCache = loaded
        return loaded
    }

    fun addLocalFund(fund: Fund) {
        val current = getLocalFunds()
        if (current.any { it.id == fund.id }) return
        val updated = current + fund
        try {
            prefs?.edit()?.putString(KEY_LOCAL_FUNDS, json.encodeToString(updated))?.apply()
            localFundsCache = updated
        } catch (_: Throwable) {
            localFundsCache = null
            deletePrefsFileOnFailure()
        }
    }

    fun getLocalSpends(): List<Spend> {
        localSpendsCache?.let { return it }
        val loaded = withPrefs(emptyList<Spend>()) {
            val str = it.getString(KEY_LOCAL_SPENDS, null) ?: return@withPrefs emptyList()
            runCatching { json.decodeFromString<List<Spend>>(str) }.getOrElse { emptyList() }
        }
        localSpendsCache = loaded
        return loaded
    }

    fun addLocalSpend(spend: Spend) {
        val current = getLocalSpends()
        if (current.any { it.id == spend.id }) return
        val updated = current + spend
        try {
            prefs?.edit()?.putString(KEY_LOCAL_SPENDS, json.encodeToString(updated))?.apply()
            localSpendsCache = updated
        } catch (_: Throwable) {
            localSpendsCache = null
            deletePrefsFileOnFailure()
        }
    }

    fun updateLocalSpend(spend: Spend) {
        val current = getLocalSpends()
        if (current.none { it.id == spend.id }) return
        val updated = current.map { if (it.id == spend.id) spend else it }
        try {
            prefs?.edit()?.putString(KEY_LOCAL_SPENDS, json.encodeToString(updated))?.apply()
            localSpendsCache = updated
        } catch (_: Throwable) {
            localSpendsCache = null
            deletePrefsFileOnFailure()
        }
    }

    fun removeLocalSpend(spendId: String) {
        val current = getLocalSpends()
        val updated = current.filter { it.id != spendId }
        if (updated.size == current.size) return
        try {
            prefs?.edit()?.putString(KEY_LOCAL_SPENDS, json.encodeToString(updated))?.apply()
            localSpendsCache = updated
        } catch (_: Throwable) {
            localSpendsCache = null
            deletePrefsFileOnFailure()
        }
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
    // We never persist the user's purchase / UTXO / spend list to disk. The "auto-clear" feature
    // is therefore enforced by tracking when the user last backgrounded the main UI; on the next
    // resume, if more than [getDataRetentionMinutes] have elapsed, the in-memory state is wiped
    // and a fresh relay fetch is triggered. Both values live in [EncryptedSharedPreferences] so
    // they survive process death — without that, an OS-killed process would silently bypass the
    // user's configured window.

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
