# nomoxcel-utxo (Linux)

CLI to manage Bitcoin UTXO metadata synced to your NIP-42 authenticated Nostr relay. Data is encrypted with NIP-44 (encrypt-to-self).

## Build

Requires [Rust](https://rustup.rs/) (1.70+).

```bash
cargo build --release
./target/release/nomoxcel-utxo --help
```

**GUI (desktop app):** `cargo build --release --bin nomoxcel-utxo-gui --features gui` → `./target/release/nomoxcel-utxo-gui`

**Installable .deb for Pop!_OS/Ubuntu** (add to your applications menu, optional same icon as Android): see [../docs/LINUX_PACKAGE.md](../docs/LINUX_PACKAGE.md#deb-package-add-to-applications-on-pop_os).

## Config

- **`NOSTR_SECRET_KEY`** (or `NOSTR_PRIVATE_KEY`): Your Nostr secret key (nsec or hex). Never commit or log.
- **`NOMOXCEL_RELAY_URL`**: Default relay URL (e.g. `wss://your-relay.example.com`).

Optional: create a **`.env`** file in `apps/linux` (or run the binary from that directory). The app loads `.env` automatically if present. Copy `.env.example` to `.env` and fill in your values. `.env` is in `.gitignore`—do not commit it.

## Commands

- **`config`** – Print current config (relay URL only; never prints secret key).
- **`keygen`** – Generate a new Nostr keypair for first-time setup. Back up the secret key securely.
- **`list`** – Fetch UTXOs from relay (prototype: relay client + NIP-42 not yet implemented).
- **`add --txid <hex> --vout <n> --amount_sats <n> [--label <s>]`** – Add a UTXO record (prototype: encrypts and prints payload size; publish to relay TODO).

## Tests

```bash
cargo test
```

Includes a round-trip NIP-44 encrypt/decrypt unit test (no network).

## Security

- Key material is read from the environment only; avoid storing nsec in config files.
- All UTXO payloads are NIP-44 encrypted before any network call.
- See [../docs/SECURITY.md](../docs/SECURITY.md) and root [SECURITY.md](../../SECURITY.md).
