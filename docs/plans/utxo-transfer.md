# Plan: UTXO Transfer (move / consolidate)

**Status:** Implemented (web); Android parity pending.

**Related:** [wallet-xpub-derived-addresses.md](wallet-xpub-derived-addresses.md) (next receive address for destination). Wallet delete is **blocked** until no UTXOs reference that wallet; Transfer is how users clear assignments.

## Purpose

Move one or many UTXOs to a **new destination** (another wallet and/or address), including **consolidation** (multiple inputs → one new UTXO). Records **on-chain miner fees** so the new UTXO **`amount_sats`** is correct. Preserves purchase lots for tax; **never** creates a Spend.

## Fee and lot rules

- `destination.amount_sats = sum(sources.amount_sats) − network_fees_sats`
- Fee sats are removed from lots **proportionally**; remaining sats keep each purchase’s original `$/BTC`
- Fee sats are **not** a taxable disposal
- Acquisition dates stay on original purchases
- Source UTXOs are snapshotted on the transfer record (including `wallet_id`) then removed from the active list
- Destination gets a **new** purchase group with merged fee-adjusted allocations

## User flow

1. **Select** any UTXO(s) from the list (multi-select).
2. **Destination:** address + target wallet (required for new hop); optional fund, label, historical transfer date.
3. **Network fee:** user enters fees in sats.
4. Preview lot table → confirm. Destination may use `txid: "pending"` until filled in.

## Not the same as Spend

Spend records are **tax disposals**. Transfer is a **non-sale on-chain move**: carry cost basis forward; exclude from Summary/tax disposal calculations.

## Data model

Replaceable payload `io.nomoxcel.utxo.transfers` — see [DATA_MODEL.md](../DATA_MODEL.md) and [transfers.json](../../packages/spec/schemas/transfers.json).

## Provenance diagram

Left-to-right flow: purchases → UTXO hops (with **wallet name** on each card) → transfer hubs → destination UTXOs → optional spend. Navigable; click a node for lot detail.

## Implementation checklist

- [x] Design Transfer payload + JSON schema; update DATA_MODEL / KIND_EVENTS
- [x] Web models, transferMath, relay sync
- [x] UI: multi-select → destination → fees → confirm
- [x] Persist UTXO list changes + transfer record atomically (conceptually)
- [x] Summary / tax paths: exclude Transfer from disposal calculations
- [x] Provenance flow diagram (web)
- [ ] Android + Linux parity
