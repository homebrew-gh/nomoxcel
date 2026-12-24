# CLAUDE.md

nomoxcel-utxo ("NoMoXcel") is a Bitcoin UTXO / cost-basis manager. It keeps UTXO, purchase, spend, wallet, fund and transfer **metadata** (never Bitcoin keys or seeds) on its own server (`server/`, SQLite, on the shared `homebrew-server` crate), usually on a Start9. It is one app in the homebrew suite (see README). The contract is `SCHEMA.md` and `INVARIANTS.md`.

It used to keep its data on Nostr relays. It has left them, and Nostr remains only for **signing in** (browser extension or signer app), in the **importer**, which reads the old app's export zip, and as one optional way to send **notices** (a private message from the server's own key; never records). Nothing is ever deleted from a relay.

## Layout

| Path | What | Stack |
|------|------|-------|
| `server` | Records, operations, importer, prices, `/api/v1`; serves the web app | Rust, SQLite (cargo) |
| `apps/web/web` | Web app | React 18 + Vite + TS + Tailwind, Vitest (npm) |
| `apps/android` | Android app: the server's records, with a sealed offline copy | Kotlin / Compose (Gradle, JDK 17) |
| `packages/start9` | StartOS 0.4 `.s9pk` package of the server and web app | TS start-sdk + Makefile |
| `packages/spec` | The old relay payloads' d-tags and JSON Schemas | JSON Schema |
| `docs/` | Architecture, API (`openapi.json`), security, testing, vectors, the relay-era data model | |

## Commands

```bash
# Server
cd server
cargo test --locked && cargo clippy --locked -- -D warnings
./target/debug/nomoxcel        # lists its commands; `serve --web-root ../apps/web/web/dist` serves the web app

# Web app
cd apps/web/web && npm install
npm run dev          # :5173, proxies /api -> :8080 (run the server with --public-url http://localhost:5173)
npm test             # src/ and tests/; tests/ needs a real server: run `cargo build --locked` in server/ first
npm run typecheck    # tsc -b --noEmit
npm run build        # tsc -b && vite build -> dist/

# Android (its tests need a real server: run `cargo build --locked` in server/ first)
cd apps/android && ./gradlew test

# Start9 package
cd packages/start9 && npm ci && npm run check   # tsc --noEmit
npm test             # packs the bundle and checks versions, addresses, first account
make x86-import      # build image + pack .s9pk  (or `make x86-pack` if image exists)
make test-image      # run the image on made-up data, over a real 0.2.4 and back
make verify
```

There is no lint script for the web frontend; `npm run typecheck` + `npm test` are the checks. Rust: rustfmt + clippy. Kotlin: ktlint style. Start9 TS: prettier (`npm run prettier`, no semis, single quotes, trailing commas).

## The web app

- `src/lib/server/` (requests, sign-in, reading records, changes) and `src/server/` (sign-in, data provider, settings, import, transaction ids) talk to the server. The tabs, insights and panels are in `src/routes` and `src/components`, the maths in `src/lib`.
- Each change is **one** `/api/v1` call and the server works out what to store. The app's own maths is for previews and insights, and must pass `docs/vectors/` (rule N6). Dollars and prices are strings in the API.
- Unit tests sit beside the code (`src/**/*.test.ts`); `tests/` runs the app's code against a real server holding made-up records.

## The Android app

- `data/server/` holds the client: `RecordStore` (the sealed copy, the queue of unsent edits, clashes), `Syncer`, `Changes` (every edit and operation), `ServerSession` and the signers. The screens read a `Ledger` made from the copy.
- Simple edits are queued and sent with `expected_version`. Operations (assign, sell, undo) go straight to the server and are refused offline.
- The finder, catching up, splitting and recording moves stay in the web app (to keep the phone simple).

## Conventions

- **The server's contract is `docs/openapi.json`** with `SCHEMA.md`; a test keeps the server and that file in step. Change a record or route there, in the same commit as the code.
- **The relay data model is frozen.** `packages/spec`, `docs/KIND_EVENTS.md`, `docs/DATA_MODEL.md` and `docs/EXPORT_FORMAT.md` describe what the importer reads. Don't change it.
- Web domain logic lives in `apps/web/web/src/lib/*.ts` with colocated `*.test.ts`; keep math/state logic there (pure, tested), not in components.
- Start9 releases: add `packages/start9/startos/versions/vX.Y.Z.0.ts` and register it as `current` in `versions/index.ts` (the old one moves to `other`); `tests/versions.test.ts` holds the versions it can come from and go back to. The server's own version is in `server/Cargo.toml`. Never overwrite the last 0.2.4 package: it is the way back.
- Commit subjects are prefixed by area: `Web: …`, `Server: …`, `Start9: …`, `Android: …`, ending with a period.
- Large build artefacts (`*.apk`, `*.s9pk`, `image.tar`, `target/`, `dist/`, `node_modules/`) are gitignored; don't read or commit them.

## Security-sensitive areas

Treat changes here with extra care and call out security impact in PRs (see `SECURITY.md`, `docs/SECURITY.md`, `docs/ANDROID_SECURITY_ANALYSIS.md`):

- **Never** put real nsecs, `NOSTR_SECRET_KEY`, real UTXOs/txids, or real relay URLs (but for `DEFAULT_RELAY`, the public one offered for notices) in code, tests, fixtures, logs, error messages or commits. Use generated test keypairs (`docs/DEV_SETUP.md`, `docs/TESTING.md`). `.env*` files are gitignored.
- Sign-in and sessions (`apps/web/web/src/lib/server/{session,signers,http}.ts`, `server/src/keys.rs`, the shared crate): a Nostr key signs a challenge in its extension or signer and never reaches the app or the server. The cookie is `HttpOnly`; keep secrets out of URLs, storage and console.
- Who sees what (rule B1), outside requests (rule B14: address and transaction lookups never go to a public host), and logs (no record contents).
- `apps/android`: `https://` only, no way past an untrusted certificate, the copy of the records sealed with the keystore key, `FLAG_SECURE` on. It never takes a Nostr secret key.
- `packages/start9/startos/oldFiles.ts` and **Remove Old Key**: 0.2.4's sealed key stays on the Start9 until its owner removes it.
- No telemetry; keep new dependencies minimal and well-known.
