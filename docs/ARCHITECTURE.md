# Architecture

```
┌─────────────┐   HTTPS, /api/v1    ┌───────────────────────────┐
│  Web app    │◄───────────────────►│  nomoxcel (server/)       │
│  (browser)  │   session cookie    │   records, operations     │      ┌──────────────────┐
└─────────────┘                     │   importer, prices, MCP   │─────►│ Your own Mempool,│
                                    │   SQLite: nomoxcel.db     │      │ then mempool.space│
┌─────────────┐   HTTPS, /api/v1    │                           │      └──────────────────┘
│ Android app │◄───────────────────►│                           │
│ sealed copy │   session token     │                           │
└─────────────┘                     └───────────────────────────┘
```

## Principles

1. **It is yours.** The server, its database and its backups are on a machine you run.
2. **No Bitcoin keys, and no Nostr secret key.** The server holds metadata. A Nostr key only signs in,
   and stays in its extension or signer.
3. **Each operation is one request and one transaction.** Assigning purchases, recording a sale, moving
   coins and undoing either are written whole or not at all.
4. **The server decides what is stored.** The apps' own maths is for previews and insights, and is
   held to the same test vectors (`docs/vectors/`, rule N6).
5. **Sats are whole numbers and dollars are exact decimals.** Dollars and prices are strings in the API.

## Parts

| Part | Role |
|---|---|
| [`server/`](../server/) | One binary, `nomoxcel`. The shared crate gives it accounts, sessions, households, the change feed, backups and the outbound-request rules; this repo adds the records, the lot arithmetic, the importer and the prices |
| [`apps/web/web`](../apps/web/web/) | The web app. The server serves its build |
| [`packages/start9`](../packages/start9/) | Both of those as a StartOS package |
| [`apps/android`](../apps/android/) | The Android app. It keeps a sealed copy, current from the change feed, to read offline. Simple edits wait for the server; assigning and selling need it |

The records are described in [SCHEMA.md](../SCHEMA.md), the rules they keep in
[INVARIANTS.md](../INVARIANTS.md), the API in [openapi.json](openapi.json), and the zip the importer
reads in [EXPORT_FORMAT.md](EXPORT_FORMAT.md).
