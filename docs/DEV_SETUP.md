# Development setup

## Use a separate Nostr keypair for development

**Do not use your main Nostr identity for local testing.** Generate a dedicated dev keypair and use it only with your dev relay (e.g. nostr-rs-relay with NIP-42).

Benefits:

- Your real key never touches the dev environment or test configs.
- You can reuse the same test key across machines and in CI later.
- If the test key is ever exposed, it doesn’t affect your production identity.

## Generate a dev keypair

From the repo root:

```bash
cd apps/linux
cargo run -- keygen
```

Back up the **nsec** somewhere safe (e.g. a password manager or encrypted note). Use this keypair only for development.

## Configure your dev environment

Set (or export) in your shell, or use a local env file that is **not** committed (see `.gitignore`):

```bash
export NOSTR_SECRET_KEY="nsec1..."   # your dev nsec from keygen
export NOMOXCEL_RELAY_URL="wss://your-nostr-rs-relay.example.com"
```

Optional: create a file like `.env.dev` with the above (no `export`), then run:

```bash
set -a && source .env.dev && set +a
cargo run -- config
```

Never commit `.env.dev` or any file containing `NOSTR_SECRET_KEY` or `NOMOXCEL_RELAY_URL` if they point at real keys or production relays.

## Relay (nostr-rs-relay with NIP-42)

Ensure your relay has NIP-42 authentication enabled. The Linux app will authenticate with the same keypair you use for encryption (NIP-44); once the relay client is implemented, it will send the AUTH message when the relay requests it.

You can use the same dev keypair for both NIP-42 auth and NIP-44 encrypt-to-self.
