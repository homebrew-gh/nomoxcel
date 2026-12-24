# Nostr kind events

> **History.** This describes the old relay apps. NoMoXcel now has its own server ([ARCHITECTURE.md](ARCHITECTURE.md)), and only the importer still reads this data, from an export.

This document describes the **Nostr event kinds** and **data fields** used by nomoxcel-utxo. All app data is stored as replaceable events on the user’s relay; content is **NIP-44 encrypted** to the user’s own pubkey.

For full JSON examples and schema versions, see [DATA_MODEL.md](DATA_MODEL.md).

---

## Event kind

| Property | Value |
|----------|--------|
| **Kind** | `30078` |
| **NIP** | [NIP-78](https://nips.nostr.com/78) (application-specific data) |
| **Replaceable** | Yes. One event per `(pubkey, kind, d)`; publishing again overwrites. |
| **Content** | NIP-44 v2 ciphertext (encrypt-to-self). Decrypt to get JSON payload. |

There is **one kind** for all app data. The **`d` tag** on each event identifies which record type it is (see table below).

---

## d-tag registry

| `d` tag | Description |
|---------|-------------|
| `io.nomoxcel.utxo.settings` | Global app settings (relay URL, display preferences). |
| `io.nomoxcel.utxo.utxos` | Full list of UTXO records. |
| `io.nomoxcel.utxo.purchases` | Full list of exchange purchase records. |
| `io.nomoxcel.utxo.purchase_groups` | Groups of purchases (e.g. for cold-storage assignment). |
| `io.nomoxcel.utxo.wallets` | Wallet definitions (e.g. Cold storage, Hot). |
| `io.nomoxcel.utxo.funds` | Fund definitions (e.g. Emergency Fund); UTXOs can be assigned for filtered summary. |
| `io.nomoxcel.utxo.spends` | Spend records (sales/disposals of UTXOs: amount, price, vendor, optional selling fees). |
| `io.nomoxcel.utxo.transfers` | Non-sale moves/consolidations (carry cost basis; not a tax disposal). |

Namespace: `io.nomoxcel.utxo.<resource>`. Do not use other prefixes for official app data.

---

## Payload: Settings (`io.nomoxcel.utxo.settings`)

Top-level app settings (one replaceable event).

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version. |
| `relay_url` | string | No | User’s relay URL (wss:// only). |
| `updated_at` | string (ISO 8601) | No | Last modification time (UTC). |

*(Optional display/currency preferences may be added later.)*

---

## Payload: UTXO list (`io.nomoxcel.utxo.utxos`)

Full list of UTXO records (one replaceable event with array). Schema version **2**.

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version (currently 2). |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `utxos` | array | Yes | Array of UTXO objects. |

**Fields per UTXO**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique id (e.g. `txid#vout`). |
| `txid` | string | Yes | Transaction id (hex). |
| `vout` | integer | Yes | Output index. |
| `amount_sats` | integer | Yes | Amount in satoshis. |
| `label` | string | No | User label (e.g. wallet tx label). |
| `block_height` | integer | No | Block height when confirmed. |
| `derivation_hint` | string | No | Derivation path (e.g. `m/84'/0'/0'/1/0`). |
| `wallet_id` | string | No | References `io.nomoxcel.utxo.wallets` entry. |
| `address` | string | No | On-chain address for this output. |
| `cost_basis_usd` | number | No | Weighted acquisition price in USD per BTC (not total USD). |
| `fees_sats` | integer | No | Network fees (sats) for the tx that created this UTXO. |
| `group_id` | string | No | References a purchase group when funded by a grouped batch. |
| `received_at` | string (ISO 8601) | No | When the UTXO was received (for “by year” summary). |
| `fund_id` | string | No | References `io.nomoxcel.utxo.funds` entry (for per-fund summary). |

---

## Payload: Purchases (`io.nomoxcel.utxo.purchases`)

Full list of exchange purchase records (one replaceable event with array).

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version. |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `purchases` | array | Yes | Array of purchase objects. |

**Fields per purchase**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique id (e.g. UUID). |
| `exchange` | string | Yes | Exchange name (e.g. Swan, Coinbase). |
| `purchase_date` | string (ISO 8601) | Yes | Date or datetime of purchase. |
| `btc_amount_sats` | integer | Yes | Amount of Bitcoin purchased (sats). |
| `btc_price_usd` | number | Yes | Price per BTC at purchase (USD). |
| `reference_number` | string | No | Order/receipt id for tracking. |
| `group_id` | string | No | Set when user adds purchase to a group (for cold-storage assignment). |

---

## Payload: Purchase groups (`io.nomoxcel.utxo.purchase_groups`)

Groups of purchases that can be assigned to a UTXO (e.g. when moving to cold storage).

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version (2). |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `groups` | array | Yes | Array of group objects. |

**Fields per group**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique id (e.g. UUID). |
| `name` | string | Yes | User-defined name (e.g. “Jan 2026 cold storage”). |
| `purchase_ids` | array of strings | Yes | Array of purchase `id`s in this group. |
| `allocations` | array | No | Active lot ownership. Includes received/fee sats; fallback rows use `purchase_id: null`, `acquired_at`, total `basis_usd_total`, and `is_fallback: true`. |
| `created_at` | string (ISO 8601) | No | When the group was created. |

Only groups referenced by active UTXOs consume purchase sats. Transfer snapshots preserve removed source groups for audit/reversal. A UTXO's `cost_basis_usd` is always USD per BTC.

---

## Payload: Wallets (`io.nomoxcel.utxo.wallets`)

Wallet definitions for organizing UTXOs (e.g. Cold storage, Hot, Savings).

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version. |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `wallets` | array | Yes | Array of wallet objects. |

**Fields per wallet**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique id (e.g. UUID). |
| `name` | string | Yes | Display name. |
| `created_at` | string (ISO 8601) | No | When the wallet was created. |
| `archived_at` | string (ISO 8601) or null | No | Archive timestamp; omitted/null means active. |

Archived wallets remain available for historical name resolution but are excluded from new assignments. Permanent deletion is allowed only when the wallet id is absent from active UTXOs, transfer snapshots, and spend source snapshots.

---

## Payload: Funds (`io.nomoxcel.utxo.funds`)

Fund definitions for grouping UTXOs (e.g. Emergency Fund, House Fund); used for filtered summary views.

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version. |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `funds` | array | Yes | Array of fund objects. |

**Fields per fund**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique id (e.g. UUID). |
| `name` | string | Yes | Display name (e.g. “Emergency Fund”). |
| `created_at` | string (ISO 8601) | No | When the fund was created. |

UTXOs may have an optional `fund_id` (in the UTXO list payload) referencing a fund.

---

## Payload: Spends (`io.nomoxcel.utxo.spends`)

Spend records (sales/disposals of UTXOs). One replaceable event with full array.

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version. |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `spends` | array | Yes | Array of spend objects. |

**Fields per spend**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique id (e.g. UUID). |
| `utxo_ids` | array of strings | Yes | List of UTXO ids that were spent in this disposal. |
| `total_sats` | integer | Yes | Total sats disposed in this spend. |
| `sell_price_usd` | number | Yes | Price per BTC (USD) at time of sale; used for proceeds. |
| `exchange_vendor` | string | Yes | Where the user sold (exchange or vendor name). |
| `reference_number` | string | No | Receipt or order id. |
| `spend_date` | string (ISO 8601) | No | Date of the sale (for tax: date disposed). |
| `sale_fees_usd` | number | No | Fees paid at time of sale (e.g. exchange fee). Reduces net proceeds: proceeds = total_sats × sell_price_usd / 1e8 − sale_fees_usd. |
| `utxo_disposals` | array | No | Per-UTXO disposal detail. Each disposal may contain immutable `lots[]` with nullable `purchase_id`, `acquired_at`, `sats_disposed`, total `basis_usd`, and `is_fallback`. |

---

## Payload: Transfers (`io.nomoxcel.utxo.transfers`)

Non-sale UTXO moves/consolidations (N inputs → 1 output). Carry cost basis forward; **never** treat as a Spend.

**Top-level fields**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `v` | integer | Yes | Schema version (2). |
| `updated_at` | string (ISO 8601) | Yes | Last modification time (UTC). |
| `transfers` | array | Yes | Array of transfer objects. |

**Fields per transfer**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Stable operation-derived id. |
| `operation_id` | string | Yes | Stable idempotency/reconciliation key. |
| `status` | string | Yes | `intent` is published before apply projections, `reversing` before reverse projections, and `committed` after apply projections succeed. |
| `revision` | integer | Yes | Snapshot revision, incremented by safe destination finalization. |
| `transfer_date` | string (ISO 8601) | Yes | When the move occurred. |
| `label` | string | No | User label. |
| `network_fees_sats` | integer | Yes | Miner fees for this hop (not a tax disposal). |
| `sources` | array | Yes | Snapshots of input UTXOs (outpoint, `wallet_id`, `wallet_name`, allocations). |
| `destination` | object | Yes | New UTXO identity, `wallet_id`, snapshotted `wallet_name`, amount, group_id, allocations. |
| `change` | object | No | Leftover output when only part of the source sats are sent. |

Invariant: `sum(sources[].amount_sats) = destination.amount_sats + change.amount_sats + network_fees_sats`. Source snapshots include exact removed purchase-group metadata. Replaceable events are independent: the intent/commit protocol supports convergence and idempotent retry but does not claim atomicity.

New transfers snapshot both wallet id and name. Historical display prefers the snapshot so later wallet rename/deletion does not alter past hops; old payloads without `wallet_name` remain valid and use current-wallet/id fallback.

---

## Summary

| Kind | d-tag | Payload root | Replaceable |
|------|-------|--------------|-------------|
| 30078 | `io.nomoxcel.utxo.settings` | `v`, `relay_url`, `updated_at` | Yes |
| 30078 | `io.nomoxcel.utxo.utxos` | `v`, `updated_at`, `utxos[]` | Yes |
| 30078 | `io.nomoxcel.utxo.purchases` | `v`, `updated_at`, `purchases[]` | Yes |
| 30078 | `io.nomoxcel.utxo.purchase_groups` | `v`, `updated_at`, `groups[]` | Yes |
| 30078 | `io.nomoxcel.utxo.wallets` | `v`, `updated_at`, `wallets[]` | Yes |
| 30078 | `io.nomoxcel.utxo.funds` | `v`, `updated_at`, `funds[]` | Yes |
| 30078 | `io.nomoxcel.utxo.spends` | `v`, `updated_at`, `spends[]` | Yes |
| 30078 | `io.nomoxcel.utxo.transfers` | `v`, `updated_at`, `transfers[]` | Yes |

All events use **kind 30078**, are **replaceable** (one per pubkey + d-tag), and have **NIP-44 encrypted** content. See [DATA_MODEL.md](DATA_MODEL.md) for full JSON examples and [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) for sync and flow details.
