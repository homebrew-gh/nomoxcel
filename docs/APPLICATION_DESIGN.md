# Application design: data, flows, and UI

This doc describes how the app should look and behave: what data the user enters, how it’s stored, and how screens/flows support purchases, UTXOs, wallets, groups, and summaries.

**Both the Linux and Android apps must implement the same logic** for login, relay setup, and every data feature (purchases, UTXOs, groups, wallets, summary). The Linux app is the reference implementation; Android must mirror its behavior and use the same d-tags, payload shapes, and sync patterns so the two apps stay compatible and data stays in sync across devices.

---

## 0. Login and relay onboarding (initial experience)

The **first screen** is a **login page**. No main app content is shown until the user has logged in and (if needed) set a relay.

### 0.1 Login page

- **Single field**: User enters their **nsec** (secret key in bech32 form, e.g. `nsec1...`). This is the Nostr key the client will use to sign events and decrypt data.
- **Android only — Amber sign-in**: The Android app may offer an optional **Amber** (NIP-55) sign-in so the key stays in an external signer. **Amber is native to Android**; the Linux app does not need to implement Amber sign-in. Linux login is nsec only.
- **No public relays**: The app must **not** automatically add or suggest public relays. The UI should **emphasize** that the user must **not use public relays** to store sensitive financial information; only a relay they control or trust (e.g. self-hosted) should be used.
- **Persistence**: The nsec is stored **securely** on device (e.g. Android Keystore / EncryptedSharedPreferences) so the user is “logged in” until they log out. It is never sent to any server except as needed to authenticate to the user’s chosen relay (NIP-42).

### 0.2 After login: relay setup

- If no relay has been **saved** yet, the user is **prompted to enter a relay address** (e.g. `wss://relay.example.com`).
- **Only wss:// URLs are allowed.** The app must **reject ws://**. Using ws:// would send data (including NIP-44 ciphertext) unencrypted in transit between relay and client; private data could be viewed on the network. Both Linux and Android must enforce wss:// only (e.g. `is_safe_relay_url` / `RelayUrlValidator`).
- The app attempts to **connect** to that relay (e.g. WebSocket open). There must be **clear visual feedback**:
  - Connecting: e.g. “Connecting…” or spinner.
  - Success: e.g. “Connected” or “Relay is reachable. Saving.”
  - Failure: e.g. “Could not connect. Check URL and network.”
- The relay URL is **stored** (e.g. in secure or standard preferences) and **reused on every future login**. No need to re-enter unless the user changes relay.
- **No public relays in the list**: The app must not pre-populate the relay list with public relays. The only relay in the list should be the one the user explicitly entered and that connected successfully (or the last one they saved).

### 0.3 Encryption and relay auth

- **All data is NIP-44 encrypted.** Every payload (purchases, UTXOs, wallets, groups, settings) is encrypted to the user’s own pubkey (encrypt-to-self) before being sent to the relay. The relay never sees plaintext. Both Linux and Android must use NIP-44 for all kind-30078 event content.
- **NIP-42 AUTH is optional.** If the user’s relay implements NIP-42, the client should support it: when the relay requests AUTH, the client authenticates so the relay can allow access. If the relay does not implement NIP-42, the client proceeds without auth. The app must not require NIP-42 to be supported by the relay.

### 0.4 Summary of rules

| Rule | Purpose |
|------|--------|
| First screen = login (nsec) | So the client can sign/decrypt; no access without key. |
| After login, prompt for relay if none saved | Ensures user sets a relay before syncing data. |
| Relay URL: wss:// only (reject ws://) | Avoid sending private data unencrypted in transit. |
| Visual feedback on relay connect | User knows the relay is reachable before relying on it. |
| Store relay URL for next launch | Avoid re-entering every time. |
| No public relays auto-inserted; warn against public relays | Protect sensitive financial data; encourage self-hosted or private relay. |

---

## 1. Data entry and storage (overview)

| Data | Where entered | Stored as (replaceable event) |
|------|----------------|--------------------------------|
| Exchange purchase | Exchange, date, amount BTC, price at purchase, reference # | `io.nomoxcel.utxo.purchases` |
| Purchase groups | User groups N purchases (e.g. "Jan 2026 cold storage") | `io.nomoxcel.utxo.purchase_groups` |
| Wallets | User creates wallets (e.g. "Cold storage", "Hot") | `io.nomoxcel.utxo.wallets` |
| UTXO | txid, vout, amount, label, address, fees; optional wallet, cost basis, group | `io.nomoxcel.utxo.utxos` |

All events are **kind 30078**, NIP-44 encrypted to self, synced to the user’s relay.

---

## 2. Core flows

### 2.1 Purchases

**Same logic on Linux and Android.**

- **List purchases**: Fetch kind 30078 events for the user’s pubkey; find the event whose `d` tag is `io.nomoxcel.utxo.purchases`; decrypt content with NIP-44 (decrypt-from-self); parse JSON as `PurchaseListPayload` (see DATA_MODEL.md); display `purchases` array (exchange, purchase_date, btc_amount_sats, btc_price_usd, reference_number, optional group_id). If no event exists, show empty list.
- **Add purchase**: Fetch the same replaceable event (if any); decrypt to get current `purchases` list (or start with empty list); append one new item with a new UUID for `id`, and required fields `exchange`, `purchase_date`, `btc_amount_sats`, `btc_price_usd`, optional `reference_number`, optional `group_id`; set `updated_at` to current ISO 8601 UTC; encrypt the full payload (NIP-44 to self); publish a **replaceable** event with kind 30078 and `d` tag `io.nomoxcel.utxo.purchases`. Do not create a new event per purchase—always one replaceable event containing the full array.
- **Edit / delete purchase**: Fetch → decrypt → modify or remove item in `purchases` array → encrypt → publish same replaceable event.
- **Group purchases**: User selects one or more purchases and creates a group (e.g. "Batch for cold storage"); optionally add/remove purchases from existing groups. Stored in `io.nomoxcel.utxo.purchase_groups` (separate replaceable event; see DATA_MODEL). When a purchase is added to a group, set its `group_id` and republish the **purchases** event.

### 2.2 Moving to cold storage (assign group → UTXO)

- User has a group of purchases and receives a UTXO (they know txid, vout, amount, address, fees).
- User **adds the UTXO** (txid, vout, amount_sats, optional address, fees_sats, label).
- User **assigns a purchase group** to this UTXO → app sets UTXO’s `group_id` and computes `cost_basis_usd` from the group’s purchases (sum of `btc_amount_sats * (btc_price_usd / 1e8)` or equivalent USD at purchase). Optionally set `received_at` for “by year” summaries.
- Publish updated UTXO list.

### 2.3 Wallets and UTXO assignment

- User creates **wallets** (name only). Stored in `wallets`.
- On each **UTXO**, user can assign a **wallet** (`wallet_id`). UTXOs can be filtered and summarized by wallet.

### 2.4 UTXO list view

- List UTXOs with: address, amount (sats), wallet, transaction label, cost basis (USD), fees (sats), current value (computed from current BTC price).
- Allow edit/delete; assign wallet; assign/change group; set received_at.

### 2.5 Spends, partial spends, and UTXO spent state

- Each UTXO has a **spent state**: **NotSpent** (default when created), **FullySpent**, or **PartiallySpent**.
- When the user logs a **spend** (Spend tab), they select one or more UTXOs and enter: sell price (USD per BTC), vendor/exchange, optional reference number, optional spend date, and **optional selling fees (USD)**. Selling fees (e.g. exchange fee at sale) reduce net proceeds for tax reporting. For each UTXO in the spend they indicate whether it is **entirely spent** or **partially spent**; if partial, they enter the **amount (sats) spent**.
  - **Entirely spent**: The UTXO is marked FullySpent and appears only in the “Spent” section of the UTXO tab.
  - **Partially spent**: The app **edits** that UTXO (reduces `amount_sats` by the amount spent), keeps the remainder in the main (unspent) list, and creates a **separate** partial-spend record shown in the Spent section.
- **Summary page** uses only unspent data (NotSpent UTXOs and their current amounts); it does **not** incorporate spent amounts so totals reflect current holdings.

**Caveat — remainder later fully spent:**

- If the **remainder** of a partially spent UTXO is **later fully spent**, that second spend is recorded as a **new, separate spend**. The app must **not** update or merge the original partial spend.
- Reason: the second spend occurs at a **different time**, typically at a **different price**, and has **different tax ramifications**. Each spend (partial or full) is a distinct taxable event; the original partial spend remains as-is for accuracy and compliance.

---

## 3. Summary page (metrics)

All of these are **derived** from purchases + UTXOs + current BTC price (user-entered or API).

| Metric | Definition |
|--------|------------|
| **Cost basis** | Sum of USD spent (from purchases, or from UTXO cost_basis where set). |
| **Total BTC (sats)** | Sum of `amount_sats` over all UTXOs. |
| **Total BTC fees (network)** | Sum of `fees_sats` over all UTXOs. |
| **Total BTC minus fees** | Total sats − total fees (or “net BTC received”). |
| **Invested USD** | Same as cost basis (total USD spent on purchases that are either unassigned or assigned to UTXOs). |
| **Current value (USD)** | (Total sats) × (current BTC price per sat) in USD. |
| **Profit/loss (USD)** | Current value − Invested USD. |
| **Return %** | (Profit/loss / Invested USD) × 100. |

**Current BTC price**: Either user enters it on the summary screen (or in settings), or app fetches from a configurable API (e.g. spot price). If no price, show “—” for current value and P/L.

### 3.0 Summary scope: Current vs All Time (default: Current)

The summary page has two **scope** options; the default is **Current**.

- **Current**: Reflects **unspent holdings only**. UTXOs that appear in any spend (sale/disposal) are excluded.
  - **Combined cost basis (USD)** and **Invested USD**: Sum of cost basis of **unspent** UTXOs only (from UTXO `cost_basis_usd` or from the UTXO’s group’s purchases). So when you record a spend, the cost basis of those UTXOs is subtracted from Invested USD.
  - **Total BTC (sats)** and **Network fees (sats)**: Sum over **unspent** UTXOs only.
  - **Net BTC (sats)**: Total sats − Network fees (shown for Current).
  - Current value, P/L, and Return % are derived from the above.

- **All Time**: Reflects **all purchases** ever (and all UTXOs for fees).
  - **Combined cost basis (USD)** and **Invested USD**: Sum of USD spent on **all** purchases (in scope for any fund/year/wallet filter).
  - **Total BTC (sats)**: Sum of all purchases’ `btc_amount_sats` (in scope).
  - **Sats spent**: Sum of `total_sats` over all spend records (new metric on All Time).
  - **Network fees (sats)**: Sum of `fees_sats` over **all** UTXOs (in scope), including those that have been spent.
  - **Net BTC** is not shown on All Time.
  - **Current value (USD)**: (Total BTC from purchases) × current price — i.e. USD value of all purchase sats at current price.

Fund/year/wallet filters (where supported) further restrict the set of UTXOs and purchases used for both scopes.

### 3.1 By year

- **Filter** purchases and/or UTXOs by year (purchase_date year, or received_at year for UTXOs).
- **Same metrics** computed for that year only: cost basis (purchases in year), total sats (UTXOs received in year), fees, invested USD, current value of that subset, P/L, return %.

### 3.2 By wallet

- **Filter** UTXOs by `wallet_id`.
- **Same metrics** for that wallet: cost basis (sum of those UTXOs’ cost_basis_usd), total sats, fees, invested USD, current value, P/L, return %.

### 3.3 By fund

- **Filter** by `fund_id`: show only UTXOs assigned to that fund (and purchases in their groups) for the same metrics (cost basis, total sats, fees, invested USD, current value, P/L, return %). Option “All” shows unfiltered totals.

---

## 4. Screen / interface outline

### 4.1 Linux app

**CLI** (`nomoxcel-utxo`):

- **Purchases**: `purchase add`, `purchase list`, `purchase edit`, `purchase delete`, `purchase group create`, `purchase group add/remove`.
- **Groups**: `group list`, `group assign-to-utxo <group_id> <utxo_id>`.
- **Wallets**: `wallet add`, `wallet list`, `wallet assign <utxo_id> <wallet_id>`.
- **UTXOs**: Extend existing `list` / `add`; add optional `--wallet`, `--address`, `--fees-sats`, `--cost-basis`, `--group`, `--received-at`.
- **Summary**: `summary` (overall); `summary --year 2026`; `summary --wallet <id>`; optional `--btc-price-usd` or from env/config.

**GUI** (`nomoxcel-utxo-gui`):

- **Screens**: Login (nsec) → Relay setup (wss:// only) → Main (purchases list + add purchase).
- **Main**: Add purchase form at top; purchase list below with columns: Exchange, Date, Sats, Price (USD), ≈USD, Reference. Refresh and Log out; Settings menu with Relay settings (list relays, connection status, add relay, wss:// only).
- **Data**: Auto-loads purchases when Main opens if relay is set; same d-tag and payload as CLI (`io.nomoxcel.utxo.purchases`, `PurchaseListPayload`). BTC price in top-right (external API, local display only).
- **Local storage**: Credentials file (nsec + primary relay); relays file (one wss:// URL per line). See [PLATFORM_PARITY.md](PLATFORM_PARITY.md) for details so Android can implement equivalent behavior for cross-platform sync.

### 4.2 Android app

**Must follow the same logic as the Linux app** for all data: same d-tags, same payloads (DATA_MODEL.md), same sync pattern (fetch replaceable event by d-tag → decrypt → read/update array → encrypt → publish replaceable).

- **Bottom nav**: Summary | Buy/Spend | UTXO. **Buy/Spend** has sub-tabs Purchases and Spends. **Wallets** and **Funds** are in Settings (add wallet, add fund); assign wallet/fund from UTXO tab.
- **Purchases**: List (same as Linux `purchase list`: fetch `io.nomoxcel.utxo.purchases`, decrypt, show list). Tap add → form: exchange, purchase_date, btc_amount_sats, btc_price_usd, optional reference_number → same add logic as Linux (fetch, append with new UUID, encrypt, publish replaceable). Long-press to edit, delete, or add to group (edit/delete: fetch, modify array, republish).
- **Groups**: List groups (`io.nomoxcel.utxo.purchase_groups`); tap to see purchases; “Assign to UTXO” → pick or create UTXO, set cost basis from group.
- **Wallets**: List (`io.nomoxcel.utxo.wallets`); add wallet (name); assign UTXO to wallet from UTXO detail.
- **UTXOs**: List (`io.nomoxcel.utxo.utxos`); same fetch/decrypt/display as Linux. Tap to edit, set wallet, set group, set received_at; republish replaceable event.
- **Summary**: Single screen with all metrics; filter “All” / “By year” / “By wallet” / “By fund”; optional field for current BTC price or “Fetch price”.

**Relay and auth**: Use the same login and relay-onboarding flow as in § 0 (nsec, then relay URL with connect check, store both). **Accept only wss://** for relay URLs (reject ws://). On relay, use NIP-42 auth before subscribing or publishing; if the relay requires auth, use a **long-lived subscription** (do not rely on a single short-lived fetch) so that after the relay sends AUTH and resubscribes, the app still receives events—same approach as the Linux app for `list` / `purchase list`.

**Cross-platform sync testing**: For purchases (and later UTXOs, groups, wallets) to stay in sync between Linux and Android, both apps must use the same d-tags, payload shapes, and replaceable-event read/write pattern. See [PLATFORM_PARITY.md](PLATFORM_PARITY.md) for a Linux GUI reference and an Android parity checklist so you can implement equivalent functionality and test sync.

---

## 5. Sync logic (both platforms)

So that Linux and Android stay compatible, both must use the same **read/write pattern** for each replaceable resource:

| Resource | d-tag | List/read | Add/update |
|----------|--------|-----------|------------|
| Purchases | `io.nomoxcel.utxo.purchases` | Subscribe/fetch kind 30078 for author; find event with this d-tag; decrypt NIP-44; parse as `PurchaseListPayload`; show `purchases[]`. | Fetch current event (or none); decrypt → list; append/new item; set `updated_at`; encrypt; publish replaceable event (same kind, same d-tag). |
| UTXOs | `io.nomoxcel.utxo.utxos` | Same: fetch by d-tag, decrypt, show `utxos[]`. | Same: fetch, update array, encrypt, publish replaceable. |
| Wallets | `io.nomoxcel.utxo.wallets` | Fetch by d-tag, decrypt, show `wallets[]`. | Fetch, update array, encrypt, publish replaceable. |
| Purchase groups | `io.nomoxcel.utxo.purchase_groups` | Fetch by d-tag, decrypt, show `groups[]`. | Fetch, update array, encrypt, publish replaceable. |

- **Replaceable**: There is exactly one event per (pubkey, kind 30078, d-tag). Publishing again overwrites; never create a second event with the same d-tag.
- **NIP-42 relays**: If the relay requires auth, subscribe first and wait for events after auth (e.g. long-lived subscription so resubscribe-after-auth delivers events). Linux uses this for `list` and `purchase list`; Android must do the same.

---

## 6. Implementation order (suggested)

1. **Spec and data model** (done): DATA_MODEL.md, d-tags, JSON schemas.
2. **Purchases**: Types, encrypt/sync for `io.nomoxcel.utxo.purchases`; CLI add/list (Linux). **Android**: same payload and sync logic; list screen + add form.
3. **Wallets**: Types, encrypt/sync for `io.nomoxcel.utxo.wallets`; CLI add/list; extend UTXO with `wallet_id`. **Android**: same.
4. **Purchase groups**: Types, encrypt/sync for `io.nomoxcel.utxo.purchase_groups`; CLI create/list, assign purchases to group. **Android**: same.
5. **UTXO extensions**: Add wallet_id, address, cost_basis_usd, fees_sats, group_id, received_at to UTXO type and CLI. **Android**: same.
6. **Assign group to UTXO**: Flow that sets UTXO’s group_id and cost_basis from group’s purchases. **Android**: same.
7. **Summary**: Compute and display all metrics; by-year, by-wallet filters; current price (manual or API). **Android**: same.

Current price can be a simple config key (e.g. in settings or env) or a small integration to one price API (e.g. CoinGecko, with clear attribution and rate limits).
