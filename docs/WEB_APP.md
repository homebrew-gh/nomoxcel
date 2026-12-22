# Web app (Start9 package)

NoMoXcel's web variant lives under [`apps/web/`](../apps/web/) and packages
into a Start9 (`.s9pk`) bundle from [`packages/start9/`](../packages/start9/).
This doc captures the architecture, the threat model, and the build/install
flow for the **skeleton** release. NIP-19 nsec parsing, NIP-44 encrypt/decrypt,
and auth-aware kind-30078 relay helpers are wired in the backend; the purchases
/ spends / UTXOs / summary / tax screens still land in follow-up PRs.

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the Linux/Android clients fit
together; this doc is the web-specific complement.

## Architecture

Server-held nsec, encrypted at rest. The Start9 package is the user's own
server, so we trade strict-self-custody (browser-only key) for the simpler
"any browser can connect" UX. The encrypted blob and the in-memory key both
live on the same trusted host.

```
┌────────────┐  HTTPS (StartOS LAN cert + Tor) ┌───────────────────────────┐
│  Browser   │◄───────────────────────────────►│  Start9 package           │
│  (SPA)     │  cookie session (signed)        │                           │
└────────────┘                                 │  ┌──────────────────────┐ │
                                                │  │ Axum HTTP server     │ │
                                                │  │  - /api/auth/*       │ │
                                                │  │  - /api/settings/*   │ │
                                                │  │  - SPA static + fallback │
                                                │  └────────┬─────────────┘ │
                                                │           │               │
                                                │   in-memory secret        │
                                                │   (Zeroizing<Vec<u8>>)    │
                                                │           │               │
                                                │  ┌────────▼─────────────┐ │
                                                │  │ /data/state.json     │ │
                                                │  │  Argon2id + XChaCha20│ │
                                                │  │  -Poly1305 sealed    │ │
                                                │  │  nsec                │ │
                                                │  └──────────────────────┘ │
                                                └────────────┬──────────────┘
                                                             │
                                                             ▼
                                                ┌──────────────────────┐
                                                │  Your Nostr relay    │
                                                │  wss://, NIP-42 AUTH │
                                                │  (kind 30078,        │
                                                │   NIP-44 encrypted)  │
                                                └──────────────────────┘
```

The relay leg uses the same `nostr` / `nostr-sdk` path as the Linux client:
the backend connects with the user's keys, responds to NIP-42 AUTH when relays
request it, fetches kind-30078 events for the user's pubkey, and decrypts
content with NIP-44 encrypt-to-self.

## Components

| Component        | Location                                          | Purpose                                                                |
|------------------|---------------------------------------------------|------------------------------------------------------------------------|
| Frontend (SPA)   | [`apps/web/web/`](../apps/web/web/)               | React + Vite + TypeScript + Tailwind. JetBrains Mono for figures.      |
| Backend          | [`apps/web/server/`](../apps/web/server/)         | Rust + Axum. Sessions, sealed-state persistence, static SPA serving.   |
| OCI image        | [`apps/web/Dockerfile`](../apps/web/Dockerfile)   | Multi-stage: node build -> rust build -> debian:bookworm-slim runtime. |
| Start9 package   | [`packages/start9/`](../packages/start9/)         | Manifest, instructions, icon, Makefile, `start-sdk pack` entry point.  |

## On-disk state

Everything persistent lives on the Start9 volume mounted at `/data` inside the
container (`./data` for local dev). Two files:

| File                | Mode | Contents                                                                          |
|---------------------|------|-----------------------------------------------------------------------------------|
| `state.json`        | 0600 | `{ v, sealed: { salt_b64, nonce_b64, ciphertext_b64 }, relay_url, npub }`         |
| `cookie.key`        | 0600 | 64 random bytes used to sign session cookies (regenerated if missing/truncated).  |

Atomic writes: every save uses a `*.tmp` sibling + `rename(2)` so a crash
mid-write can't leave a half-written state behind.

### Sealing

- **Key derivation:** Argon2id, m=64 MiB, t=3, p=1, output 32 bytes.
  Implemented in [`apps/web/server/src/crypto.rs`](../apps/web/server/src/crypto.rs).
- **AEAD:** XChaCha20-Poly1305 with a fresh random 24-byte nonce per write.
- **Salt:** Fresh random 16 bytes per setup. (A passphrase change rolls salt
  + nonce, both of which are stored alongside the ciphertext.)

The plaintext nsec is held in memory inside `Zeroizing<Vec<u8>>` and zeroed on
lock, idle timeout, drop, and process exit. Nothing else writes the secret to
disk, swap, or logs.

## HTTP surface (skeleton)

| Method | Path                  | Auth   | Body / Returns                                                                   |
|--------|-----------------------|--------|----------------------------------------------------------------------------------|
| GET    | `/api/health`         | none   | `{ ok: true }`                                                                   |
| GET    | `/api/auth/status`    | none   | `{ has_state, unlocked, npub?, relay_url? }`                                     |
| POST   | `/api/auth/setup`     | none   | `{ nsec, passphrase, relay_url }` -> 200 + session cookie. 409 if already setup. |
| POST   | `/api/auth/unlock`    | none   | `{ passphrase }` -> 200 + session cookie. 401 on bad passphrase.                 |
| POST   | `/api/auth/lock`      | none   | Zeroizes in-memory secret, clears cookie.                                        |
| GET    | `/api/settings/relay` | unlock | `{ relay_url }`                                                                  |
| PUT    | `/api/settings/relay` | unlock | `{ relay_url }` (wss:// only).                                                   |
| POST   | `/api/crypto/nip44/encrypt-self` | unlock | `{ plaintext }` -> `{ ciphertext }` using NIP-44 v2 to the user's own pubkey. |
| POST   | `/api/crypto/nip44/decrypt-self` | unlock | `{ ciphertext }` -> `{ plaintext }` from the user's own pubkey. |
| GET    | `/api/nostr/app-data` | unlock | Fetches kind-30078 events for the user's pubkey and returns d-tags plus decrypted plaintext where possible. |
| POST   | `/api/nostr/app-data` | unlock | `{ d_tag, plaintext }` -> encrypts NIP-44, signs kind-30078, publishes to the configured relay. |
| GET    | `/api/btc/price`      | none   | `{ usd: null }` placeholder.                                                     |
| GET    | (anything else)       | n/a    | Static SPA assets / `index.html` fallback for client-side routes.                |

The frontend's [`api.ts`](../apps/web/web/src/lib/api.ts) is the canonical
client-side wrapper.

### Sessions

- Cookie name: `nmx_sid`.
- Attributes: `HttpOnly; Secure; SameSite=Strict; Path=/`.
- Signed with `cookie.key` (Ed25519-style HMAC via `axum-extra`'s `Key`).
- Idle timeout: 15 minutes (`NMX_IDLE_MINUTES`); the next request after
  expiry zeroizes the entry and reports `unlocked: false`.

## Threat model

We assume the **Start9 host** is trusted: it's the user's own physical box,
already storing their other Bitcoin metadata. The web variant trades
browser-only key custody (the strictest reading of the project ethos) for
"any browser can use it" — explicitly. The mitigations are layered:

| Threat                                              | Mitigation                                                                                                |
|-----------------------------------------------------|-----------------------------------------------------------------------------------------------------------|
| Disk theft / image leak                             | nsec is sealed at rest with a passphrase (Argon2id + XChaCha20-Poly1305). No plaintext key on disk.       |
| Process memory dump while locked                    | Plaintext key is wiped on lock / idle / shutdown via `Zeroizing`.                                         |
| Process memory dump while unlocked                  | Trade-off: the user accepted "server holds nsec while in use." Idle timeout shortens the window.          |
| Cross-site request from a hostile origin            | `SameSite=Strict` cookie + JSON-only API + StartOS auth on the outer perimeter.                           |
| Plaintext relay traffic / MITM                      | `wss://` enforced at the API layer; `ws://` rejected in setup, unlock, and PUT relay endpoints.           |
| Container compromise reading state.json             | Same key custody trade-off as above. State file is mode 0600 owned by the unprivileged `nmx` UID 10001.   |
| Backup leak                                         | Backups capture the sealed blob; the passphrase is required to open it. Keep the passphrase out of backups. |
| Lost passphrase                                     | No recovery path. Reset the package via Start9 to wipe `state.json`, then re-enter the nsec.              |

We deliberately do **not** implement:

- A "remember me" / passwordless unlock — that would defeat the purpose.
- Account recovery — there's nothing to recover that doesn't also weaken the
  threat model.
- Multiple users per package — the design is one nsec per Start9 instance.

## Build & install

### Local dev (no Docker)

```bash
# Backend (terminal A)
cd apps/web/server
NMX_DATA_DIR=./data NMX_STATIC_DIR=../web/dist cargo run --release

# Frontend (terminal B)
cd apps/web/web
npm install
npm run dev   # http://localhost:5173, /api/* proxied to :3000
```

### OCI image

```bash
docker build -t nomoxcel-utxo-web:0.1.0 -f apps/web/Dockerfile apps/web
docker run --rm -p 3000:3000 -v nmx-data:/data nomoxcel-utxo-web:0.1.0
```

### Start9 `.s9pk`

Prereqs on the build host: docker (or podman aliased), `librsvg2-bin` or
inkscape, and the `start-sdk` per the
[StartOS dev docs](https://docs.start9.com/developer-docs/dev-tools/embassy-sdk.html).

```bash
make -C packages/start9 pack    # outputs packages/start9/nomoxcel-utxo.s9pk
make -C packages/start9 verify  # `start-sdk verify`
```

Sideload the resulting `.s9pk` from your StartOS web admin.

### Manifest format note

The manifest in [`packages/start9/manifest.yaml`](../packages/start9/manifest.yaml)
targets the YAML packaging spec at
<https://docs.start9.com/developer-docs/specification/package.html>. If your
StartOS version requires the newer TypeScript SDK
(`@start9labs/start-sdk`), the manifest fields will need to be ported to a
`startos/` script directory; the Dockerfile and runtime contract above are
unchanged.

## Out of scope (deferred to follow-up PRs)

In rough order of intended landing:

1. Lift `apps/linux/src/{auth,crypto,relay,types}.rs` into a shared
   `crates/core` so the web backend and Linux app do not duplicate Nostr
   helpers long-term.
2. Add a real `/api/btc/price` fetch with the same 30-second cadence as
   Linux/Android.
3. Read-only purchases tab in the frontend; replace the placeholder.
4. Read-only spends, UTXOs, and summary tabs.
5. CRUD parity (add/edit/delete) for purchases, then spends, then UTXOs.
6. Tax calculator parity with Android's
   [`TaxCalculatorScreen.kt`](../apps/android/app/src/main/kotlin/io/nomoxcel/utxo/ui/screens/TaxCalculatorScreen.kt).
7. CI workflow that builds and publishes a `.s9pk` on tag.
