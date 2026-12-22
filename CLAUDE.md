# CLAUDE.md

nomoxcel-utxo ("NoMoXcel") is a Bitcoin UTXO / cost-basis manager. It stores UTXO, purchase, spend, wallet, fund and transfer **metadata** (never Bitcoin keys or seeds) as Nostr kind `30078` events on the user's personal relay, **NIP-44 encrypted to self** and authenticated with **NIP-42**. It is one app in the homebrew suite (see README).

## Layout

| Path | What | Stack |
|------|------|-------|
| `apps/web/server` | Web backend: sealed nsec, sessions, relay I/O, serves SPA | Rust + Axum (cargo) |
| `apps/web/web` | Web frontend (most active area) | React 18 + Vite + TS + Tailwind, Vitest (npm) |
| `apps/web/Dockerfile` | Multi-stage OCI image (node → rust → debian slim) | Docker |
| `apps/linux` | CLI + optional GUI (`--features gui`) | Rust (cargo) |
| `apps/android` | Android app | Kotlin / Compose (Gradle, JDK 17) |
| `packages/spec` | Event kind, d-tag registry, JSON Schemas for payloads | JSON Schema |
| `packages/start9` | StartOS 0.4 `.s9pk` package wrapping `apps/web` | TS start-sdk + Makefile |
| `docs/` | Architecture, data model, kind events, security, testing, plans | |

## Commands

```bash
# Web frontend
cd apps/web/web && npm install
npm run dev          # :5173, proxies /api -> :3000
npm test             # vitest run
npm run typecheck    # tsc -b --noEmit
npm run build        # tsc -b && vite build -> dist/

# Web backend
cd apps/web/server
NMX_DATA_DIR=./data NMX_STATIC_DIR=../web/dist NMX_COOKIE_SECURE=false cargo run --release
cargo test && cargo clippy

# Linux
cd apps/linux && cargo test && cargo clippy

# Android
cd apps/android && ./gradlew test

# Start9 package
cd packages/start9 && npm ci && npm run check   # tsc --noEmit
make x86-import   # build image + pack .s9pk  (or `make x86-pack` if image exists)
make verify
```

There is no lint script for the web frontend; `npm run typecheck` + `npm test` are the checks. Rust: rustfmt + clippy. Kotlin: ktlint style. Start9 TS: prettier (`npm run prettier`, no semis, single quotes, trailing commas).

## Conventions

- **Data model changes are cross-cutting.** A payload change must be reflected in `packages/spec/schemas/*.json`, `docs/KIND_EVENTS.md` (and `docs/DATA_MODEL.md` if relevant), and kept compatible with the other platforms that read the same events (web, Android, Linux). Payloads are validated against the schemas before encrypt / after decrypt. See `docs/PLATFORM_PARITY.md`.
- Web domain logic lives in `apps/web/web/src/lib/*.ts` with colocated `*.test.ts`; keep math/state logic there (pure, tested), not in components.
- Start9 releases: add `packages/start9/startos/versions/vX.Y.Z.0.ts`, register it as `current` in `versions/index.ts`, and bump the version in `startos/manifest/index.ts`, `Makefile` (`image-import` tag) and `scripts/build-image-import.sh` / `scripts/pack-local-image.sh`.
- Commit subjects are prefixed by area: `Web: …`, `Start9: …`, `Android: …`, `Linux: …`, ending with a period.
- Large build artefacts (`*.apk`, `*.s9pk`, `image.tar`, `target/`, `dist/`, `node_modules/`) are gitignored; don't read or commit them.

## Security-sensitive areas

Treat changes here with extra care and call out security impact in PRs (see `SECURITY.md`, `docs/SECURITY.md`, `docs/WEB_APP.md` threat model, `docs/ANDROID_SECURITY_ANALYSIS.md`):

- **Never** put real nsecs, `NOSTR_SECRET_KEY`, real UTXOs/txids, or real relay URLs in code, tests, fixtures, logs, error messages or commits. Use generated test keypairs and a local dev relay (`docs/DEV_SETUP.md`, `docs/TESTING.md`). `.env*` files are gitignored.
- `apps/web/server/src/crypto.rs`, `state.rs`, `session.rs`: nsec sealed at rest with Argon2id + XChaCha20-Poly1305, held in `Zeroizing` memory, zeroized on lock/idle/exit; atomic `*.tmp` + rename writes; 0600 files. Don't weaken params, log secrets, or add "remember me"/recovery paths.
- Session cookie `nmx_sid` is `HttpOnly; Secure; SameSite=Strict`; API is JSON-only. Relay URLs must be `wss://` (`ws://` rejected) except the explicit local/Start9 TLS carve-outs.
- `nostr_support.rs`, `relay_raw.rs` (server and linux), `apps/linux/src/crypto.rs`, `credentials.rs`, `auth.rs`: NIP-42 auth and NIP-44 encryption — everything sent to the relay must be encrypted.
- The frontend (`generateIdentity.ts`, `SecretInput.tsx`, `relayBackup.ts`) touches nsecs and backups; keep secrets out of URLs, storage and console.
- No telemetry; keep new dependencies minimal and well-known.
