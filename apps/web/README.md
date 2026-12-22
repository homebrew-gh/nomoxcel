# NoMoXcel web app

Server-held nsec, encrypted at rest with a passphrase. Designed to run as a
Start9 package on your own server. Skeleton release: login, relay setup, and
a navigation shell with placeholder tabs. The backend now has NIP-19 nsec
parsing, NIP-44 encrypt/decrypt helpers, and NIP-42-aware kind 30078 relay
read/write helpers; the feature tabs still land in follow-up PRs.

See [`docs/WEB_APP.md`](../../docs/WEB_APP.md) for the architecture and threat
model.

## Layout

```
apps/web/
├── web/         # Vite + React + TypeScript + Tailwind frontend
├── server/      # Rust + Axum backend (encrypted state, sessions, static SPA)
└── Dockerfile   # Multi-stage build (web -> rust -> debian:slim runtime)
```

## Local dev

In two terminals:

```bash
# 1. Backend on :3000
cd apps/web/server
NMX_DATA_DIR=./data NMX_STATIC_DIR=../web/dist cargo run --release

# 2. Frontend dev server on :5173 (proxies /api -> :3000)
cd apps/web/web
npm install
npm run dev
```

Open <http://localhost:5173>. The Vite proxy forwards `/api/*` to the Axum
server, so cookies and the SPA both work end-to-end.

For a production-style preview (single port), build the frontend and let the
backend serve it directly:

```bash
cd apps/web/web && npm run build
cd ../server && NMX_DATA_DIR=./data NMX_STATIC_DIR=../web/dist cargo run --release
# open http://127.0.0.1:3000
```

## Environment variables

| Var               | Default        | Purpose                                                   |
|-------------------|----------------|-----------------------------------------------------------|
| `NMX_DATA_DIR`    | `./data`       | Where `state.json` and `cookie.key` live (0600).          |
| `NMX_STATIC_DIR`  | `./dist`       | Where the built SPA (`index.html` + assets) lives.        |
| `NMX_PORT`        | `3000`         | TCP port to bind.                                         |
| `NMX_BIND`        | `0.0.0.0`      | Bind address.                                             |
| `NMX_IDLE_MINUTES`| `15`           | Idle timeout before sessions are zeroized.                |
| `NMX_COOKIE_SECURE`| `true`        | Set `false` only for local `http://` smoke tests.         |
| `NMX_INSECURE_RELAY_TLS`| unset    | Force `true`/`false` for Start9 LAN certs on `wss://`. Unset auto-enables for `.local` and localhost relays. |
| `NMX_LOG`         | `info`         | `tracing-subscriber` env filter (e.g. `debug,axum=info`). |

`/api/btc/price` fetches live BTC/USD from CoinGecko with Binance fallback; responses are cached for 30 seconds server-side.

## Building the OCI image

```bash
docker build -t nomoxcel-utxo-web:0.1.0 -f apps/web/Dockerfile apps/web
```

## Building the Start9 `.s9pk`

See [`packages/start9/`](../../packages/start9/) and run:

```bash
make -C packages/start9 pack
```

The artefact is `packages/start9/nomoxcel-utxo.s9pk` (gitignored).

## API surface (skeleton)

| Method | Path                  | Notes                                                                                    |
|--------|-----------------------|------------------------------------------------------------------------------------------|
| GET    | `/api/health`         | Liveness probe.                                                                          |
| GET    | `/api/auth/status`    | `{ has_state, unlocked, npub?, relay_url? }`.                                            |
| POST   | `/api/auth/setup`     | First run: `{ nsec, passphrase, relay_url }`. Seals nsec at rest. 409 if already setup.  |
| POST   | `/api/auth/unlock`    | `{ passphrase }` -> opens session cookie. 401 on bad passphrase.                         |
| POST   | `/api/auth/lock`      | Zeroizes the in-memory secret and clears the cookie.                                     |
| GET    | `/api/settings/relay` | Returns the configured wss:// URL. Requires unlocked session.                            |
| PUT    | `/api/settings/relay` | `{ relay_url }` (wss-only). Requires unlocked session.                                   |
| POST   | `/api/crypto/nip44/encrypt-self` | `{ plaintext } -> { ciphertext }`. Requires unlocked session.                  |
| POST   | `/api/crypto/nip44/decrypt-self` | `{ ciphertext } -> { plaintext }`. Requires unlocked session.                  |
| GET    | `/api/nostr/app-data` | Fetches and decrypts kind 30078 events from the configured relay. Requires unlock.       |
| POST   | `/api/nostr/app-data` | `{ d_tag, plaintext }`, encrypts/signs/publishes kind 30078. Requires unlock.            |
| GET    | `/api/btc/price`      | Live BTC/USD spot (`{ usd: number \| null }`); CoinGecko with Binance fallback, 30s cache. |

Catch-all GET serves the SPA (`index.html`) so client-side routing survives
hard refresh / deep links.

## What's deliberately not here yet

- Purchases, spends, UTXOs, funds, wallets, summary, tax screens.
- Real BTC price fetch.
- Light-mode polish.
- CI for `.s9pk` builds.
