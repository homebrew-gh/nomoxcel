# Plan: Wallet xpub and derived addresses

**Status:** Not implemented (design only).

## Goal

Let users paste an **xpub per wallet** in **Wallet Config** (Settings). After input, a **button** opens a **new window** that:

- At the top: **Receive** and **Change** (external `.../0/i` vs internal `.../1/i`).
- Lists derived addresses (gap limit past last used/skipped).
- **Used:** UTXOs with this `wallet_id` whose **`address`** matches derived (normalized); optional **`derivation_hint`** later.
- **Skipped:** User marks an index used off-app; persisted on wallet (**receive** / **change** skip lists).
- **Next receive:** lowest receive index neither used nor skipped.

The **Change** tab uses the same semantics and aligns with future spend/change modeling.

## Skip, xpub removal, DELETE confirmations

- **Skip:** persisted on wallet; syncs across devices.
- **Remove xpub:** only the wallet record is updated (clear xpub + skips); **never** mutate UTXO list fields (`address`, `wallet_id`, etc.).
- **Remove xpub** and **delete wallet:** two-step confirm, then a text field must match exactly **`DELETE`** before the final action (Android + Linux).

## Wallet delete rule

- **You cannot delete a wallet if any UTXO has that wallet’s `wallet_id`.**
- UI copy should direct users to **[Transfer](utxo-transfer.md)** first to move coins off that wallet assignment.
- When the guard passes (zero UTXOs), **delete wallet** still uses the **DELETE**-typed confirmation.

## Where in the app

- **Android:** [SettingsScreen.kt](../../apps/android/app/src/main/kotlin/io/nomoxcel/utxo/ui/screens/SettingsScreen.kt)
- **Linux:** [nomoxcel-utxo-gui.rs](../../apps/linux/src/bin/nomoxcel-utxo-gui.rs) (Wallet config window + derived-address window)

## Data model

- Extend **Wallet** with optional **`xpub`**, **`receive_skipped_indices`**, **`change_skipped_indices`** (shape TBD; keep sorted unique integers per chain).
- Bump **`WalletListPayload` `v`** and [packages/spec/schemas/](../../packages/spec/schemas/).
- Update [DATA_MODEL.md](../DATA_MODEL.md) and **“What we never store”** to allow documented optional wallet xpub (still NIP-44 encrypted to self).

## Implementation checklist

- [ ] Schema + spec + Rust/Kotlin `Wallet` types
- [ ] HD/address derivation libraries (Android + Linux); default **BIP84** account xpub unless scope expands
- [ ] Settings: per-wallet name, xpub, save; **View derived addresses** when xpub valid
- [ ] Derived-address UI: Receive \| Change, Used / Skipped / Available, **Skip** action, next receive callout
- [ ] Used detection from UTXO `address` match; next index excludes skips
- [ ] Clear xpub: wallet-only update; no UTXO cascade
- [ ] DELETE-gated remove xpub and delete wallet
- [ ] Block wallet delete when any UTXO references `wallet_id`
- [ ] *(Optional)* Assign-UTXO sheet: pre-fill next receive + `derivation_hint`

## Caveats

Account-level xpub must match the real wallet (network, script type). Xpub is sensitive; treat like other encrypted payloads.
