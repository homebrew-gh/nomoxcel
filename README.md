# NoMoXcel

**A Bitcoin UTXO and cost-basis manager you host yourself.** It keeps track of what you bought, which
coins it became, where they moved and what you sold, and makes the tax files for the year you sell. It
runs on your own server, such as a Start9.

It holds *metadata* only: transaction ids, amounts, purchases, labels. It never holds Bitcoin private
keys or seeds, and it can't spend anything.

## How it works

- **The server** ([`server/`](server/)) keeps the records in an SQLite database, does the lot
  arithmetic, and serves the web app and `/api/v1`. It is built on the suite's shared
  [homebrew-server](https://github.com/homebrew-gh/homebrew-server) crate.
- **The web app** ([`apps/web/web`](apps/web/web/)) is the screens, the insights and the tax files.
- **Signing in** is with a Nostr key held in a browser extension or a signer app, or with a username and
  password. The server never holds your Nostr key.
- **The Bitcoin price** comes from your own Mempool when you have one, then mempool.space.

NoMoXcel used to keep its data on a personal Nostr relay. **Export everything** in version 0.2.4 makes a
zip, and the server imports it.

**The Android app** ([`apps/android`](apps/android/)) shows the same records from the server and keeps a sealed
copy to read away from home. Finding transaction ids, watching coins, catching up after moves and splitting a coin are in the
web app only.

## Project structure

| Path | Description |
|------|-------------|
| [server](server/) | The server: records, operations, importer, prices, API (Rust, SQLite) |
| [apps/web/web](apps/web/web/) | The web app (React, Vite, TypeScript) |
| [apps/android](apps/android/) | The Android app (Kotlin, Compose) |
| [packages/start9](packages/start9/) | The StartOS package |
| [packages/spec](packages/spec/) | The old relay apps' payloads, which the importer reads |
| [docs/](docs/) | [Architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md), [development](docs/DEV_SETUP.md), [testing](docs/TESTING.md), [the API](docs/openapi.json) |

What it is meant to do is in [SCHEMA.md](SCHEMA.md) and [INVARIANTS.md](INVARIANTS.md).

## Quick start

On a Start9: build the package ([packages/start9](packages/start9/)) and sideload it. On a computer, see
[docs/DEV_SETUP.md](docs/DEV_SETUP.md).

## Security

No telemetry, few dependencies, and a written threat model in [docs/SECURITY.md](docs/SECURITY.md). To
report a vulnerability, see [SECURITY.md](SECURITY.md).

## Part of the homebrew suite

This app is one of a set of self-hosted apps. They share the
[homebrew-server](https://github.com/homebrew-gh/homebrew-server) crate.

## License

MIT. See [LICENSE](LICENSE).
