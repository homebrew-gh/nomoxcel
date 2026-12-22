# Architecture

## Overview

**nomoxcel-utxo** is a Bitcoin UTXO manager that syncs metadata (never keys) to a **personal Nostr relay** using **NIP-42** authentication and **NIP-44** end-to-end encryption. You run the relay yourself and only your devices (Linux app, Android app) can read or write your data.

```
┌─────────────────┐     NIP-42 auth      ┌──────────────────────┐
│  Linux CLI/App  │◄───────────────────►│  Your Nostr Relay    │
└────────┬────────┘     NIP-44 E2E       │  (self-hosted)       │
         │              encrypted        └──────────┬───────────┘
         │              events                      │
         │              (kind 30078)                │
┌────────▼────────┐                        ┌───────▼────────────┐
│  Android App    │◄──────────────────────►│  Same relay        │
└─────────────────┘                        │  (NIP-42 + NIP-44) │
                                            └────────────────────┘
```

## Principles

1. **Relay is yours** – You host the relay; it never leaves your control.
2. **Authentication** – NIP-42 proves your identity to the relay (no anonymous access).
3. **Encryption** – NIP-44 encrypts event content so the relay cannot read UTXO data.
4. **No keys on the wire** – We store only UTXO *metadata* (outpoints, amounts, labels). Seeds and private keys never touch the relay or any network.
5. **Same keypair, both platforms** – Linux and Android use the same Nostr keypair (import/export carefully) so they see the same encrypted dataset.

## Components

| Component      | Role |
|----------------|------|
| **Nostr relay** | Your server. Enforces NIP-42; stores encrypted events. |
| **Linux app**   | CLI and GUI: add/edit/delete UTXO and purchase records, sync via Nostr. GUI: login, relay setup (wss:// only), purchases list + add, relay settings, BTC price. See [PLATFORM_PARITY.md](PLATFORM_PARITY.md). |
| **Android app** | Same operations on device; syncs with same relay. Must mirror Linux sync logic and payloads for cross-platform sync (see [PLATFORM_PARITY.md](PLATFORM_PARITY.md)). |
| **Shared spec** | Event kinds, `d` tags, and JSON schema for UTXO records (see [DATA_MODEL.md](DATA_MODEL.md)). |

## Data flow

1. User creates/updates a UTXO record locally (e.g. label, amount, outpoint).
2. App builds a Nostr event: **kind 30078** (NIP-78), **`d` tag** per [DATA_MODEL](DATA_MODEL.md).
3. App **NIP-44 encrypts** the JSON content to the user’s own pubkey (encrypt-to-self).
4. App connects to relay, **NIP-42 authenticates**, then publishes the event.
5. Other devices (e.g. Android) connect with the same keypair, authenticate, fetch events, decrypt, and show the same UTXO list.

## Tech choices (for security-minded review)

- **Rust (Linux)** – Memory safety, no GC, strong crypto crates; suitable for handling sensitive metadata.
- **Kotlin (Android)** – Android Keystore for key material; Kostr or similar for Nostr.
- **NIP-42** – Optional: when the relay implements it, the client authenticates; otherwise the client proceeds without auth.
- **NIP-44** – All app data (kind 30078 content) is encrypted to the user’s pubkey; no plaintext on the relay.
- **wss:// only** – Relay URLs must use wss://; ws:// is rejected so data is not sent in cleartext in transit.
- **Kind 30078 + `d` tag** – Replaceable events per NIP-78; one canonical record per `d` value.

## Repo layout

```
nomoxcel-utxo/
├── apps/
│   ├── linux/          # Rust CLI + GUI (nomoxcel-utxo-gui)
│   └── android/        # Kotlin Android app
├── packages/
│   └── spec/           # Event schema, d-tag registry, shared docs
├── docs/               # Architecture, security, data model, testing
├── .github/            # Issue/PR templates, optional CI
├── SECURITY.md         # Vulnerability reporting
└── README.md
```

See [SECURITY.md](SECURITY.md) for threat model, [DATA_MODEL.md](DATA_MODEL.md) for event format, and [PLATFORM_PARITY.md](PLATFORM_PARITY.md) for Linux GUI reference and Android parity for cross-platform sync.
