# Platform parity: Linux GUI reference for Android

This doc describes **what the Linux GUI currently implements** so the Android app can build equivalent functionality and you can test **cross-platform data sync** (same keypair, same relay, same data on both devices).

**Sync compatibility** depends on both apps using the same **d-tags**, **payload shapes** (see [DATA_MODEL.md](DATA_MODEL.md)), and **read/write pattern** (fetch replaceable event → decrypt → update array → encrypt → publish replaceable). The Linux GUI is the reference; Android should mirror these behaviors.

---

## 1. Linux GUI: what’s implemented

### 1.1 Screens and flow

| Screen | Purpose |
|--------|--------|
| **Login** | Single field: nsec (secret key). Validates key; on success → Relay setup or Main. |
| **Relay setup** | Shown when user has keys but no saved relay. URL field (wss:// only); “Connect and save” tests connection then stores credentials + relay. |
| **Main** | Purchases list + Add purchase form. Top bar: Settings menu, BTC price (top-right), Refresh, Log out. |

- **First launch**: Login → (if no relay) Relay setup → Main.
- **Later launches**: If credentials + relay exist, open directly to Main.
- **Log out**: Clears credentials and relays file; returns to Login.

### 1.2 Relay handling

- **wss:// only**: Only URLs starting with `wss://` are accepted (no `ws://`) for user data safety. Reject and show an error for `ws://`.
- **Multiple relays**: User can add more than one relay in **Settings → Relay settings**. List is stored locally (see § 2). **Primary relay** for sync is the first in the list.
- **Relay settings UI**:
  - Explainer: data is NIP-44 encrypted; only use wss://; relay list is stored locally (not on the relay).
  - List of relays with **connection status**: green = connected, red = failed, yellow = unknown. “Refresh status” checks each relay.
  - “Add relay” with URL input; validate wss:// only.
- **Persistence**: Relay list is **local only** (file `relays`, see § 2). Not stored on the Nostr relay.

### 1.3 Purchases (sync with Android)

- **List**: Fetch kind 30078 for the user’s pubkey; find event with d-tag `io.nomoxcel.utxo.purchases`; decrypt NIP-44; parse as `PurchaseListPayload`; display rows.
- **Columns** (left to right): **Exchange** | **Date** | **Sats** | **Price (USD)** | **≈USD** | **Reference**.  
  - **Reference** is `reference_number` from the payload; show “—” when missing.
- **Add purchase**: Form fields: Exchange, Date, Sats, Price (USD), Reference (optional). On submit: fetch current purchases event (or empty), append new item with new UUID, set `updated_at`, encrypt, publish replaceable event (same kind, same d-tag). Then refresh list.
- **Auto-load**: When Main is shown and a relay is already set up, the app fetches purchases once automatically (no need to press Refresh on open).
- **Refresh**: Manual button to re-fetch purchases from the relay.

Same payload and sync logic as in [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) § 2.1 and [DATA_MODEL.md](DATA_MODEL.md) (Purchases). Android must use the same d-tag and `PurchaseListPayload` shape so both platforms see the same data.

### 1.4 BTC price

- **Display**: Current BTC price in USD in the top-right of the Main screen (e.g. “BTC $97,123.45”). Shows “BTC —” until a price is available.
- **Source**: Fetched from external APIs (e.g. CoinGecko, Binance fallback). Not stored on the relay; local display only.
- **Update**: Initial fetch before window opens; then refresh every 30 seconds in the background.
- **Android**: Can implement the same or a similar price API for consistency; not required for sync (purchases data is what syncs).

### 1.5 Local storage (Linux)

- **Credentials**: File `~/.config/nomoxcel-utxo/credentials`. Format: line 1 = nsec, line 2 = primary relay URL. Permissions 0600 on Unix. Logout removes this file.
- **Relays list**: File `~/.config/nomoxcel-utxo/relays`. One `wss://` URL per line. If missing, the app derives the list from the primary URL in credentials. Logout removes this file. Only lines starting with `wss://` are read or written.

Android should store nsec and relay URL(s) securely (e.g. Keystore / EncryptedSharedPreferences). The **format** of data on the relay (events, d-tags, payloads) must match; local file format can differ.

---

## 2. Android parity checklist for cross-platform sync

To test sync between Linux and Android:

1. **Login and relay**
   - [ ] Login screen: nsec input; store securely; no public relays suggested.
   - [ ] Relay setup when no relay saved: URL input, connect test, store. **Accept only wss://** (reject ws://).
   - [ ] Optional: Settings → Relay settings with list of relays, status indicators, add relay (wss:// only). Can start with a single relay.

2. **Purchases**
   - [ ] **List**: Fetch kind 30078, author = user pubkey; find event with d-tag `io.nomoxcel.utxo.purchases`; decrypt NIP-44; parse as `PurchaseListPayload`; display rows.
   - [ ] **Columns** (or equivalent): Exchange, Date, Sats, Price (USD), ≈USD, Reference. Include `reference_number` (show “—” or empty when null). Same order as Linux for clarity.
   - [ ] **Add purchase**: Fields: exchange, purchase_date, btc_amount_sats, btc_price_usd, reference_number (optional). Logic: fetch current event (or none) → decrypt → append new purchase with new UUID → set `updated_at` → encrypt → publish **replaceable** event (kind 30078, d-tag `io.nomoxcel.utxo.purchases`). Do not create a new event per purchase.
   - [ ] **Auto-load**: When opening the purchases screen with relay already set, fetch purchases once automatically.
   - [ ] **Refresh**: Manual refresh to re-fetch from relay.

3. **Sync logic (must match Linux)**
   - [ ] Use **long-lived subscription** or equivalent so that after NIP-42 AUTH, the relay can deliver events (same as Linux `fetch_app_data_events` pattern).
   - [ ] **Replaceable event**: One event per (pubkey, kind 30078, d-tag). Publish overwrites; never create a second event with the same d-tag for purchases.
   - [ ] Payload: `PurchaseListPayload` with `v`, `updated_at`, `purchases[]`; each purchase has `id`, `exchange`, `purchase_date`, `btc_amount_sats`, `btc_price_usd`, optional `reference_number`, optional `group_id`. See [DATA_MODEL.md](DATA_MODEL.md).

4. **Testing sync**
   - Use the **same nsec** on Linux and Android and the **same relay** (wss://).
   - Add a purchase on Linux → open Android → refresh or auto-load → the purchase should appear with same exchange, date, sats, price, reference.
   - Add a purchase on Android → open Linux → refresh or reload → the purchase should appear on Linux.
   - Edit/delete (when implemented) on one device should appear on the other after refresh.

---

## 3. References

| Doc | Content |
|-----|--------|
| [DATA_MODEL.md](DATA_MODEL.md) | d-tags, kind 30078, NIP-44, JSON payloads for purchases, UTXOs, spends, etc. |
| [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) | Login/relay rules, core flows (list/add purchases), sync logic table, spends and UTXO spent state (§ 2.5). |
| [PLATFORM_SPLIT.md](PLATFORM_SPLIT.md) | Compatibility rules; single source of truth. |

Linux GUI code: `apps/linux/src/bin/nomoxcel-utxo-gui.rs` (and lib in `apps/linux/src/` for credentials, relay, crypto, types).

---

## 4. Android features for Linux to implement

The Android app has added the following. The Linux package should implement equivalent behavior and the same d-tags/payloads so data stays in sync.

### 4.1 Spends (sales / disposals)

- **d-tag**: `io.nomoxcel.utxo.spends`
- **Payload**: Replaceable event, kind 30078, NIP-44 encrypted. See [DATA_MODEL.md](DATA_MODEL.md) § Payload: Spends.
- **Fields per spend**: `id`, `utxo_ids` (list of UTXO ids), `total_sats`, `sell_price_usd`, `exchange_vendor`, optional `reference_number`, optional `spend_date`, **optional `sale_fees_usd`** (fees paid at time of sale, e.g. exchange fee; reduces net proceeds for tax).
- **Sync**: Fetch by d-tag → decrypt → read/update `spends` array → encrypt → publish replaceable. Same pattern as purchases.
- **UI (Android)**: Buy/Spend tab with sub-view “Spends”; list of spends; add-spend form: select UTXOs (total sats auto-calculated), sell price (USD per BTC), **selling fees (USD, optional)**, vendor/exchange, reference number, spend date. Linux should support the same data and ideally equivalent add/list flows.

### 4.2 Funds

- **d-tag**: `io.nomoxcel.utxo.funds`
- **Payload**: Replaceable event with `funds` array (id, name, created_at). See [DATA_MODEL.md](DATA_MODEL.md).
- **UTXO**: Optional `fund_id` on each UTXO. Summary can filter by fund.
- **Android**: Settings → Funds (add fund); Summary → filter by All / fund; UTXO tab → assign fund to UTXO. Linux: same payload; implement fund list and assign fund to UTXO for parity.

### 4.3 Buy/Spend tab and filters

- **Android**: Bottom tab “Buy/Spend” with sub-tabs “Purchases” and “Spends”. Purchases and Spends lists can be filtered by Vendor/Exchange and by Year (FilterChips). Linux: equivalent filters for purchase list and spend list so users can narrow by exchange and year.

### 4.4 UTXO spent state and partial spends (planned)

- **Design**: [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) § 2.5. Each UTXO has a spent state (NotSpent, FullySpent, PartiallySpent). When logging a spend, user indicates per UTXO whether entirely or partially spent; if partial, amount spent. App edits UTXO amount for partial; creates separate partial-spend record. **Selling fees** are stored on the spend (`sale_fees_usd`). When the remainder of a partially spent UTXO is later fully spent, that is a **new spend** (do not update the original partial spend; different price/tax).
- **Data**: UTXO model will gain spent-state fields; Spend may gain per-UTXO amount for partials. When implemented on Android, Linux should mirror the same payload and behavior.

---

## 5. Login: Amber excluded from Linux

**Amber sign-in** (NIP-55 external signer) is available on **Android only**. The Linux app does not need to implement it; Linux login is **nsec only**.

**Note for the future:** Amber is native to Android (mobile signer). Cross-platform parity for login means: same relay, same data, same nsec flow; Amber remains an optional Android-only convenience.

---

## 6. Other Android features (design/parity notes)

### 6.1 Android-only: theme and app lock (not for Linux)

**Theme** and **App lock (PIN)** are **Android-only**. The Linux package should **not** implement them.

- **Theme**: Settings → Appearance: Light / Dark / System. Stored in local prefs; applies app-wide. Not in APPLICATION_DESIGN; Linux uses system/default appearance only.
- **App lock (PIN)**: Settings → App lock: “Require PIN when app opens”; Set PIN / Change PIN. App-local PIN (not device PIN). If enabled, user must enter PIN after cold start before main app. Not in APPLICATION_DESIGN; Linux does not add app lock.

### 6.2 Local merge (funds & spends) — Linux may add for parity

When user **adds a fund** or **adds a spend**, Android both publishes to the relay and stores a **local copy**. On load, lists are **relay data + local items not yet seen from relay** (by id), so new items appear immediately. This optimistic UI is not in APPLICATION_DESIGN § 5 sync logic. Linux could implement the same for pending writes until confirmed from relay.
