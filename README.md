# nomoxcel-utxo

**Bitcoin UTXO manager** that syncs metadata (never keys) to a **personal NIP-42 authenticated Nostr relay**, with **NIP-44** end-to-end encryption. Use the same Nostr keypair on Linux and Android to keep one encrypted UTXO list in sync.

## Why this exists

- **Self-custody**: Your relay, your keys. No third-party backend.
- **Privacy**: Relay sees only encrypted blobs; NIP-42 limits access to your identity.
- **Cross-device**: One list, encrypted to your pubkey, readable on Linux CLI and Android.

## What it does (and doesn’t)

- **Does**: Store and sync UTXO *metadata* (outpoint, amount, labels, optional derivation hint). Encrypt with NIP-44, authenticate with NIP-42.
- **Does not**: Store or transmit Bitcoin private keys or seeds. Key handling and signing are outside this project.

## Project structure

| Path | Description |
|------|-------------|
| [apps/linux](apps/linux/) | Rust CLI (Nostr client, NIP-42, NIP-44, add/list UTXOs). |
| [apps/android](apps/android/) | Kotlin/Compose app (prototype UI; sync TODO). |
| [apps/web](apps/web/) | Web app (Rust/Axum backend + React/Vite SPA). Skeleton release; runs as a Start9 package. See [docs/WEB_APP.md](docs/WEB_APP.md). |
| [packages/spec](packages/spec/) | Event kind, `d` tags, JSON schemas for payloads. |
| [packages/start9](packages/start9/) | Start9 (StartOS) `.s9pk` manifest, instructions, icon, and `start-sdk pack` Makefile. |
| [docs/](docs/) | [Architecture](docs/ARCHITECTURE.md), [Security](docs/SECURITY.md), [Data model](docs/DATA_MODEL.md), [Testing](docs/TESTING.md), [Web app](docs/WEB_APP.md). **Future plans:** [docs/plans/](docs/plans/) (xpub / derived addresses, UTXO Transfer). |

## Quick start

1. **Relay**: Run a Nostr relay that supports [NIP-42](https://nips.nostr.com/42) (e.g. [strfry](https://github.com/hoytech/strfry), [nostr-rs-relay](https://github.com/rust-nostr/nostr-rs-relay)).
2. **Keypair**: Generate a Nostr keypair (Linux: `cd apps/linux && cargo run -- keygen`). Back up the secret key securely.
3. **Linux**: Set `NOSTR_SECRET_KEY` and `NOMOXCEL_RELAY_URL`, then `cargo run -- list` / `add`.
4. **Android**: Open `apps/android` in Android Studio, build and run (sync to be implemented).

## Security

- All UTXO content is **NIP-44 encrypted** before being sent to the relay.
- **NIP-42** authenticates your client to the relay.
- No telemetry; minimal dependencies; documented threat model in [docs/SECURITY.md](docs/SECURITY.md).
- **Vulnerability reporting**: See [SECURITY.md](SECURITY.md).

## Testing

- **Linux**: `cd apps/linux && cargo test`
- **Android**: `cd apps/android && ./gradlew test` (and optionally `connectedAndroidTest` with device/emulator)
- See [docs/TESTING.md](docs/TESTING.md) for local relay and CI notes.

## Part of the homebrew suite

This app is one of a set of self-hosted, Nostr-based apps that share one identity and one personal relay. The suite-level plan — end goal, architecture, how each app fits — is kept separately.

## License

MIT. See [LICENSE](LICENSE).
