# The Android app's security

How the app keeps the owner's records private, and what it doesn't protect against. It was rewritten when
the app moved from relays to NoMoXcel's own server; the analysis of the relay app is in this file's history.

## What is on the phone

| What | Where | Protection |
|---|---|---|
| A copy of the records, and changes not yet sent | `files/records.sealed` | AES-256-GCM, with a key made in the Android Keystore that can't leave it |
| The session token and the server's address | EncryptedSharedPreferences | AES-256-GCM, with its master key in the Keystore |
| The app PIN | EncryptedSharedPreferences | Salt and SHA-256 only |
| Bitcoin prices | `files/btc_prices.json` | None: they are public |
| Light or dark theme | SharedPreferences | None |

- **No Nostr secret key.** Signing in with Nostr is one signed challenge from Amber or a remote signer. The
  app has nowhere to type a secret key.
- **What the relay app left** (its secret key, relay addresses and unsent changes) stays sealed and unread
  until the owner picks **Remove old key** in Settings. It may be the last copy of a key, so nothing removes
  it unasked, and the app says so first.
- Logging out removes the copy, the unsent changes (after a warning) and the token. Signing in as someone
  else asks before it drops another person's unsent changes. A setting removes the
  copy after a chosen time away from the app.
- Backups are off (`allowBackup="false"`), and the only permissions are `INTERNET` and `CAMERA`. The camera is
  asked for when someone taps **Scan the code**, and only used on that screen.

## What leaves the phone

| To | What | When |
|---|---|---|
| Your server | Everything the app reads and saves, and prices | Always over HTTPS |
| `mempool.space` | A request for the block height, fees and hashrate. No address, transaction or record | The network page |
| The relays named in a signer link | Encrypted messages to the signer (NIP-44): a sign-in challenge | Only while signing in with that link |

There is no telemetry and no crash reporting.

## Scanning the server's address

- The picture is read on the phone by ZXing, which reports nothing. No picture is kept.
- A code is untrusted: only one `https://` address is accepted, everything after its host and port is dropped,
  and the person sees it before anything is sent. The first request is the health check, without a token.
- A new address never gets the old sign-in. The person signs in again, and what is on the phone waits for them.
- WireGuard's code holds a private key. It is recognized, turned away and not kept, shown or logged.

## Trusting the server

- Cleartext is off for the whole app (`network_security_config.xml`), and an address must be `https://`.
- A Start9 signs its own certificates, so the app accepts certificate authorities that **the owner
  installed** on the phone, as well as the system's. No screen or setting skips the check. When the
  certificate isn't trusted, the app says so and gives the steps.
- The cost: anyone who can install a certificate authority on the phone could read the app's traffic. That
  takes the unlocked phone, and Android shows a warning for it.

## On the screen

- `FLAG_SECURE` blocks screenshots and hides the app among recent apps.
- An optional PIN is asked for when the app comes back.

## Known limits

1. **The PIN is a light lock.** SHA-256 of 4 to 12 digits is quick to guess for someone who can already read
   the app's sealed files. The phone's own lock is the real protection.
2. **An unlocked, rooted phone** can read the records from memory, or use the keystore key.
3. **Release builds aren't minified.** The code is public, so this hides nothing.
4. **Amber's fallback puts the challenge in a link** (`nostrsigner:`), which system logs may keep. It is
   good once, for one minute, for one server.
