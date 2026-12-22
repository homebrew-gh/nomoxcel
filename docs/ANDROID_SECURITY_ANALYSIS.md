# Android App Security Analysis

**Classification:** Senior security researcher review  
**Scope:** Private financial data protection and leakage resistance  
**App:** nomoxcel-utxo (Android)

This document assesses whether the Android application is designed to minimize or eliminate the ability for financial data (UTXOs, purchases, spends, cost basis, relay URLs, Nostr keys) to leak. Findings are grouped into **Good**, **Okay**, and **Ugly**, with concrete fixes where applicable.

---

## The Good

### 1. Sensitive data at rest is encrypted

- **Nostr secret (nsec)**, relay URL, Amber session (pubkey + package), **local funds**, **local spends**, and **app PIN** (salt + hash only) are stored in **EncryptedSharedPreferences** (AES256-SIV for keys, AES256-GCM for values).
- Master key uses `MasterKey.KeyScheme.AES256_GCM`; on supported devices this can be backed by Android Keystore, reducing exposure of the encryption key.
- Single prefs file `nomoxcel_secure`; on corruption the code attempts to delete the file and start clean rather than failing open with plaintext.

**Verdict:** Strong. No plaintext secrets or financial records in app storage.

### 2. Backup disabled

- `AndroidManifest.xml`: `android:allowBackup="false"`. User data is not included in Android Backup, so backup/restore or ADB backup cannot exfiltrate app data to Google or a backup destination.

**Verdict:** Correct for a financial app.

### 3. Cleartext traffic disabled

- `android:usesCleartextTraffic="false"`. All HTTP/WS is blocked; only HTTPS/WSS can be used, reducing risk of sending data unencrypted on the wire.

**Verdict:** Good baseline.

### 4. Relay URL policy

- **RelayUrlValidator** enforces **wss:// only**; ws:// is rejected with a clear warning that it would send private data unencrypted.
- UI (RelaySetupScreen) warns against using public relays for sensitive financial data.

**Verdict:** Aligns with “no plaintext on the wire” for user data.

### 5. Data in transit to relay

- All app payloads (purchases, UTXOs, spends, etc.) are **NIP-44 encrypted** before publish. Relay sees only ciphertext and event metadata (kind, author pubkey, d-tag).
- NIP-44 implementation uses standard primitives (secp256k1 ECDH, HKDF, ChaCha20, HMAC-SHA256), with constant-time MAC comparison to reduce timing side channels.

**Verdict:** Relay and network observers cannot read financial content.

### 6. No telemetry or third-party analytics

- No analytics SDKs, crash reporters, or ad libraries. Price is fetched from public APIs (CoinGecko, Binance) with no user identifiers.

**Verdict:** No intentional data exfiltration to third parties.

### 7. Amber (NIP-55) path

- When using Amber signer, the **Nostr private key never enters the app**. Decrypt/sign are done via intents to the signer; only ciphertext or unsigned event JSON is sent, and plaintext/signed event is returned in the activity result (process-local).

**Verdict:** Reduces exposure of the key to this app’s process and storage.

### 8. PIN lock and app backgrounding

- Optional app PIN with salt + hash stored (not plain PIN). On `onPause` when PIN lock is enabled, the app requires PIN again before showing main content, limiting exposure when the app is in the background.

**Verdict:** Reasonable defense against casual shoulder-surfing or brief device access.

### 9. Minimal permissions

- Only **INTERNET** is declared. No contacts, storage, camera, or other sensitive permissions.

**Verdict:** Small attack surface from permissions.

### 10. No obvious logging of secrets

- No `Log.*`, `println`, or `Toast` of nsec, relay URL, or decrypted content in the reviewed code paths. Exceptions in relay/NIP-44 paths are swallowed or returned as `Result` without logging payloads.

**Verdict:** No clear logging-based leakage.

---

## The Okay

### 1. ~~Nostr key not in Android Keystore directly~~ **FIXED**

- **Current:** nsec is now wrapped with an Android Keystore key (alias `nomoxcel_utxo_nsec_wrap`). The Keystore key encrypts/decrypts the nsec; the encrypted blob is stored in EncryptedSharedPreferences. Decrypting incoming relay data is unchanged: the app decrypts the blob with the Keystore key to get the nsec, then uses it for NIP-44. Legacy plain nsec is migrated on first read. If Keystore is unavailable, the app falls back to storing nsec in EncryptedSharedPreferences as before.
- **SECURITY.md** says “prefer Android Keystore for the Nostr key.” Using a Keystore-backed key to wrap or derive the key used for NIP-44 would align with that and can improve key isolation (e.g. no key material in app backup if backup were ever enabled, and stronger binding to the device/session).

**Fix (optional):** Introduce an Android Keystore key (e.g. AES or EC) used only to encrypt/decrypt the nsec (or a key derived from it) in EncryptedSharedPreferences, so the raw nsec is never stored even in encrypted prefs; only Keystore holds the key that protects it. Document the key alias and purpose.

### 2. PIN hashing is SHA-256(salt \|\| pin)

- PIN is 4–12 digits; storage is salt + SHA-256 hash. SHA-256 is fast, so if an attacker obtained the encrypted prefs file and the Master Key (e.g. from a rooted device or key extraction), offline brute force over 4–12 digit PINs is feasible.
- Trade-off: PIN is a convenience lock, not the only secret; the main secret is nsec (or Amber). Strengthening PIN storage is still recommended.

**Fix:** Use a key-derivation function with cost (e.g. PBKDF2-HMAC-SHA256 or Argon2) with a reasonable iteration count or memory cost so that brute-forcing the PIN is slower. Keep salt + single-purpose KDF.

### 3. Release build has no code obfuscation

- `isMinifyEnabled = false` for release. Bytecode is not obfuscated, so reverse engineering is easier. This does not by itself leak data, but it makes it easier to find and abuse any remaining leakage or crypto misuse.

**Fix:** Enable R8/ProGuard for release with careful keep rules so that NIP-44, SecurePrefs, and relay logic are not broken. Run full regression tests. Optionally add obfuscation to make casual reverse engineering harder (not a substitute for secure design).

### 4. Decrypted data lives in process memory

- After fetch, decrypted lists (purchases, UTXOs, spends, etc.) live in Kotlin/Compose state and in-memory structures for the lifetime of the app. This is normal but means a full memory dump (e.g. root, debugger, or forensic capture) could expose them.

**Mitigation:** Already minimal storage of secrets; PIN lock on background reduces casual exposure. For very high threat models, consider clearing or not caching decrypted data when the app goes to background (trade-off: UX and performance). No code change suggested here unless you target high-assurance.

### 5. Theme preference in plain SharedPreferences

- `ThemePreference` uses a separate, non-encrypted `SharedPreferences` file for theme (light/dark/system). No financial or identity data.

**Verdict:** Acceptable; consider documenting that only non-sensitive UI preferences go there.

### 6. Price API calls

- BtcPriceService calls CoinGecko and Binance over HTTPS. No user identifiers are sent. Only metadata (e.g. hostnames) could be visible to a network observer.

**Verdict:** Low risk; no fix required unless you add cert pinning (see below).

---

## The Ugly

### 1. ~~Screenshots and recents can capture financial data~~ **FIXED**

- **MainActivity** now sets `FLAG_SECURE` in `onCreate`, so the entire app window blocks screenshots and recents capture. The system can take screenshots and include the app in the “recent apps” overview; both can show balances, UTXO lists, or other financial data.

**Fix:** Call `window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)` (or the Compose/WindowCompat equivalent) for the activity that displays financial data so screenshots and recents are blocked. Apply as soon as the user is in the “main app” (after login/relay setup), and consider keeping it for PIN and login screens as well.

### 2. No certificate pinning for relay or price APIs

- OkHttpClient is built with defaults. TLS is used (wss://, https://) but there is no certificate or public-key pinning. A machine-in-the-middle (e.g. corporate proxy, compromised CA, or local proxy) could intercept relay or price traffic. For relay, they would still see only NIP-44 ciphertext and metadata; for price, they see API requests/responses.

**Fix (relay):** Add a network security config and pin the relay host’s certificate or public key (e.g. in `network_security_config.xml` with `<pin-set>`). This is especially important if the relay is a fixed, user-configured host. Document how to update pins when the relay cert rotates.

**Fix (price, optional):** If you want to harden price fetching, pin CoinGecko/Binance or use a single pinned endpoint; otherwise accept that price is non-sensitive and TLS is sufficient for many environments.

### 3. ~~Nsec entered and held in a composable text field~~ **FIXED**

- LoginScreen now uses `remember` (not `rememberSaveable`) for the nsec field, and clears the nsec state immediately after a successful `onNsecSubmit` so it is not retained in composable state.

### 4. Amber intent data in URI

- AmberSigner passes ciphertext and unsigned event JSON in the intent URI: `Uri.parse("nostrsigner:${Uri.encode(ciphertext, "UTF-8")}")`. URIs can appear in logs (e.g. intent logs, bug reports) or in the recent-task metadata. Ciphertext is not plaintext, but it is sensitive (same ciphertext under same key could be replayed; metadata might leak).

**Fix:** Prefer passing ciphertext/signing payload via Intent extras (e.g. `intent.putExtra(...)`) rather than in the URI, and avoid putting decrypted content in any Intent. If the signer contract requires URI, document the risk and consider minimal logging on the signer side.

### 5. MainActivity is exported

- `android:exported="true"` is required for the launcher activity. That’s normal, but it means other apps can start the activity (possibly with extras). The app does not appear to process arbitrary intent extras for sensitive operations; if it did, that could be a vector.

**Fix:** Ensure no exported activity or receiver uses intent extras to load financial data or change security state. Add an explicit intent filter and/or document that the launcher does not accept external extras for sensitive actions. If you add other exported components, restrict them and validate all inputs.

---

## Summary Table

| Area                 | Good | Okay | Ugly |
|----------------------|------|------|------|
| Storage (secrets)    | ✓ Encrypted prefs, no backup | Keystore for nsec optional | — |
| Storage (financial)   | ✓ Encrypted with secrets | — | — |
| Transport (relay)    | ✓ wss only, NIP-44 | — | Certificate pinning missing |
| Transport (price)    | ✓ HTTPS only | — | Optional pinning |
| UI / device          | — | — | FLAG_SECURE not set |
| PIN                  | ✓ Salt + hash | SHA-256 only (fast) | KDF recommended |
| Logging              | ✓ No sensitive logs | — | — |
| Intents / nsec input | — | — | nsec in saveable; Amber data in URI |
| Build / release      | — | Minify off | — |

---

## Recommended Fixes (Priority Order)

1. **High:** Set **FLAG_SECURE** on the window for the main (and optionally login/PIN) screens to prevent screenshots and recents capture.
2. **High:** Stop using **rememberSaveable** for the nsec input; clear nsec from state after saving to SecurePrefs.
3. **Medium:** Add **certificate or public-key pinning** for the user’s relay (and optionally for price API) via a network security config.
4. **Medium:** Harden **PIN storage** with PBKDF2 or Argon2 (with iterations/memory cost) instead of plain SHA-256(salt \|\| pin).
5. **Low:** Prefer **Intent extras** for Amber signer payloads instead of URI-encoded data where the signer allows.
6. **Low:** Enable **minification** (and optionally obfuscation) for release builds with safe keep rules and full testing.
7. ~~**Optional:** Move nsec protection to an **Android Keystore**-backed key~~ **DONE:** Nsec is now encrypted with a key in Android Keystore (alias `nomoxcel_utxo_nsec_wrap`); the encrypted blob is stored in EncryptedSharedPreferences. Decryption of incoming relay data is unchanged.

---

## Conclusion

The app is **designed with a strong security baseline**: sensitive data at rest is encrypted, backup is off, cleartext traffic is disabled, relay content is NIP-44 encrypted, and there is no telemetry. The main gaps are **exposure through screenshots/recents (FLAG_SECURE)**, **nsec in saveable state and Amber data in URIs**, and **lack of certificate pinning** for the relay. Addressing the high- and medium-priority items would materially reduce the risk of financial data leakage from the device and in transit.
