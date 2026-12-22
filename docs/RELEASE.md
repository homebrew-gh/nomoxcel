# Release and build integrity

For security-minded reviewers and reproducible builds.

## Release checklist

- [ ] All tests pass (Linux `cargo test`, Android `./gradlew test`).
- [ ] No `NOSTR_SECRET_KEY`, real UTXOs, or relay URLs in code or commit history.
- [ ] Version bumped in Cargo.toml (Linux) and `app/build.gradle.kts` (Android).
- [ ] Changelog or release notes updated.
- [ ] Git tag created (e.g. `v0.1.0`) with the version.
- [ ] Linux: `cargo build --release`; publish checksums (e.g. SHA256) of the binary.
- [ ] Android: build signed AAB/APK; publish checksums.
- [ ] Optionally sign the Git tag (e.g. `git tag -s v0.1.0`).

## Reproducible builds

- **Linux**: Use a fixed Rust version (e.g. in README or CI). Keep `Cargo.lock` committed so `cargo build --release` yields the same artifact for the same source.
- **Android**: Pin JDK and AGP versions; use Gradle lockfile if available. Document build environment (e.g. in RELEASE.md or CI workflow).

## Checksums

Example after building the Linux binary:

```bash
cd apps/linux && cargo build --release
sha256sum target/release/nomoxcel-utxo
```

Publish this checksum with the release so users can verify downloads.
