# Development setup

Use made-up data only. **Don't use your main Nostr key** for development: make a separate one in a browser
extension, or sign in with a password.

## The server and the web app

You need Rust (the version is pinned in `server/rust-toolchain.toml`) and Node 22.

```bash
# 1. The server
cd server
cargo build --locked
export NOMOXCEL_DATA=$(mktemp -d)
KEY=$(unzip -p tests/golden/export.zip manifest.json | jq -r .pubkey)   # the made-up export's own key
echo 'a made-up password' | ./target/debug/nomoxcel bootstrap --username owner --npub $KEY --password-stdin --household home --title Home
./target/debug/nomoxcel import --household home --user owner --zip tests/golden/export.zip   # made-up records
./target/debug/nomoxcel serve --public-url http://localhost:5173

# 2. The web app, in another terminal: http://localhost:5173, with /api sent to the server on :8080
cd apps/web/web
npm install
npm run dev
```

To run it as one program, `npm run build`, then `nomoxcel serve --web-root ../apps/web/web/dist`.

## The Start9 package

See [packages/start9](../packages/start9/).

## The Android app

See [apps/android](../apps/android/). Its tests start the real server, so run `cargo build --locked` in
`server/` first. Use made-up data and a test key, never your own.
