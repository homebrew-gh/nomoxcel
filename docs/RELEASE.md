# Release checklist

- [ ] All tests pass ([TESTING.md](TESTING.md)).
- [ ] No keys, real UTXOs, addresses or relay URLs in the code or the commits.
- [ ] Version raised: `server/Cargo.toml`, and a new file in `packages/start9/startos/versions/`
      registered as `current`. For Android, `app/build.gradle.kts`.
- [ ] `make x86-import`, `make test-image` and `make verify` in `packages/start9`.
- [ ] Git tag with the version.
- [ ] Checksum published with the file: `sha256sum nomoxcel-utxo_x86_64.s9pk`.

`Cargo.lock` and `package-lock.json` are committed, and the Rust version is pinned in
`server/rust-toolchain.toml`.
