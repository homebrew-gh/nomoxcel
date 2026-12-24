# Security

NoMoXcel handles **private financial metadata**: transaction ids, addresses, amounts, purchases, labels.
It never holds Bitcoin private keys or seeds, and refuses one that is pasted in.

## Threat model

### In scope

- **Someone on the network** can't read or change anything: HTTPS, and a session cookie that scripts
  can't read and other sites can't use.
- **Someone without an account** learns nothing. Accounts are by invitation only.
- **Another member of the household** sees only what is shared with the household. A private record and a
  missing one look the same to them (rule B1).
- **A bad file or answer:** an import that doesn't add up writes nothing (rule N9), and outside requests
  go only to the hosts they are meant for (rule B14). Address and transaction lookups go
  to your own Mempool at a local address, only when a person asks or has turned watching on. They follow no redirect, never go to a
  public host, and aren't logged.
- **A wallet's setup** (configuration file, descriptor or xpub) can't spend, but it shows the whole wallet.
  It is sealed like the server's other secrets, needs your password to add, belongs to you alone, and no
  route, export or log ever gives it back (rule B12). A private key or seed words are refused and not kept.
- **Supply chain:** few, well-known dependencies, with lockfiles.

### Out of scope

- **Someone who controls the server or its backups.** The database isn't encrypted against the machine's
  owner. Keep the machine and its backups private.
- **Bitcoin keys and signing**, which are outside this project.

## Notices

Notices are off until a person sets them up, and never hold an amount, an address, a transaction id or a coin's
name. As a private Nostr message (NIP-17) the text is sealed for the person's key and sent from the server's own
key, `secrets/nostr.key`. The relay sees the receiving npub and the time, and a relay outside the server also
sees its internet address. The app fills in the public relay nos.lol, and nothing is sent to it before the
person sends the first test. The server refuses relays at local addresses, except the one it was started with
(`NOMOXCEL_NOSTR_RELAY`). ntfy's server sees the notice's words and the link to your NoMoXcel.

## Nostr keys

The server holds no person's Nostr secret key. Signing in with one means signing a one-minute challenge
in a browser extension or signer app.

Version 0.2.4 and earlier kept a sealed copy of the key on the server. On a Start9 that file stays, unused,
until its owner runs **Remove Old Key**, after making sure the key is held in a signer.

## The Android app

It talks only to your server, over HTTPS, apart from public network figures from mempool.space and the
relays of a signer link you choose. Its copy of the records is sealed with a key held in the phone's
keystore, and it never sees a Nostr secret key. See
[ANDROID_SECURITY_ANALYSIS.md](ANDROID_SECURITY_ANALYSIS.md).

## Practices

- No telemetry, analytics or crash reporting.
- No real keys, transaction ids, amounts or addresses in code, tests, fixtures, logs or commits.
- Logs hold no record contents (`server/tests/logs.rs`).
- The rules above are tests: [INVARIANTS.md](../INVARIANTS.md) says which test holds which rule.

## Reporting vulnerabilities

See the root [SECURITY.md](../SECURITY.md) for how to report issues privately.
