# NoMoXcel

Bitcoin UTXO and cost-basis tracker. Syncs metadata through your own
NIP-42 authenticated Nostr relay, with NIP-44 end-to-end encryption. Use the
same Nostr keypair on Linux, Android, and this web service to see one
encrypted UTXO list everywhere.

## What this package does

- Stores your Nostr secret key (nsec) **encrypted at rest** on your Start9
  server using a passphrase only you know.
- Decrypts the key into RAM only after you unlock with the passphrase, and
  zeroes it out on lock or after 15 minutes of inactivity.
- Connects to your Nostr relay over `wss://`, authenticates with NIP-42 when
  required, and syncs purchases, spends, UTXOs, wallets, and funds (kind
  30078, NIP-44 encrypted).
- Provides Summary metrics and a holdings chart, plus Buy/Spend and UTXO
  management (add, edit, delete) in the web UI.

## What this package does **not** do

- It does **not** store, transmit, or derive Bitcoin private keys or seeds.
- It does **not** run a Nostr relay. Use a separate Start9 package (e.g.
  strfry) or any external NIP-42-capable relay for that.
- It does **not** connect to your Bitcoin node yet (chain verification is
  planned for a future release).

## Troubleshooting

**Web UI health check: “not ready”**

The server must bind port 3000 inside the container. In StartOS → **NoMoXcel** → **Logs**,
look for startup errors (permission denied on `/data`, missing libraries, or bind failures).
Restart the service after updating the package.

**Firefox shows “Secure Connection Failed” but other StartOS services work**

Your Root CA trust is fine. That error usually means this service is **not actually serving
HTTPS yet** — often because the app never started (health check still failing). Fix the
health check / logs first; the browser error should clear once the Web UI is **ready**.

**Relay fetch failed / “Name or service not known”**

Your browser can use `wss://your-server.local:64644` (LAN + TLS). **This service runs
inside a StartOS container** — it cannot use mDNS (`.local`) and the LAN port is not the
same as the relay’s internal port.

Install **Nostr RS Relay** (or another relay package) on StartOS. NoMoXcel declares it as
an optional dependency and, when installed, connects internally at
`ws://nostr-rs-relay.startos:8080` even if you entered a `.local` URL during setup.

If you use a **different** relay package, open **Settings** and set the internal URL
directly, e.g. `ws://your-relay-package.startos:PORT` (from that package’s interface
panel — usually `ws://`, not the LAN `wss://` link).

## Browser access (Firefox on Linux)

StartOS serves the Web UI over **HTTPS** with your server's private Root CA. Firefox
does **not** use the OS certificate store by default, which causes:

> Secure Connection Failed — the authenticity of the received data could not be verified

**Fix (once per PC):**

1. Download your server's Root CA (StartOS → **About this Server**, or open
   `http://YOUR-SERVER-NAME.local` — note **http**, not https).
2. Trust it on Linux (Pop/Ubuntu example):

   ```bash
   hostname=YOUR-SERVER-NAME
   sudo mkdir -p /usr/share/ca-certificates/start9
   sudo cp ~/Downloads/${hostname}.crt /usr/share/ca-certificates/start9/
   sudo bash -c "echo 'start9/${hostname}.crt' >> /etc/ca-certificates.conf"
   sudo update-ca-certificates
   ```

3. In Firefox: open `about:config`, set `security.enterprise_roots.enabled` to
   **true**, then restart Firefox.

Official guide: [Trusting Your Root CA](https://docs.start9.com/start-os/0.4.0.x/trust-ca.html)

Open the Web UI using the **HTTPS link shown in StartOS** for this service (a port on
your server hostname). Do not use a raw `http://IP:3000` URL — that bypasses StartOS
TLS termination.

## Setup

1. Install and configure a **Nostr relay** reachable from this server (`wss://`).
   See **Relay / “internal error”** under Troubleshooting if data will not load.
2. Open the **Web UI** from the Start9 app launcher (embedded in the StartOS
   dashboard). If your browser shows a framing error, use **Open in new tab**
   on the interface link instead.
3. On first launch:
   - Paste your Nostr secret key (`nsec1…`).
   - Choose a passphrase. **There is no recovery for this passphrase** — if
     you lose it, log out and set up again with your nsec, or reset package data.
   - Enter your relay's `wss://` URL (browser/LAN `.local` URLs are rewritten
     to `.startos` inside the container; you can also use the relay package's
     internal URL from its StartOS interface panel).
4. Unlock on each visit. Your purchases and UTXOs load from the relay.

## Session controls

- **Lock now** (header or Settings): clears the decrypted key from memory;
  encrypted nsec stays on disk.
- **Log out and remove key** (Settings): passphrase + type `DELETE` to wipe
  the sealed nsec from this server. Your data on the relay is unchanged.
- Automatic lock after 15 minutes of inactivity.

## Data

All package data lives on the persistent volume mounted at `/data`:

- `state.json` — sealed nsec (Argon2id + XChaCha20-Poly1305) and relay URLs.
- `cookie.key` — session cookie signing key.
- Optional BTC price history cache when Bitbo or other sources are used.

Backups capture this volume. Use **Log out and remove key** to wipe only the
local key, or uninstall/reset the package to clear all local state.

## Security notes

- The web UI is served over Start9 LAN HTTPS and Tor. Passphrase unlock is
  required on top of that.
- The decrypted nsec never touches disk and never leaves this server.
- Sessions use signed cookies (`HttpOnly`, `Secure`, `SameSite=Strict`).

See `docs/WEB_APP.md` in the project repository for the full threat model.
