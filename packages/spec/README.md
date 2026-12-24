# nomoxcel-utxo spec

Shared specification for Nostr events and payloads used by the old relay apps. Nothing here writes them any more; the importer reads them from an export. The server's own contract is [`docs/openapi.json`](../../docs/openapi.json).

- **Event kind**: `30078` (NIP-78)
- **Encryption**: NIP-44 (encrypt-to-self)
- **Authentication**: NIP-42 to the relay

## Contents

- `schemas/` – JSON Schema for encrypted payloads (UTXO list, settings)
- `d-tags.md` – Registry of `d` tag values
- [../../docs/KIND_EVENTS.md](../../docs/KIND_EVENTS.md) – Kind 30078 and all payload data fields

Implementations must validate payloads against these schemas before encrypting and after decrypting.
