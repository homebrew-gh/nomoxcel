# Data model (Nostr events)

All data is stored as **Nostr events** on your relay. For a concise reference of **kind and all payload fields**, see [KIND_EVENTS.md](KIND_EVENTS.md). Content is **NIP-44 encrypted** to your own pubkey so the relay cannot read it.

**Linux and Android must both read and write these payloads identically** (same d-tags, same JSON shapes, same replaceable-event semantics). The Linux app is the reference; see [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) for sync logic that Android must follow.

## Event kind and tags

| Field   | Value |
|--------|--------|
| **Kind** | `30078` (NIP-78: application-specific data) |
| **`d` tag** | Unique identifier for the record (see below). Replaceable: one event per `(pubkey, kind, d)`. |

Namespace: `io.nomoxcel.utxo.<resource>`.

## `d` tag registry

| `d` value | Description |
|-----------|-------------|
| `io.nomoxcel.utxo.settings` | Global app settings (relay URL, display preferences). |
| `io.nomoxcel.utxo.utxos` | Full list of UTXO records (extended with wallet, cost basis, fees, assignment). |
| `io.nomoxcel.utxo.purchases` | Full list of exchange purchase records. |
| `io.nomoxcel.utxo.purchase_groups` | Groups of purchases (e.g. "Batch for cold storage"); assignable to UTXOs. |
| `io.nomoxcel.utxo.wallets` | Wallet definitions (e.g. "Cold storage", "Hot"); UTXOs can be assigned to a wallet. |
| `io.nomoxcel.utxo.funds` | Fund definitions (e.g. "Emergency Fund", "House Fund"); UTXOs can be assigned to a fund for filtered summary views. |
| `io.nomoxcel.utxo.spends` | Spend records (sales/disposals of UTXOs: amount, price, vendor, optional selling fees, reference). |
| `io.nomoxcel.utxo.transfers` | Non-sale UTXO moves/consolidations (preserve purchase lots; network fees are not a disposal). |

## Encrypted payload (NIP-44)

Each event’s `content` is **NIP-44 v2** ciphertext of a JSON object, encrypted to **your own pubkey**. Only clients with the same keypair can decrypt.

---

## Payload: UTXO list (`io.nomoxcel.utxo.utxos`)

Schema version: **2** (added wallet, cost basis, fees, assignment, address, received_at). Optional **`fund_id`** (references `io.nomoxcel.utxo.funds`) for assigning a UTXO to a fund.

```json
{
  "v": 2,
  "updated_at": "2026-02-13T12:00:00Z",
  "utxos": [
    {
      "id": "txid#vout",
      "txid": "hex-txid",
      "vout": 0,
      "amount_sats": 100000,
      "label": "savings",
      "block_height": 850000,
      "derivation_hint": "m/84'/0'/0'/1/0",
      "wallet_id": "wallet-uuid",
      "address": "bc1q...",
      "cost_basis_usd": 4500.00,
      "fees_sats": 500,
      "group_id": "group-uuid",
      "received_at": "2026-01-15T14:00:00Z",
      "fund_id": "fund-uuid"
    }
  ]
}
```

- **`v`**: Schema version (integer). Bump when adding/removing fields.
- **`updated_at`**: ISO 8601 UTC of last modification.
- **`utxos`**: Array of UTXO records.
  - **`id`**: Unique id, e.g. `txid#vout`.
  - **`txid`**, **`vout`**, **`amount_sats`**: Core outpoint and amount (required).
  - **`label`**: Optional user label (e.g. wallet tx label).
  - **`block_height`**, **`derivation_hint`**: Optional (unchanged from v1).
  - **`wallet_id`**: Optional; references `io.nomoxcel.utxo.wallets` entry for "by wallet" views.
  - **`address`**: Optional on-chain address for this output (for display/tracking).
  - **`cost_basis_usd`**: Optional; **USD per BTC** acquisition price for this UTXO (from assigned purchases/group). Implementations store $/BTC, not total USD.
  - **`fees_sats`**: Optional; network fees paid (sats) for the tx that created this UTXO.
  - **`group_id`**: Optional; references a purchase group when this UTXO was funded by a grouped batch.
  - **`received_at`**: Optional ISO 8601 UTC when the UTXO was received (for "by year" summary).
  - **`fund_id`**: Optional; references `io.nomoxcel.utxo.funds` entry. Used to show summary stats per fund (e.g. Emergency Fund, House Fund).

---

## Payload: Funds (`io.nomoxcel.utxo.funds`)

List of user-defined funds for grouping UTXOs (one replaceable event with full array).

```json
{
  "v": 2,
  "updated_at": "2026-02-13T12:00:00Z",
  "funds": [
    {
      "id": "uuid",
      "name": "Emergency Fund",
      "created_at": "2026-01-01T00:00:00Z"
    }
  ]
}
```

- **`v`**: Schema version (integer).
- **`updated_at`**: ISO 8601 UTC of last modification.
- **`funds`**: Array of fund records.
  - **`id`**: Unique id (e.g. UUID).
  - **`name`**: Display name (e.g. "Emergency Fund", "House Fund").
  - **`created_at`**: Optional ISO 8601 UTC.

---

## Payload: Purchases (`io.nomoxcel.utxo.purchases`)

List of exchange purchases (one replaceable event with full array).

```json
{
  "v": 1,
  "updated_at": "2026-02-13T12:00:00Z",
  "purchases": [
    {
      "id": "uuid",
      "exchange": "Swan",
      "purchase_date": "2026-01-10T00:00:00Z",
      "btc_amount_sats": 500000,
      "btc_price_usd": 45000.00,
      "reference_number": "SW-12345",
      "group_id": "group-uuid"
    }
  ]
}
```

- **`purchases`**: Array of purchase records.
  - **`id`**: Unique id (e.g. UUID).
  - **`exchange`**: Exchange name (string).
  - **`purchase_date`**: ISO 8601 date or datetime.
  - **`btc_amount_sats`**: Amount of Bitcoin purchased (integer).
  - **`btc_price_usd`**: Price of Bitcoin at purchase (number; USD per BTC).
  - **`reference_number`**: Optional; order/receipt id for tracking.
  - **`group_id`**: Optional; set when user adds this purchase to a group (for cold-storage assignment).

---

## Payload: Purchase groups (`io.nomoxcel.utxo.purchase_groups`)

Groups of purchases that can be assigned to a UTXO when moved to cold storage.

```json
{
  "v": 1,
  "updated_at": "2026-02-13T12:00:00Z",
  "groups": [
    {
      "id": "uuid",
      "name": "Jan 2026 cold storage",
      "purchase_ids": ["purchase-uuid-1", "purchase-uuid-2"],
      "allocations": [
        { "purchase_id": "purchase-uuid-1", "sats": 100000, "fees_sats": 50 },
        { "purchase_id": null, "sats": 50000, "fees_sats": 0, "acquired_at": "2025-12-01T00:00:00Z", "basis_usd_total": 25.0, "is_fallback": true }
      ],
      "created_at": "2026-01-20T00:00:00Z"
    }
  ]
}
```

- **`groups`**: Array of groups.
  - **`id`**: Unique id (e.g. UUID).
  - **`name`**: User-defined name.
  - **`purchase_ids`**: Array of purchase `id`s in this group.
  - **`allocations`**: Active lot ownership. `purchase_id` may be `null` for a manual/fallback lot, which must preserve `acquired_at`, total USD basis in `basis_usd_total`, and `is_fallback: true`.
  - **`created_at`**: Optional ISO 8601.

When a group is assigned to a UTXO, the UTXO gets `group_id`; `cost_basis_usd` remains the weighted **USD per BTC**, never total USD. Only groups referenced by active UTXOs consume purchase sats. Transfer snapshots preserve retired groups for audit and exact reversal.

---

## Payload: Spends (`io.nomoxcel.utxo.spends`)

List of spend records (sales/disposals of UTXOs). One replaceable event with full array.

```json
{
  "v": 1,
  "updated_at": "2026-02-13T12:00:00Z",
  "spends": [
    {
      "id": "uuid",
      "utxo_ids": ["txid#0"],
      "total_sats": 100000,
      "sell_price_usd": 97000.00,
      "exchange_vendor": "Coinbase",
      "reference_number": "CB-123",
      "spend_date": "2026-02-10T00:00:00Z",
      "sale_fees_usd": 2.50,
      "utxo_disposals": [{
        "utxo_id": "txid#0",
        "sats_disposed": 100000,
        "cost_basis_usd": 45.0,
        "lots": [{
          "purchase_id": "purchase-uuid-1",
          "acquired_at": "2024-01-10T00:00:00Z",
          "sats_disposed": 100000,
          "basis_usd": 45.0,
          "is_fallback": false
        }]
      }]
    }
  ]
}
```

- **`v`**: Schema version (integer).
- **`updated_at`**: ISO 8601 UTC of last modification.
- **`spends`**: Array of spend records.
  - **`id`**: Unique id (e.g. UUID).
  - **`utxo_ids`**: List of UTXO ids that were spent in this disposal.
  - **`total_sats`**: Total sats disposed in this spend.
  - **`sell_price_usd`**: Price per BTC (USD) at time of sale; used to compute proceeds for tax.
  - **`exchange_vendor`**: Where the user sold (exchange or vendor name).
  - **`reference_number`**: Optional; receipt or order id.
  - **`spend_date`**: Optional ISO 8601 date of the sale (for tax: date disposed).
  - **`sale_fees_usd`**: Optional; fees paid at time of sale (e.g. exchange fee). Reduces net proceeds for tax (proceeds = total_sats × sell_price_usd / 1e8 − sale_fees_usd).
  - **`utxo_disposals[].lots`**: Immutable sale-time lot snapshots. `basis_usd` and disposal `cost_basis_usd` are total USD amounts. Tax export prefers these snapshots over mutable active state.

---

## Payload: Transfers (`io.nomoxcel.utxo.transfers`)

Non-sale moves and consolidations (N inputs → 1 or 2 outputs). **Not** a tax disposal — do not include in Spend / Form 8949 paths.

**Fee rule:** `network_fees_sats` reduce output amounts (`sum(sources) − fees = destination.amount_sats + optional change.amount_sats`). Fee sats are removed from purchase lots **proportionally**; remaining lots keep each purchase’s original `$/BTC`. A partial send (test transaction) keeps leftover sats as a `change` output in the source wallet at a **new change address** (not the spent UTXO address). Both destination and change addresses are stored for provenance. Fee sats are **not** recorded as a Spend. Total USD basis on the outputs is slightly lower than the sum of source bases (the fee-portion basis drops with those sats).

**Acquisition dates** never reset: tax lots continue to use original `purchase_date` values from preserved allocations.

```json
{
  "v": 2,
  "updated_at": "2026-03-01T12:00:00Z",
  "transfers": [
    {
      "id": "uuid",
      "operation_id": "stable-operation-id",
      "status": "committed",
      "revision": 1,
      "transfer_date": "2026-03-01T00:00:00Z",
      "label": "Consolidate cold storage",
      "network_fees_sats": 1200,
      "sources": [
        {
          "utxo_id": "txidA#0",
          "txid": "txidA",
          "vout": 0,
          "address": "bc1q...",
          "wallet_id": "wallet-uuid",
          "wallet_name": "Cold storage",
          "amount_sats": 500000,
          "group_id": "g1",
          "cost_basis_usd": 45000.0,
          "received_at": "2026-01-15T00:00:00Z",
          "allocations": [
            { "purchase_id": "p1", "sats": 500000, "fees_sats": 0 }
          ]
        }
      ],
      "destination": {
        "utxo_id": "pending#uuid",
        "txid": "pending",
        "vout": 0,
        "address": "bc1q...",
        "wallet_id": "wallet-uuid",
        "wallet_name": "Hardware wallet",
        "fund_id": null,
        "amount_sats": 998800,
        "group_id": "g_new",
        "allocations": [
          { "purchase_id": "p1", "sats": 499400, "fees_sats": 600 },
          { "purchase_id": "p2", "sats": 499400, "fees_sats": 600 }
        ]
      }
    }
  ]
}
```

- **`transfers`**: Array of transfer records.
  - **`id`**: Stable operation-derived id.
  - **`operation_id` / `status` / `revision`**: Reconciliation metadata. Publish `intent` before apply projections, `reversing` before reverse projections, and `committed` only after apply succeeds; this is idempotent convergence, not atomicity.
  - **`transfer_date`**: ISO 8601 when the move occurred (supports historical backfill).
  - **`label`**: Optional user label.
  - **`network_fees_sats`**: Miner fees for this hop.
  - **`sources`**: Snapshots of retired input UTXOs (outpoint, address, `wallet_id`, `wallet_name`, amount, group_id, allocations, and exact `group_snapshot`). Required for provenance and exact reversal after active ownership moves.
  - **`destination`**: New UTXO identity (may use `txid: "pending"` until confirmed), `wallet_id`, snapshotted `wallet_name`, address, amount, new `group_id`, and fee-adjusted merged `allocations`.

New writes snapshot both wallet id and display name. Historical views prefer `wallet_name`, so a later rename or deletion does not rewrite transfer history. Older transfers without `wallet_name` fall back to the current wallet record, then the wallet id/deleted-wallet label.

**Apply rules:** Source UTXOs are removed from the active UTXO list; a new destination UTXO and purchase group are added; an optional change UTXO/group is added when the send amount is less than `sum(sources) − fees`; the transfer record is appended. Invariant: `sum(source.amount_sats) = destination.amount_sats + change.amount_sats + network_fees_sats`.

**Reverse:** Deleting a transfer restores source UTXOs and removes the destination UTXO/group, only if the destination has not been spent or transferred onward.

**Unassigned sources:** UTXOs with no purchase group carry a fallback allocation (`purchase_id: null`, `is_fallback: true`, `basis_usd_total` from manual `cost_basis_usd` math or `0`). Unsubstantiated basis is treated as $0 for tax (IRS substantiation burden).

---

## Payload: Wallets (`io.nomoxcel.utxo.wallets`)

Wallet list for organizing UTXOs (e.g. "Cold storage", "Hot", "Savings").

```json
{
  "v": 2,
  "updated_at": "2026-02-13T12:00:00Z",
  "wallets": [
    {
      "id": "uuid",
      "name": "Cold storage",
      "created_at": "2026-01-01T00:00:00Z",
      "archived_at": null
    }
  ]
}
```

- **`wallets`**: Array of wallet records.
  - **`id`**: Unique id (e.g. UUID).
  - **`name`**: Display name.
  - **`created_at`**: Optional ISO 8601.
  - **`archived_at`**: Optional ISO 8601 archive timestamp; omitted or `null` means active.

Archived wallets are excluded from new assignment/destination selectors, but remain resolvable for active UTXOs, filters, provenance, and audit history. A wallet may be permanently deleted only when no active UTXO, transfer snapshot, or spend source snapshot references its id.

---

## Payload: Settings (`io.nomoxcel.utxo.settings`)

```json
{
  "v": 1,
  "relay_url": "wss://your-relay.example.com",
  "updated_at": "2026-02-13T12:00:00Z"
}
```

(Unchanged; optional display/currency prefs can be added later.)

---

## What we never store

- Bitcoin seeds or private keys
- Extended public keys (xpub), unless explicitly documented and encrypted
- Unencrypted data on disk (encrypted or in-memory only when needed)

## Schema (machine-readable)

See `packages/spec/schemas/` for JSON Schema for each payload. Linux and Android apps use these for validation and types.
