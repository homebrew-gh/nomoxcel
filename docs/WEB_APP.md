# Web app

The web app ([`apps/web/web`](../apps/web/web/)) is React and Vite. The server
([`server/`](../server/)) serves its build and answers its requests at `/api/v1`.

## Layout

| Path | What |
|---|---|
| `src/server/` | Sign-in, the data provider, settings, the import screen, transaction ids |
| `src/lib/server/` | Requests, sessions and signers, reading records, making changes |
| `src/routes`, `src/components` | The tabs, insights and panels |
| `src/lib` | Maths for previews and insights: pure functions, with their tests beside them |
| `tests/` | The app's code against a real server holding made-up records |

## Signing in

- **A Nostr key:** a browser extension (NIP-07) or a signer app through its link (NIP-46) signs a
  one-minute challenge from the server. The key itself never reaches the app or the server.
- **A username and password.**
- **Joining:** by an invitation link, or with a Nostr key that was invited.

The session is a cookie that scripts can't read. Nothing secret is put in browser storage or a URL. An
invitation's token is in the part of the link after `#`, which browsers don't send.

## Changes

Each change is one request, and the server works out what to store. If an answer is lost, trying again
doesn't record a sale twice. An edit names the version it saw, so a change made elsewhere in the meantime
isn't overwritten.

See [SECURITY.md](SECURITY.md) for the threat model and [DEV_SETUP.md](DEV_SETUP.md) for running it.
