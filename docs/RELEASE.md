# Release checklist

- [ ] All tests pass ([TESTING.md](TESTING.md)).
- [ ] No keys, real UTXOs, addresses or relay URLs in the code or the commits.
- [ ] Version raised: `server/Cargo.toml`, and a new file in `packages/start9/startos/versions/`
      registered as `current`. For Android, `app/build.gradle.kts`.
- [ ] `make x86-import`, `make test-image` and `make verify` in `packages/start9`.
- [ ] The **Release** action, run on `main` (below). It makes the tag, the checksums and the GitHub release.

## The Release action

Actions > **Release** > Run workflow (`.github/workflows/release.yml`). It checks that the server and
StartOS versions agree and that the tag is new, runs the tests, and builds:

- `nomoxcel-utxo_x86_64.s9pk` and `nomoxcel-utxo_aarch64.s9pk`, each on its own kind of machine;
- `nomoxcel.apk`, which keeps its own version number and must be signed with the key named in the workflow.

Only when all of it succeeds does it publish `v<version>` with these files and `SHA256SUMS`. **Dry run**
does everything but publish.

It needs five repository secrets. Set them from a computer that has the keys, with the keystore's own path in place of `release.jks`:

```bash
base64 -w0 release.jks | gh secret set NOMOXCEL_RELEASE_KEYSTORE_BASE64 -R homebrew-gh/nomoxcel
gh secret set NOMOXCEL_RELEASE_STORE_PASSWORD -R homebrew-gh/nomoxcel   # asks for the value
gh secret set NOMOXCEL_RELEASE_KEY_ALIAS -R homebrew-gh/nomoxcel
gh secret set NOMOXCEL_RELEASE_KEY_PASSWORD -R homebrew-gh/nomoxcel
gh secret set NOMOXCEL_STARTOS_DEV_KEY -R homebrew-gh/nomoxcel < ~/.startos/developer.key.pem
```

They must be the keys the installed app and package were signed with. Keep a copy of both somewhere safe:
an app signed with another key can't update the installed one. Builds made without these secrets are signed
with a debug key, so a phone that has one must uninstall it before installing a release.

`Cargo.lock` and `package-lock.json` are committed, and the Rust version is pinned in
`server/rust-toolchain.toml`.
