# Testing

## Principles

- **No production keys or real UTXOs** in tests or CI.
- **Deterministic** tests where possible (fixed nonces/relay URLs).
- **Local relay** for integration tests (e.g. [strfry](https://github.com/hoytech/strfry) or [nostr-rs-relay](https://github.com/rust-nostr/nostr-rs-relay)) with NIP-42 enabled in dev mode.

## Linux app (Rust)

```bash
cd apps/linux
cargo test
```

- **Unit tests**: Schema validation, NIP-44 encrypt/decrypt (with test keypair), parsing of config.
- **Integration tests**: Optional; require a local relay. Use env var e.g. `NOMOXCEL_TEST_RELAY=ws://127.0.0.1:7777` and a test keypair (generated in test, never committed). CI can skip integration tests if no relay is running, or run a relay in Docker.

## Android app (Kotlin)

- **Unit tests** (JVM): ViewModels, use cases, payload serialization/deserialization, NIP-44 with test keypair. Run in Android Studio or:
  ```bash
  cd apps/android
  ./gradlew test
  ```
- **Instrumented tests** (device/emulator): UI flows, Keystore-backed key access if used. Run:
  ```bash
  ./gradlew connectedAndroidTest
  ```
- **No real keys**: Use a dedicated test keypair in `androidTest` resources or generated in test code.

## Local relay for E2E

1. Run a Nostr relay that supports NIP-42 (e.g. strfry with auth enabled).
2. Create a test Nostr keypair (e.g. `nostr-keygen` or library).
3. Point Linux and Android at `ws://localhost` or your LAN IP; authenticate with the test keypair.
4. Run: add UTXO → sync → open Android → verify same list. Tear down by clearing test data.

## CI (GitHub Actions)

- **Linux**: `cargo test` and `cargo clippy`; optionally `cargo build --release` and checksum artifact.
- **Android**: `./gradlew test` (JVM tests); optional `connectedAndroidTest` if an emulator is available.
- **Schema**: Optional job to validate `packages/spec/schemas/*.json` with a JSON Schema validator.

## Reproducible builds (for auditors)

- **Rust**: `cargo build --release` with locked `Cargo.lock`; document Rust version (e.g. in README).
- **Android**: Use Gradle lockfile and document JDK/AGP version; produce AAB/APK and publish checksums.

See [SECURITY.md](SECURITY.md) for release and signing practices.
