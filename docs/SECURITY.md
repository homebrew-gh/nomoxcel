# Security

This document describes the security model, threat assumptions, and practices for **nomoxcel-utxo**. The project handles **private financial metadata** (UTXO outpoints, amounts, labels); nothing here stores or transmits Bitcoin private keys or seeds.

## Threat model

### In scope

- **Relay operator** is untrusted for *content*: they must not be able to read UTXO data (mitigated by NIP-44 encryption).
- **Network observer**: cannot derive UTXO details from relay traffic (encrypted + NIP-42 so only authenticated client sees their events).
- **Device compromise**: attacker with full app memory may see decrypted UTXO list and Nostr keypair in memory; we minimize exposure and avoid storing keys in plaintext on disk where possible.
- **Supply chain**: we use well-audited dependencies (Rust crates, Kotlin libs) and pin versions; reproducible builds are a goal.

### Out of scope

- **Protection of Bitcoin keys**: key generation, storage, and signing are outside this project. We only manage *metadata* about UTXOs.
- **Relay availability**: we do not guarantee your relay is up or that events are never dropped.
- **Post-quantum**: NIP-44 is not post-quantum; we rely on the Nostr ecosystem for future PQ migration if needed.

## Design principles

1. **No keys on the wire** – Seeds and private keys are never sent to the relay or any backend. Only Nostr keypair is used for auth and decryption.
2. **Encrypt everything sensitive** – All UTXO record content is NIP-44 encrypted to your own pubkey before publish.
3. **Authenticate to the relay** – NIP-42 ensures only your client can read/write your events on your relay.
4. **Minimal data** – Store only what’s needed: outpoint, amount, labels, optional derivation hints. No addresses or keys.
5. **Secure key handling** – Nostr secret key: prefer env vars or secure keychain; avoid plaintext in config files. On Android, use Android Keystore for the Nostr key where feasible.
6. **Reproducible builds** – Lockfile (Cargo.lock, Gradle lockfile) and documented build steps so auditors can reproduce binaries.

## Practices that impress security reviewers

- **Single, documented data format** – One event kind (30078), one schema (see [DATA_MODEL](DATA_MODEL.md)); no ad-hoc formats.
- **Standard crypto** – NIP-42 and NIP-44 only; no custom encryption or auth.
- **Dependency hygiene** – Minimal deps; regular updates; no unnecessary network or logging of sensitive data.
- **No telemetry** – No analytics, no crash reporting to third parties unless you explicitly add and document it.
- **Clear security doc** – This file; plus a short `SECURITY.md` in repo root for vulnerability reporting.
- **Testing** – Unit tests for schema and crypto paths; integration tests against a local relay (see [TESTING](TESTING.md)).
- **Release integrity** – Signed tags/releases and checksums (documented in release process).

## Nostr keypair lifecycle

- **Generation**: User generates or imports one Nostr keypair used for both NIP-42 auth and NIP-44 decrypt.
- **Linux**: Load from env (e.g. `NOSTR_SECRET_KEY`) or from a file with restricted permissions (e.g. `0600`); never log or print.
- **Android**: Prefer Android Keystore; if stored in app-private storage, ensure it’s not backed up in plaintext.
- **Backup**: User is responsible for backing up the Nostr keypair; losing it means losing access to encrypted history (we don’t have a recovery server).

## Reporting vulnerabilities

See the root [SECURITY.md](/SECURITY.md) for how to report issues privately.
