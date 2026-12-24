# NoMoXcel server: specification and schema

Status: built in `server/`. The rules that must stay true are in [`INVARIANTS.md`](INVARIANTS.md).
Labels such as M9, N4 and Q5 come from the project's own plan and list of decisions, which aren't in this
repository. They mark when a part was built or which decision it follows.

**What this file is.** NoMoXcel's own part of the backend. Everything every app's server has (data
folder, accounts, households, sign-in, tokens, the change feed, drafts, secrets, jobs, outbound
requests, notifications, backups, migrations, MCP plumbing) is specified in
the suite's `BACKEND.md` and built once in the shared crate
([homebrew-server](https://github.com/homebrew-gh/homebrew-server), its `SPEC.md`). This file adds what BACKEND §18 says each app adds: its tables, routes and MCP
tools, cards, jobs, its import mapping, and anything it does differently, with the reason. It
follows FiatLife's `SCHEMA.md`.

"Must" and "should" mean what they mean in BACKEND.md. "B §" points at BACKEND.md, "HS §" at
homebrew-server's `SPEC.md`, "FL §" at FiatLife's `SCHEMA.md`, "EF" at
[`docs/EXPORT_FORMAT.md`](docs/EXPORT_FORMAT.md). "Coin" is short for a UTXO, and "lot" for the part
of one purchase that sits in one coin.

---

**What the software is for:** to keep track of all the data that goes with your bitcoin, to prove where
each coin came from, to produce a tax document if you ever sell, and to watch the wallets so you know the
coins are safe. It never spends or receives.

## 0. Ground rules

1. **The database is the record** (B §2, first column). `nomoxcel.db` is the true copy. The nightly
   copy, the off-box copy and the restore drill are part of the app.
2. **One home per fact** (PLAN). NoMoXcel owns Bitcoin buys, coins, cost basis, sales and moves
   between wallets. FiatLife reads the totals (§3.5) and
   never changes them; it keeps only the last one, with its time.
3. **No Bitcoin keys, and no `nsec`.** The server holds metadata only: no seed or private
   key has a field here, and one is refused if pasted. The one kind of key material it may hold is a
   wallet's public configuration, encrypted, for a wallet a person chooses to watch (§6.3). It never signs or broadcasts a Bitcoin transaction. It holds
   no Nostr key for a person, and never reads, publishes or deletes a relay event for its data. Its
   only Nostr traffic is NIP-17 notifications from its own key (B §10).
4. **Moving off relays is a one-time import of an export zip** ([§8](#8-the-importer)), made by the
   relay app's **Export everything** (EF, format 1), in version 0.2.4. The Linux app, the old web
   server and the relay code were then removed. Nothing is deleted from a relay.
5. **Sats are whole numbers and dollars are exact decimals.** Neither is ever stored or summed as
   floating point. A number that arrives from the export keeps every digit it was written with (§1.2).
6. **Each operation is one transaction.** Assigning purchases, recording a sale, moving coins and
   undoing either change several records. Today the app publishes them as separate events, with
   `intent`, `committed` and `reversing` states to survive stopping halfway. The server writes all of
   an operation or none of it, so those states are gone.
7. **The server owns the lot arithmetic; insights stay in the app.** The server must do the maths that
   decides what is stored or shown outside the web app: splitting fees and lots, what is left of a
   purchase, basis per coin, and the Summary totals. Tax estimates, loan and wealth projections,
   goals progress and charts stay in `apps/web/web/src/lib`. Where the web app computes the same thing
   as the server, both are held to the same test vectors (N8).

## 1. Records: what NoMoXcel adds to every row

### 1.1 The common columns

Every table in §2 starts with B §4's columns plus the crate's `creator_user_id`, exactly as FL §1.1,
written below as `-- RECORD COLUMNS`:

```sql
  id               TEXT PRIMARY KEY,   -- UUIDv7, assigned by the server
  household_id     TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  owner_user_id    TEXT NOT NULL REFERENCES users(id),
  visibility       TEXT NOT NULL CHECK (visibility IN ('private', 'household')),
  version          INTEGER NOT NULL DEFAULT 1,
  change_seq       INTEGER NOT NULL,
  created_utc      TEXT NOT NULL,
  updated_utc      TEXT NOT NULL,
  deleted_utc      TEXT,
  created_by       TEXT NOT NULL,      -- 'user:<id>', 'agent:<token id>', 'importer:nostr', 'job:<kind>'
  updated_by       TEXT NOT NULL,
  external_id      TEXT,               -- 'nostr:<type>:<old id>' (§8.4), 'client:<uuid>'
  extensions_json  TEXT NOT NULL DEFAULT '{}',
  creator_user_id  TEXT NOT NULL REFERENCES users(id)
```

Each table has the crate's three indexes (external id per household and creator, change number,
list order).

### 1.2 Value formats

| Kind of value | Stored as | Notes |
|---|---|---|
| Bitcoin | `INTEGER` sats, 0 to 2,100,000,000,000,000 | Never BTC, never floating point |
| Dollars | `TEXT` decimal | Up to 15 digits before the point and **up to 30 after it**. The crate's `Kind::Money` stops at 8, which would round imported basis figures (N1). Sent over the API as a string |
| Price or basis per coin | `TEXT` decimal, same kind | Always USD **per BTC**. The column name says so |
| Rate or percentage | `REAL` | Tax rates only; never summed |
| Calendar date | `TEXT` `YYYY-MM-DD` | Purchase, received, sale and transfer dates. Today these are ISO strings at midnight UTC (§8.5 T3) |
| Instant | `TEXT` ISO 8601 UTC with `Z` | Archived time, price time |
| Enum | `TEXT` with a `CHECK` | |
| Yes/no | `INTEGER NOT NULL DEFAULT 0 CHECK (x IN (0, 1))` | |
| Short text | `TEXT`, at most 200 characters | Names, labels, references |
| Long text | `TEXT`, at most 20,000 characters | Memos, rate notes |

### 1.3 References and parents

Old ids point at each other today by client-made strings. On the server they become reference
columns holding the target's server `id`, with the crate's one audience rule: a `household` record
may name only `household` records, and a `private` record may name its owner's own and any
`household` record. Anything else answers as a missing record.

Child types take their parent's owner and visibility, always, and follow it through narrowing,
deletes and restores (the crate's `child_of`):

| Child | Parent |
|---|---|
| `allocations` | `purchase_groups` |
| `spend_inputs`, `spend_lots` | `spends` |
| `transfer_inputs`, `transfer_outputs` | `transfers` |

One operation works on coins with one owner and one visibility. Its results (the group, the new
coins, the sale or transfer) take both from the coins, or for an assignment from the purchases. A
mixed selection is `400 validation error: utxo_ids`. This keeps a private purchase from being named
by a shared lot.

### 1.4 Who may change what

As FL §1.4: household records can be edited by members with role `owner` or `contributor`, soft
deletes and undoing an operation need the record's owner or a household `owner`, and changing
visibility or a hard delete needs the record's owner. A `reader` never writes, a token never does
more than its maker, and agents only draft.

### 1.5 Which fields a person can change

Many fields follow from an operation, and changing one alone would break the sums. They can't be
sent to the ordinary create and edit routes.

| Type | Ordinary create | Ordinary edit | Only through an operation (§3.2) |
|---|---|---|---|
| wallet, fund, savings_goal, tax_profile, purchase | yes | yes | A purchase's `amount_sats` can't go below what is already assigned |
| utxo | no | label, address, wallet, fund, received date, derivation hint, block height | everything else, and the outpoint (`/link`) |
| spend | no | price, vendor, reference, date, sale fees, memo | which coins, sats and lots |
| transfer | no | label, date | coins, sats, lots, network fee |
| purchase_group, allocation, spend_input, spend_lot, transfer_input, transfer_output | no | no | all |

The crate's types say which writes they leave to operations (N2). A field in
the last column answers `400` when an ordinary edit changes it; sending it back unchanged is fine, so a
client can return a whole record.

**A purchase, its lots and the coin that holds them always share one owner and one visibility.**
Otherwise a person would see a purchase with sats missing and could tell a hidden coin exists. So
changing the visibility of one such coin, sale or purchase alone is `409`, and `/share` changes them
together or not at all.

### 1.6 Two-person households

As FL §1.6: every list and total takes `owner=me|<user id>|all`, and totals can be broken down
`by_person`. If a household has one member, none of this shows.

## 2. Tables

Fourteen record types. "Today" names the field in the relay payload (`docs/KIND_EVENTS.md`,
`apps/web/web/src/lib/appData.ts`).

### 2.1 Wallets — `nomoxcel:wallet:<id>`, `/wallets`

```sql
CREATE TABLE wallets (
  -- RECORD COLUMNS
  name          TEXT NOT NULL,
  is_archived   INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  archived_utc  TEXT                      -- today: archived_at; NULL when not archived
);
```

Hard or soft delete is refused (`409`) while a coin, sale or transfer names the wallet. Archive it
instead, as today.

### 2.2 Funds — `nomoxcel:fund:<id>`, `/funds`

```sql
CREATE TABLE funds (
  -- RECORD COLUMNS
  name  TEXT NOT NULL
);
```

Delete is refused while a coin or a savings goal names it, as today.

### 2.3 Purchases — `nomoxcel:purchase:<id>`, `/purchases`

```sql
CREATE TABLE purchases (
  -- RECORD COLUMNS
  exchange             TEXT NOT NULL,
  purchase_date        TEXT NOT NULL,
  amount_sats          INTEGER NOT NULL CHECK (amount_sats >= 0),   -- today: btc_amount_sats
  price_usd_per_btc    TEXT NOT NULL,                               -- today: btc_price_usd
  reference_number     TEXT,
  used_elsewhere_sats  INTEGER NOT NULL DEFAULT 0                   -- see below
);
```

- An answer also carries `assigned_sats` (the sum of `sats + fees_sats` over its live allocations)
  and `unassigned_sats` (`amount_sats − assigned_sats − used_elsewhere_sats`). Both are computed,
  never stored.
- Today's `group_id` on a purchase repeats what the groups already say, so it has no column. One old
  case needs care: a purchase that names a group while no lot uses it is treated today as fully used.
  The importer records that as `used_elsewhere_sats = amount_sats`, so it doesn't reappear as free to
  assign, and lists it in the report.
- `used_elsewhere_sats` also takes the sats of a purchase that went to fees no lot shows any more: when a
  coin is moved, the fee paid to make it, and any lot the network fee used up whole. Undoing the
  transfer takes them off again.
- Delete is refused while an allocation or a sale's lot names the purchase, or while
  `used_elsewhere_sats` is above 0.

### 2.4 Purchase groups — `nomoxcel:purchase_group:<id>`, `/purchase-groups`

The set of lots that make up one coin, or the lots a sale used up.

```sql
CREATE TABLE purchase_groups (
  -- RECORD COLUMNS
  name  TEXT NOT NULL,                    -- today: 'Assigned', 'Transferred', 'Disposed', …
  role  TEXT NOT NULL CHECK (role IN ('coin', 'disposed', 'unlinked'))
);
```

`coin`: a held coin uses it. `disposed`: the lots of a sale, kept so sold sats stay used.
`unlinked`: imported, and no coin or sale names it; its lots still count as used, as today.

A group never changes once made. A sale or transfer retires the coin's group (a soft delete, with its
allocations) and makes new ones, and an undo brings the old one back, so it is exactly as it was.

### 2.5 Allocations — `nomoxcel:allocation:<id>`, `/allocations` (child of a purchase group)

```sql
CREATE TABLE allocations (
  -- RECORD COLUMNS
  purchase_group_id  TEXT NOT NULL REFERENCES purchase_groups(id) ON DELETE CASCADE,
  position           INTEGER NOT NULL,
  purchase_id        TEXT REFERENCES purchases(id),   -- NULL for a manual-basis lot
  sats               INTEGER NOT NULL CHECK (sats > 0),
  fees_sats          INTEGER NOT NULL DEFAULT 0 CHECK (fees_sats >= 0),
  acquired_date      TEXT,
  basis_usd_total    TEXT,                            -- manual-basis lots only
  is_fallback        INTEGER NOT NULL DEFAULT 0 CHECK (is_fallback IN (0, 1)),
  CHECK ((purchase_id IS NULL) = (is_fallback = 1))
);
```

- `sats` is what arrived in the coin and `fees_sats` this purchase's share of the network fee.
- The basis of an ordinary lot is `sats × the purchase's price`, read live, so correcting a
  purchase's price corrects every coin made from it, as today.

### 2.6 UTXOs — `nomoxcel:utxo:<id>`, `/utxos`

```sql
CREATE TABLE utxos (
  -- RECORD COLUMNS
  status                  TEXT NOT NULL CHECK (status IN ('held', 'spent', 'moved')),
  txid                    TEXT CHECK (txid IS NULL OR (length(txid) = 64 AND txid NOT GLOB '*[^0-9a-f]*')),
  vout                    INTEGER,
  amount_sats             INTEGER NOT NULL CHECK (amount_sats >= 0),
  fees_sats               INTEGER,               -- network fee paid to create it
  wallet_id               TEXT REFERENCES wallets(id),
  fund_id                 TEXT REFERENCES funds(id),
  purchase_group_id       TEXT REFERENCES purchase_groups(id),
  label                   TEXT,
  address                 TEXT,
  received_date           TEXT,
  block_height            INTEGER,
  derivation_hint         TEXT,
  cost_basis_usd_per_btc  TEXT,                  -- used only when the coin has no lots
  is_gone                 INTEGER GENERATED ALWAYS AS (status <> 'held') VIRTUAL,   -- for the list
  CHECK (txid IS NOT NULL OR vout IS NULL)
);
CREATE UNIQUE INDEX idx_utxos_group ON utxos (purchase_group_id)
  WHERE purchase_group_id IS NOT NULL AND status = 'held' AND deleted_utc IS NULL;
CREATE UNIQUE INDEX idx_utxos_outpoint ON utxos (household_id, owner_user_id, visibility, txid, vout)
  WHERE txid IS NOT NULL AND status = 'held' AND deleted_utc IS NULL;
```

- **The txid is the audit proof.** A coin's txid and output number, its lots, and each purchase's
  exchange and reference number are together what shows that these sats were bought there, on that
  date. Every coin should have one (Q5).
- **It can still be missing, and that is always visible.** Today every coin made by assigning purchases
  is stored with the txid `"pending"` and the id `pending#…`, and the app has no place to enter the real
  one. On the server such a coin has `txid` `NULL`, its identity is its own UUID, and the app marks it
  "Txid missing" with a field to fill it in (`/link`, §3.2). `/portfolio` and the import report count
  them. Adding a txid changes no reference, and is allowed after the coin was sold or moved.
- **`status`** replaces removing the coin from a list. A sold or moved coin stays as a row, out of the
  default list and every total, and an undo sets it back to `held` with every field it had. Today a
  reversed transfer comes back without its fee, block height and derivation hint.
- The outpoint index is per owner and visibility, so a duplicate error never tells one member about
  another's private coin. Whoever can see both coins still gets `409`.

### 2.7 Spends — `nomoxcel:spend:<id>`, `/spends`

```sql
CREATE TABLE spends (
  -- RECORD COLUMNS
  total_sats               INTEGER NOT NULL CHECK (total_sats >= 0),
  sell_price_usd_per_btc   TEXT NOT NULL,        -- today: sell_price_usd
  exchange_vendor          TEXT NOT NULL,
  reference_number         TEXT,
  spend_date               TEXT,
  sale_fees_usd            TEXT,
  memo                     TEXT
);

CREATE TABLE spend_inputs (                       -- nomoxcel:spend_input:<id>, /spend-inputs
  -- RECORD COLUMNS
  spend_id        TEXT NOT NULL REFERENCES spends(id) ON DELETE CASCADE,
  position        INTEGER NOT NULL,
  utxo_id         TEXT REFERENCES utxos(id),      -- NULL: an old sale names a coin the export lacks
  sats_disposed   INTEGER,                        -- NULL: an old sale that didn't record it
  basis_usd       TEXT,                           -- total USD, today: utxo_disposals[].cost_basis_usd
  disposed_group_id TEXT REFERENCES purchase_groups(id),
  snapshot_json   TEXT NOT NULL DEFAULT '{}'      -- the coin and its lots just before the sale
);

CREATE TABLE spend_lots (                         -- nomoxcel:spend_lot:<id>, /spend-lots
  -- RECORD COLUMNS
  spend_id       TEXT NOT NULL REFERENCES spends(id) ON DELETE CASCADE,
  spend_input_id TEXT NOT NULL REFERENCES spend_inputs(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  purchase_id    TEXT REFERENCES purchases(id),
  acquired_date  TEXT,
  sats           INTEGER NOT NULL,                -- today: sats_disposed
  basis_usd      TEXT NOT NULL,
  is_fallback    INTEGER NOT NULL DEFAULT 0 CHECK (is_fallback IN (0, 1))
);
```

A sale's inputs and lots are frozen the moment it is recorded. Later corrections to a purchase
don't change a past sale's basis, as today, because it may already be on a tax return.

### 2.8 Transfers — `nomoxcel:transfer:<id>`, `/transfers`

A move or consolidation between a person's own wallets. It is not a sale.

```sql
CREATE TABLE transfers (
  -- RECORD COLUMNS
  transfer_date      TEXT NOT NULL,
  label              TEXT,
  network_fees_sats  INTEGER NOT NULL CHECK (network_fees_sats >= 0)
);

CREATE TABLE transfer_inputs (                    -- nomoxcel:transfer_input:<id>, /transfer-inputs
  -- RECORD COLUMNS
  transfer_id    TEXT NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  utxo_id        TEXT NOT NULL REFERENCES utxos(id),
  amount_sats    INTEGER NOT NULL,
  wallet_name    TEXT,                            -- the wallet's name at the time
  snapshot_json  TEXT NOT NULL                    -- the coin, its allocations and its group
);

CREATE TABLE transfer_outputs (                   -- nomoxcel:transfer_output:<id>, /transfer-outputs
  -- RECORD COLUMNS
  transfer_id    TEXT NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  role           TEXT NOT NULL CHECK (role IN ('destination', 'change')),
  utxo_id        TEXT NOT NULL REFERENCES utxos(id),
  amount_sats    INTEGER NOT NULL,
  wallet_name    TEXT,
  snapshot_json  TEXT NOT NULL
);
```

Always: the inputs' sats equal the destination plus the change plus the network fee. Snapshots are
history for display and undo. The live coin and its lots are in `utxos` and `allocations`.

### 2.9 Savings goals — `nomoxcel:savings_goal:<id>`, `/savings-goals`

```sql
CREATE TABLE savings_goals (
  -- RECORD COLUMNS
  name          TEXT NOT NULL,
  scope         TEXT NOT NULL CHECK (scope IN ('overall', 'fund', 'wallet')),
  fund_id       TEXT REFERENCES funds(id),
  wallet_id     TEXT REFERENCES wallets(id),
  target_unit   TEXT NOT NULL CHECK (target_unit IN ('usd', 'btc')),
  target_value  TEXT NOT NULL,             -- a decimal in target_unit
  CHECK ((scope = 'fund') = (fund_id IS NOT NULL)),
  CHECK ((scope = 'wallet') = (wallet_id IS NOT NULL))
);
```

Not in the brief's list of types, but it is in the export and the app, so it gets a table. The same
goes for the tax profile.

### 2.10 Tax profile — `nomoxcel:tax_profile:<id>`, `/tax-profiles` (one per person)

```sql
CREATE TABLE tax_profiles (
  -- RECORD COLUMNS
  filing_status               TEXT NOT NULL CHECK (filing_status IN ('single', 'married_joint')),
  taxable_ordinary_income_usd TEXT NOT NULL,
  state                       TEXT NOT NULL,
  tax_rules_year              INTEGER NOT NULL,
  state_cap_gains_rate_pct    REAL,
  state_rate_label            TEXT,
  local_cap_gains_rate_pct    REAL,
  local_rate_label            TEXT,
  rate_notes                  TEXT,
  apply_md_cap_gains_surtax   INTEGER NOT NULL DEFAULT 0 CHECK (apply_md_cap_gains_surtax IN (0, 1))
);
CREATE UNIQUE INDEX idx_tax_profiles_one ON tax_profiles (household_id, owner_user_id)
  WHERE deleted_utc IS NULL;
```

Always `private`, also when the request doesn't say: it holds a person's income. `household` is refused.

### 2.11 Settings: no table

Today's `settings` record holds the relay address, which means nothing on the new server. It isn't
imported; the report lists it as dropped, without the address. Display choices (BTC or sats, theme)
live in the browser today, aren't in the export, and become the crate's per-person preferences.

### 2.12 Links and files

Links to other apps' records are the crate's `record_links`. No record has files: the export found
no file field, and none is added here. Receipts on purchases would be a later proposal.

### 2.13 Daily Bitcoin prices

```sql
CREATE TABLE btc_daily_prices (           -- not a record: no owner, no feed
  date    TEXT PRIMARY KEY,
  usd     TEXT NOT NULL,
  source  TEXT NOT NULL
);
```

## 3. Routes

Everything is under `/api/v1` and listed with its credential in `docs/openapi.json`, with the crate's
drift test (B §6). The routes every app has come from the crate unchanged.

### 3.1 Record routes

For each type, `/api/v1/households/{slug}/<plural>`, with `owner=` on every list:

| Type | Filters | Order |
|---|---|---|
| wallet | `include_archived` | name |
| fund, savings_goal | — | name |
| purchase | `exchange`, `year`, `unassigned` | `purchase_date` descending |
| purchase_group | `role` | created |
| allocation | `purchase_group_id`, `purchase_id` | `position` |
| utxo | `include_archived` (sold and moved coins too; without it only held ones), `status`, `wallet_id`, `fund_id`, `without_txid` | `received_date` descending |
| spend | `year` | `spend_date` descending |
| spend_input, spend_lot | `spend_id` (and `purchase_id` for lots) | `position` |
| transfer | `year` | `transfer_date` descending |
| transfer_input, transfer_output | `transfer_id` | `position`, `role` |
| tax_profile | — | at most one per person |

Which of create and edit each type answers is in §1.5; the rest answer `405`. A coin's answer also
carries its lots and its computed `basis_usd` and `basis_usd_per_btc`, so a client doesn't need three
requests to show one coin. They are `null` for a sold or moved coin: what it was is in the `snapshot` of
its sale's or transfer's row. In a shared row, a snapshot leaves out a wallet, fund or purchase that
isn't shared itself.

### 3.2 NoMoXcel's own routes

Every operation is one transaction, takes an optional `external_id` (`client:<uuid>`) so a retried
request is never applied twice, and takes `expected_version` for each existing coin it changes
(`409` on a clash).

| Route | Needs | Does |
|---|---|---|
| `POST …/utxos/assign` | `write` | `{purchases: [{purchase_id, gross_sats}], fees_sats, wallet_id, fund_id?, label?, address?, received_date?, txid?, vout?}`. Makes the coin, its group and its allocations. The coin's sats are the gross minus the fee. The fee is split over the purchases by largest remainder, exactly as `computeAssignPurchasesResult`. More than a purchase has left is `400`, and so is a fee that takes a purchase's whole share |
| `POST …/utxos/{id}/link` | `write` | `{txid, vout, expected_version}`: sets or corrects the real outpoint, or clears it with `null`. Works for assigned coins, transfer destinations and change, held or not |
| `GET …/utxos/{id}/txid-suggestions` | session, may edit the coin | Asks the household's own Mempool for payments to the coin's saved address: `{status, complete, matches: [{txid, vout, amount_sats, date, exact, in_use}]}`, the likeliest first. Saves nothing; the person confirms one through `/link`. §6.1 (M9) |
| `GET …/utxos/{id}/txid-check` | session, may edit the coin | The coin's stored txid and output on the household's own Mempool: `{status, confirmed, date, amount_sats, same_amount, same_address}`; `same_address` is null when no address is saved. §6.1 (M9) |
| `POST …/utxos/{id}/correct-amount` | `write` | `{amount_sats, expected_version}`: puts a slightly wrong amount right before the coin was in any sale or transfer (else `409`). Its purchases and what was taken of each stay; the network fee takes the difference and is split again. More than was taken is `400` |
| `POST …/utxos/{id}/split` | `write` | `{parts: [{amount_sats, address?, received_date?, label?}], expected_version}` → `{utxos}`: replaces a coin that is really several with those, 2 to 50. Each takes a proportional share of every purchase, and what the parts leave of the sats taken is network fee, spread by the parts' size. Wallet, fund, date and label are the first coin's unless a part says otherwise. `409` for a coin with a txid, in a sale or transfer, or with a lot that has no purchase. Deleting the parts lets the first coin be restored |
| `GET …/wallet-setups` | session | Which wallets the caller keeps a setup for: `{wallet_setups: [{wallet_id, kind, created_utc, readable}]}`. Never what it says. §6.3 (M12) |
| `POST …/wallets/{id}/setup/preview` | session, may edit the wallet | `{text, address_type?}` → `{status, kind, receive, change}`: the first addresses, to compare. Keeps nothing (M12) |
| `PUT …/wallets/{id}/setup` | session, may edit the wallet, with `current_password` | `{text, address_type?, current_password}`: keeps the setup, sealed, in place of an earlier one. `409` when another wallet has the same one (M12) |
| `DELETE …/wallets/{id}/setup` | session, may edit the wallet | Forgets it (M12) |
| `POST …/catch-up` | session, may write | `{again?}` → `{status, complete, wallets, moves, unexplained}`: the unrecorded moves of the caller's coins, oldest first. Saves nothing. §6.4 (M12) |
| `POST …/catch-up/{txid}` | session, may write | `{inputs: [{utxo_id, expected_version}], destination: {vout, wallet_id, fund_id?, label?}, change?}`, with the inputs in the transaction's own order. Records it as a transfer. §6.4 (M12) |
| `GET …/watch` | session | `{on, reviewed, checking, tried_utc, checked_utc, trouble, coins, payments, unwatched, unchecked}`. §6.2 (M10) |
| `PUT …/watch` | session | `{on}`, for the caller's own held coins. Off forgets everything found (M10) |
| `POST …/watch/check` | session | Checks now, too (M10) |
| `POST …/watch/reviewed` | session | The first check was gone through, so notices start. `409` before there was one (M10) |
| `GET …/watch/moves/{txid}` | session | `{status, move}`: the transaction that spent a watched coin, as `catch-up` describes a move. Any other txid is `404` (M10) |
| `DELETE …/watch/payments/{txid}/{vout}` | session | Takes a payment off the list (M10) |
| `GET /btc/mempool` | session | Whether a lookup can be asked for, and where a browser opens the same Mempool: `{lookups, web_urls}` (M9) |
| `DELETE …/utxos/{id}` | `write` | Deletes the coin with its group and allocations, so the sats go back to unassigned. Refused for a coin a transfer or sale made or used. A restore is refused if those sats have since been assigned |
| `POST …/spends` | `write` | `{inputs: [{utxo_id, sats, expected_version}], sell_price_usd_per_btc, exchange_vendor, …}`. Freezes the basis per lot, moves the used lots to a `disposed` group, and lowers the coin or marks it `spent`. A coin without a txid can be sold (Q5); the answer lists it under `without_txid`, so the app can say the proof is incomplete |
| `POST …/spends/{id}/undo` | `write` | Puts the sats and lots back and deletes the sale. Refused if a coin it used has since been sold from or moved |
| `POST …/transfers` | `write` | `{inputs: [{utxo_id, expected_version}], destination: {wallet_id, fund_id?, amount_sats?, txid?, vout?, …}, change?: {…}, network_fees_sats, transfer_date, label?}`. Without `amount_sats`, everything after the fee goes to the destination. Change goes to the first coin's wallet unless `change` says otherwise. Lots follow the coins, as `transferMath.ts` splits them |
| `POST …/transfers/{id}/undo` | `write` | Puts the inputs back as they were and deletes the outputs. Refused once an output has been sold from or moved |
| `POST …/purchases/batch` | `write` | At most 1,000 purchases in one transaction, for the CSV import. The app still parses the CSV |
| `GET …/portfolio` | `read` | The Summary totals (§3.3). Filters `wallet_id`, `fund_id`, `year`, `owner` |
| `POST …/share` | session, owner | As FL §3.2: changes the visibility of many of the caller's own records at once, all or none. Lots go with their coin; `409` if a coin and its purchases would end up apart. Skips the tax profile |
| `GET /btc/price`, `GET /btc/history?from=` | `read` | §6 |
| `POST …/import/export-zip?dry_run=` | session, household `owner` | The importer (§8) |
| `GET …/import/runs`, `GET …/import/runs/{id}` | session | Past runs and reports |

`…/import*` is session-only. Which coins, and how the lots are chosen inside a partial sale or
transfer, follow today's `spendMath.ts` and `transferMath.ts` to the sat.

### 3.3 The portfolio totals

`GET /households/{slug}/portfolio` answers, from held coins the caller can see:

```json
{
  "held_sats": 0, "network_fee_sats": 0, "spendable_sats": 0,
  "utxo_count": 0, "without_txid_count": 0, "gone_without_txid_count": 0, "purchase_count": 0,
  "invested_usd": "0.00", "basis_usd_per_btc": "0.00",
  "price": { "usd": "0.00", "as_of_utc": "…", "source": "…" },
  "value_usd": "0.00", "unrealized_usd": "0.00",
  "by_wallet": [], "by_fund": [], "by_person": {}
}
```

| Figure | Is |
|---|---|
| `held_sats` | Sum of `amount_sats` |
| `network_fee_sats` | Sum of `fees_sats` |
| `spendable_sats` | Sum over coins of `max(0, amount_sats − fees_sats)`. The Summary tab shows this today as Total sats, which takes an assigned coin's fee off twice. The import is checked against it, and then the new app shows `held_sats` instead (Q6) |
| `invested_usd` | Sum of each coin's basis. With lots: the lots' `sats × price`, scaled to the coin when the coin holds less than its lots, and never more than them. Without: `amount × cost_basis_usd_per_btc` |
| `basis_usd_per_btc` | `invested_usd ÷ held_sats`, per BTC |

`gone_without_txid_count` counts sold and moved coins that lack a txid. `price` is the last price
fetched, with its time and source. `value_usd` is `held_sats` at that price, counted with every digit
it came with, and `unrealized_usd` is that less `invested_usd`. With `year` both cover only what was
bought that year. Before a first price all three are `null`, and wallet and fund cards leave Value out.

`by_wallet` and `by_fund` give the same sats, count and invested figures per wallet and per fund,
including "none". With `year`, figures come from the lots bought that year and no fee is taken off,
as Summary does. Sums are exact and rounded once, for display. CAGR and return percentages stay in
the app.

### 3.4 What leaves the API

`/api/auth/*` for the sealed key, `/api/settings/relay`, the NIP-44 and event routes, and
`/api/export` go with the old server. The crate's own `export` (B §13) takes over.

### 3.5 Wallet totals for FiatLife

`GET /api/v1/wallet-totals` answers another app of the suite, asked with a person's own key:

```json
{ "wallets": [{ "ref": "nomoxcel:wallet:<id>", "name": "…", "visibility": "household", "archived": false, "held_sats": 0, "shared_sats": 0, "url": "…" }] }
```

- **The key** is a `peer_app` token with the scope `peer`, made in Settings and pasted into FiatLife. It
  opens this route and no other, and no other kind of token or session opens this one.
- `held_sats` is the wallet's figure in `by_wallet` (§3.3): the held coins the key's person can see. It is
  a number to add up, which a card's text isn't. Empty and archived wallets are listed too, so a wallet
  linked in FiatLife reads as empty and not as missing.
- `shared_sats` leaves out coins only that person can see, for a FiatLife wallet the whole household sees.
- It carries no address, transaction, coin or cost.

## 4. Cards

PLAN's interop contract (v0) and BACKEND §6 set the format; the crate builds it. `url` is
`<public URL>/<plural>/<id>`. Every figure comes only from records the caller can see.

| Type | `title` | `summary` | `date` | `figures` |
|---|---|---|---|---|
| wallet | name | `"<n> UTXOs"` | newest received date | Sats, BTC, Cost basis, Value |
| fund | name | `"<n> UTXOs"` | — | Sats, BTC, Cost basis, Value |
| purchase | exchange | `"bought <date>"` | `purchase_date` | Sats, Price, Unassigned |
| utxo | label, else `"UTXO"` | wallet name | `received_date` | Sats, Cost basis |
| spend | vendor | `"sold <date>"` | `spend_date` | Sats, Price |
| transfer | label, else `"Transfer"` | from and to wallet names | `transfer_date` | Sats, Network fee |
| savings_goal | name | scope | — | Target |

Groups, allocations, inputs, outputs and lots get the card of what they belong to: a sale, a transfer or
a coin. The tax profile's card says only "Tax profile", to its owner.
A sold or moved coin shows Status instead of Cost basis.
Cards never carry a txid, address, derivation hint, reference number or memo.

**FiatLife's net worth** shows a figure per wallet (Q7), because the wallets have different purposes, and
a wallet there can also be marked as retirement. While a FiatLife wallet is linked, its sats come from
`/wallet-totals` (§3.5) and the number typed into FiatLife isn't used, so nothing counts twice. FiatLife
keeps the last total with the time it was read, for when NoMoXcel is stopped. Coins with no wallet are in
no wallet's total; `/portfolio` shows them under "none" so they get noticed.

## 5. MCP

The six common tools come from the crate (B §14). NoMoXcel adds:

| Tool | Route | Needs |
|---|---|---|
| `list_records` `{household, type, filters?, limit?, cursor?}` | `GET …/<plural>` | `read` |
| `portfolio` `{household, wallet_id?, fund_id?, year?, owner?}` | `GET …/portfolio` | `read` |
| `btc_price` | `GET /btc/price` | `read` |

`create_draft` works for wallets, funds, purchases, savings goals and the editable fields of coins,
sales and transfers. So an agent can propose purchases from an exchange statement, and a person approves
them. Drafting a whole assignment, sale or transfer isn't possible with the crate's drafts, and
isn't needed for the move (N3). No tool reaches the importer, `/share`, `/undo` or
hard delete.

## 6. Jobs and the Bitcoin price

| Job | When | Does |
|---|---|---|
| `btc_price` | hourly | Fetches the price and stores it in `server_meta` |
| `btc_daily` | daily | Fills missing days in `btc_daily_prices` |
| `address_watch` | every 10 minutes, only when a person has turned it on | Checks held coins against the household's own Mempool (§6.2, M10) |

- **Price now** works like FiatLife's: the household's own Mempool first (`NOMOXCEL_MEMPOOL_URL`), then
  mempool.space (Q3). Unlike FiatLife it doesn't fall back to Coinbase. `NOMOXCEL_BTC_PRICE=off` stops
  every request, for past prices too. It replaces today's CoinGecko and Binance. The code is in the
  crate (`bitcoin`, N6). `GET /btc/price` answers `{usd, as_of_utc, source}`, to the cent, or `404`
  before a first price. When no source answers, the last price stays, with its time.
- Nobody is asked until there is a purchase or a coin to value. The household's own Mempool may be at a local
  address only if `NOMOXCEL_OUTBOUND_ALLOW` names its host.
- **Past prices** feed the charts and the projection tools. The daily file that ships with the app
  (`btc_usd_history_baseline.json`) loads once. It has a price every fourth day, up to 8 April 2026.
  Every day after that comes from the same two sources, through Mempool's `historical-price` route,
  which answers with every price it has kept. `btc_daily` runs from 02:00 UTC, and only asks when a
  day is missing. Bitbo, CoinGecko and Binance go.
- A day's price is the last one the source has for that UTC day, and is stored once and never changed.
  A source's newest day is left for the next run, because it may not be over there. Today never has one.
  The answer also fills in days between the bundled ones where Mempool has them: hourly prices since
  about November 2022, one a week before that. Days nobody has a price for are simply not listed, so
  `GET /btc/history` has gaps before 9 April 2026 and a chart draws a line across them. It answers
  `{days: [{date, usd}]}`, oldest first.
- **A self-hosted Mempool answers `historical-price` with a list of prices.** Days it lacks come from
  mempool.space.
- Price requests say nothing about anyone's holdings: no address, txid or amount is ever sent. A client
  never fetches prices itself.

### 6.1 Finding txids on the household's own Mempool (M9)

Most coins arrive from the import without a txid. When a coin has its address saved, the server can ask
Mempool which transactions paid that address and suggest the output with the same amount.

- **Only `NOMOXCEL_MEMPOOL_URL`, never the public mempool.space or any other host**, because such a
  request shows which coins are whose. Without that setting, or when it fails, there is no lookup and no
  fallback. The setting must be a local address.
- It runs only when a person asks for it, for one coin or for all that lack a txid. It is not a job.
- `exact` means exactly one output, spent or not, to that address with exactly the coin's sats, leaving out
  outputs that another coin this person can see already has (`in_use`). Nothing is `exact` unless every
  payment was read (`complete`): the server reads up to 20 pages. Several matches, or none, are shown as
  they are; nothing is ever linked without the person's confirmation.
- The address that counts is the one the coin was first received at. It still shows that payment after the
  coin has moved on.
- `status` is `ok` or why there is no answer: `no_mempool` (none set), `not_local` (its address isn't local,
  or `NOMOXCEL_OUTBOUND_ALLOW` doesn't name it; nothing was sent), `unreachable`, `unsupported` (no address
  lookups), `no_address`, `not_an_address`, `too_many`; for a check also `no_txid`, `not_found` and
  `no_output`. Each has its own words in the app.
- The request goes to the resolved local address only and follows no redirect. Neither it nor its failure
  is logged with the address or txid.
- Address lookups need Mempool to have an Electrum server behind it, such as Fulcrum. If a lookup isn't
  supported, the app says so.
- A coin with a txid gets a link that opens the transaction on the household's own Mempool, at one of
  `NOMOXCEL_MEMPOOL_WEB_URLS` (separated by commas; without it, `NOMOXCEL_MEMPOOL_URL`). A public
  mempool.space address, or a `.startos` one that no browser can open, is left out.

### 6.2 Watching addresses (M10)

Each person can turn it on for their own coins; it is off by default.
The server then checks the saved address of each held coin, on the household's own Mempool only, under §6.1's rules.

| It sees | It does |
|---|---|
| A coin's output was spent | Marks the coin "Moved on chain", sends `coin_moved`, and offers to record a sale or transfer |
| The output is there with another amount, or isn't found | Marks the coin "Doesn't match", with both amounts |
| A new payment to a watched address | Lists it, sends `coin_received` |
| Mempool is down or behind | Says when it last checked. It never reports a coin as moved because a check failed |

- **It never changes a record.** What it finds sits beside the coins, in three tables that are no record
  types; only a person records a sale, transfer or new coin.
- A spend counts as seen at once and is marked confirmed after one block. If its transaction is gone again,
  so is the mark. A list of payments that merely lags behind takes no mark away.
- A coin without a txid is matched by address and amount. If more than one output fits and they fared
  differently, it asks for the coin's txid. Then no payment to that address is called new either.
- **A check** first asks for the newest block; one older than three hours means Mempool is behind, and nothing
  is concluded. Then it asks each address for its counts, four at a time, and reads the payments only
  where the counts changed or something waits for a block, and once a day anyway. It stops after four minutes
  or eight addresses in a row without an answer; the next one starts with the coins that waited longest. A
  finding counts only while the coin still has the address, amount and outpoint it was checked with.
- **The first check is a summary.** Notices start once the person has gone through it. Something from before
  watching was turned on is marked or listed, but never a notice.
- A payment stays listed until it is recorded, taken off the list or spent.
- **To record a move**, the transaction is matched to the records as in §6.4 and approved through the same
  route. To record a sale, the sale form opens with the coins and the date filled in.
- The marks of a household coin are for everyone who sees the coin. Payments, counts and times are the
  person's own.
- It only knows saved addresses. A wallet usually receives on a new address each time, so a payment to an
  unknown one isn't seen. Watching a whole wallet is §6.3.
- The tables came with migration `nx_0002`. A server from before it refuses the database: after 1.4.0 the way
  back to 1.0.0–1.3.0 is a backup. The crate keeps a copy from just before the migration.

```sql
CREATE TABLE watchers (                   -- who has it on; turning it off deletes the row and all below
  household_id  TEXT NOT NULL,
  user_id       TEXT NOT NULL,            -- both: a household_members row, ON DELETE CASCADE
  on_utc        TEXT NOT NULL,
  reviewed_utc  TEXT,                     -- when the first check was gone through
  tried_utc     TEXT,
  checked_utc   TEXT,                     -- the last check without trouble
  trouble       TEXT,                     -- §6.1's words, or behind, too_slow
  PRIMARY KEY (household_id, user_id)
);
CREATE TABLE coin_watch (                 -- follows its coin's visibility
  utxo_id       TEXT PRIMARY KEY REFERENCES utxos(id) ON DELETE CASCADE,
  household_id  TEXT NOT NULL,
  user_id       TEXT NOT NULL,            -- both: a watchers row, ON DELETE CASCADE
  checked_as    TEXT NOT NULL,            -- the coin's address, amount and outpoint at the time
  state         TEXT NOT NULL CHECK (state IN ('ok', 'moved', 'differs', 'not_found', 'ambiguous')),
  confirmed     INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
  seen_txid     TEXT,                     -- the transaction that spent it, else the one that made it
  seen_sats     INTEGER,
  checked_utc   TEXT NOT NULL,
  notified_utc  TEXT
);
CREATE TABLE watch_payments (             -- unspent payments to watched addresses that no coin is recorded for
  household_id   TEXT NOT NULL,
  user_id        TEXT NOT NULL,           -- both: a watchers row, ON DELETE CASCADE
  txid           TEXT NOT NULL,
  vout           INTEGER NOT NULL,
  address        TEXT NOT NULL,
  amount_sats    INTEGER NOT NULL,
  confirmed      INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
  date           TEXT,
  first_seen_utc TEXT NOT NULL,
  notified_utc   TEXT,
  dismissed_utc  TEXT,
  PRIMARY KEY (household_id, user_id, txid, vout)
);
```

### 6.3 Watching a whole wallet (M11)

This is so that no other app is needed to watch the wallets. An address of a multisig vault is built from
all of its keys, so one xpub isn't enough. The vault's **wallet configuration file** has everything: each
key's extended public key and path, the number of signatures, and the address type.

- **Unchained:** its help pages say the file is downloaded per vault, from Vault tools, as JSON in the
  format Caravan and Sparrow read. The importer reads that format first, then a plain output descriptor
  for other wallets, single-key ones included. The address type comes from the file (older vaults may
  differ).
- **Setting one up:** choose the NoMoXcel wallet, upload the file, and compare the first addresses it
  works out with the ones the vault shows. Nothing is watched until the person says they match.
- **What it adds to §6.2:** the server works out the vault's addresses itself, used ones and the next 20
  unused on each of the receive and change paths, and watches them all. A new coin is offered as a new
  record, never added by itself. Coins already recorded get suggestions for their address and txid.
- **Kept as a secret** (B §9): encrypted, bound to its row and owner, and never returned by any route,
  card, MCP tool, export or log once stored. It can be replaced or deleted, not read. Setting it needs a
  recent sign-in. Watched addresses are held the same way.
- **Only to the household's own Mempool**, address by address (§6.1). The file and the xpubs are never sent anywhere.
- **How it is kept (M12).** A sealed credential of the crate's, of kind `wallet_setup`, labelled with the
  wallet's id. So it needs no table of its own, and an older version of the server still opens the
  database. It belongs to the person who added it: nobody else in the household sees that it is there or
  uses it. It goes when the wallet is deleted for good.
- **What is read (M12):** the Caravan/Unchained JSON (P2SH, P2SH-P2WSH, P2WSH), an output descriptor, or an
  extended public key. A plain `xpub` doesn't say its address type, so the person does. Refusals:
  `not_recognized`, `private_key` (seed words too), `wrong_network`, `needs_all_keys`, `choose_type`.
- It can't spend. It does reveal the vault's whole balance and history to whoever has it, which is why
  Unchained says to keep the file somewhere safe.

### 6.4 Catching up after moves (M12)

When coins moved to other wallets and the records still show the old ones, recording that by hand means one
transfer per move. Instead, for a wallet set up in §6.3:

1. The server lists the transactions that paid into the wallet, from the household's own Mempool.
2. Each transaction names the outputs it spent, with their amounts and addresses. Those are matched to
   held coins, by outpoint when known, else by address and amount, else by amount alone. If the coin it
   spent was itself made by an earlier move, the chain is followed back, a few steps at most.
3. Each transaction is shown as a proposed transfer: which recorded coins went in, which outputs came
   out and to which wallet, the network fee, and how sure each match is (`outpoint`, `address`,
   `amount`). A match on amount alone, several candidates, or sums that don't add up are marked for the
   person to settle. An output to a wallet NoMoXcel doesn't know is shown as leaving, for the person to
   say what it was. It is never assumed to be a sale.
4. Confirming one runs `POST …/transfers` and links the real txid and output of the coins that went in
   and came out, in one transaction. Lots, dates and basis follow the coins (rule N6).

- **Earlier wallets:** the current wallet's setup alone lets the server walk back through the moves. Adding
  the earlier wallets' extended public keys (§6.3 takes single-key wallets too) makes it certain which
  addresses in between were the person's own, tells change from payments, and shows anything left behind. So
  they are recommended, not required. Each move becomes its own transfer, so the provenance shows every step.
- **How far it looks (M12).** Every address of both paths until 20 in a row were never used, then back through
  at most three earlier transactions, stopping where the records explain the sats and at payments to more
  than three outputs. One look asks at most 1,500 questions, for about 40 seconds; if that isn't enough it
  says so (`complete: false`), and the next look goes on from there. What Mempool said is kept in memory only.
- **What is unsure** is named in a move's `unsure`: `unconfirmed`, `waits` (for the move before it), `choose`
  (coins that can't be told apart), `by_amount`, `amount_differs`, `no_match`, `gone` (recorded some other
  way), `unknown_output`, `too_many_outputs`, `funds_differ`, `people_differ`, `no_date`. An amount alone
  counts only in a transaction already known to be a move, or when it fits every input. A coin
  that has another txid or address is never matched by amount.
- **Recording one (M12).** The server reads the transaction itself again; amounts, fee, date, addresses and
  outputs come from it, never from the request. It must be in a block, every input needs its own coin of exactly
  that amount, and every output must be spoken for. The transfer is marked `catch-up:{txid}`, so approving
  twice records it once, and after an undo it can be approved again.
- Suggestions are worked out on request and not stored. Nothing is recorded without confirmation.
- **Small differences.** A recorded amount may differ from the real one, for example by a fee entered
  slightly off. The difference is shown, and the person decides whether to correct the record first. A
  correction is a separate, visible step, never part of a transfer.
- **Combined, not split.** The tool is made for combining coins: many inputs to one destination plus change,
  so §3.2 stays as it is. A combined coin keeps every lot of the coins it was made from, each with its own
  purchase, date and basis. A transaction with more outputs than that is shown and left for the person, not
  forced into a transfer.
- **Different funds.** A coin has one fund. If the coins combined belonged to different funds, the tool
  says so and asks which fund the new coin gets; it never picks one silently.
- **Order with watching.** Until the records are caught up, every coin looks moved. So the first check in
  §6.2 gives one summary, and notices start only after the person has gone through it.

## 7. Notification events

With watching on (M10): `coin_moved` and `coin_received`, sent once per event, to the coin's owner. Coins
that one transaction took are one event, and so is a transaction that replaces another. They
say that something happened and link to the app, with no amount, address, txid or label. Nothing else at
first; the crate's own notices (backup failed, sign-in) apply. A price alert or a "coin has
turned long-term" notice could come later.

The web app sets up one of the crate's channels, off until a person does:

- **A private Nostr message** (NIP-17) from the server's own key to an npub, the person's own unless they type
  another. `NOMOXCEL_NOSTR_RELAY` names a relay beside the server, which the Start9 package sets when the Nostr RS
  Relay service is installed; it is filled in, and it is the only relay at a local address the server will send
  to. `NOMOXCEL_NOSTR_RELAY_ADDRESSES` are what a phone types to find it. A relay sees which npub got a message
  and when, not what it says or who sent it. A relay that lets only listed keys write refuses these messages,
  as each is signed with a one-time key; the test message then fails and the app says why.
- **An ntfy topic**, or another service. Its server sees that something happened, and the link.

## 8. The importer

### 8.1 What it reads

One zip from **Export everything**, format 1. List entries come from `records.json` `lists.<type>.items`,
and `tax_profile` and `settings` from `types`. It never contacts a relay. It refuses the whole zip,
writing nothing, when:

- the zip breaks EF's layout: an unknown entry, a path that escapes, a compression method other than
  STORE, or an entry over the size cap;
- either JSON file isn't format 1, `manifest.counts` doesn't equal what `records.json` holds, or a
  list's `kept` numbers don't add up to its entries;
- `pubkey` differs between the files, or isn't one of the importing person's Nostr keys (its own
  message: `this export belongs to a different Nostr key`; every other refusal says
  `invalid export file`);
- a record's `event_id` isn't a line of `raw.jsonl`, that line's id or signature doesn't verify, or
  its pubkey, kind or `d` tag differs from the record's.

`raw.jsonl` proves which events the data came from. It can't prove the decrypted content, which is
trusted because the person uploading it is the person it belongs to.

Two more cases stop the run with a report instead of an error:

- **An incomplete list** (`missing` or `failed` isn't empty). A missing shard means missing coins or
  purchases, so the run stops and names the part. A shard that never existed looks the same, so the
  person can repeat the run with `accept_missing=<d tag>` for each part named.
- **An unfinished operation**: a sale or transfer with status `intent` or `reversing`. The other lists
  may hold half of it. The report says to finish or undo it in the old app and export again.

### 8.2 How it runs

- `POST …/import/export-zip` or `nomoxcel import --data <dir> --household <slug> --user <username>
  --zip <path> [--dry-run] [--accept-missing <d tag>]`. Both call the same code.
- The zip is held in memory for the run and never written to disk.
- **One transaction per run.** Everything is validated and mapped, then written through the crate's
  `import_rows`, then the totals are checked (§8.7) **inside the same transaction**. If a total is
  off, the run rolls back. A dry run does all of it and rolls back, with the same report.
- Rows get `owner_user_id` and `creator_user_id` = the importing person, `visibility = 'household'` (Q4; the
  tax profile is private),
  `created_by = updated_by = 'importer:nostr'` and `version = 1`. `created_utc` is the entry's
  `created_at` when it has one, else the time of the event it came from (a list's `sources` and
  `kept` say which). `updated_utc` is that event's time.

### 8.3 Which entries become rows

The apps hide some entries: a broken shape, a group naming an unknown purchase, a coin naming an
unknown group, two coins sharing a group, two entries with one id (coins, groups, sales and
transfers), and sales or transfers whose sums don't add up. The importer applies the same checks,
so a hidden entry can't change a total by reappearing.

| Outcome | Means |
|---|---|
| `written` | It became its row or rows |
| `already_present` | An earlier run imported it, and it hasn't changed |
| `changed_since_import` | An earlier run imported it and the zip holds a different version. Not written (§8.8) |
| `not_shown` | The app hides it. No row. Its content is kept in `import_items.kept_json`, and the report gives the type, position and reason |
| `dropped` | The relay `settings` record |
| `refused_unknown_type` | A type this document doesn't name. Content kept, as above |
| `held_back` | Only in the report of a run that wrote nothing: it would have been written |

A value no rule in §8.5 accepts, in an entry the app does show, refuses the whole run and is listed.
Events with status `tombstoned` hold no entries. Copies the export already left out as `superseded`
are counted and not imported.

### 8.4 Mapping, type by type

| EF type | Becomes |
|---|---|
| `wallets`, `funds`, `savings_goals`, `purchases` | One row each |
| `purchase_groups` | One `purchase_groups` row, plus one `allocations` row per lot the app uses |
| `utxos` | One `utxos` row with status `held` |
| `spends` | One `spends` row, one `spend_inputs` per coin, one `spend_lots` per lot, and a `utxos` row with status `spent` for each fully sold coin, from its snapshot |
| `transfers` | One `transfers` row, one `transfer_inputs` per source, one or two `transfer_outputs`, and a `utxos` row with status `moved` for each source, from its snapshot |
| `tax_profile` | One row, private |
| `settings` | Nothing (§2.11) |

- **`external_id`** is `nostr:<type>:<old id>`, for example `nostr:purchases:<old id>`. An event id
  can't be used as BACKEND §15 suggests: one event holds many entries, and every save gives all of them
  a new event (N7). Rows made from part of an entry add `/lot/<n>`, `/input/<n>`,
  `/output/<role>` or `/coin/<n>`. An old id that is too long or has spaces is replaced by its SHA-256.
- **Groups without allocations** (older data) mean "every listed purchase, in full", or, when the
  group lists none, the first purchase whose own `group_id` names it. The web app passes over any later
  ones (Findings 10), so the importer does too, to match its totals, and lists them. The importer writes those lots out,
  following `purchasesByGroupId`, and marks the group's extensions so the original can be rebuilt.
- **Coins that appear twice.** A coin that a transfer made and a later sale used is one row: snapshots
  are matched by old id, in date order, and the last status wins.
- **Old sales** (from Android and Linux) may have no lots or snapshots. They import with what they have.
  A coin such a sale names while it is still in the `utxos` list becomes `spent`, as the insights tabs
  treat it. The Summary tab still counts it today, so the report lists it and §8.7 allows for it.
- **What is kept to rebuild an entry** (T3, T6, T9, and digits a column can't hold) is in the row's
  extensions under `org.nomoxcel.import`. A sale's or transfer's own copy of each coin is kept as text in
  the row's snapshot, and the API leaves it out of its answers.
- **An imported sale or transfer can be undone** when the old app wrote down the coins as they were and
  nothing has happened to them since: the coin comes back with its old lots, in a new group. It answers
  409 when the old app wrote nothing down (old Android and Linux sales), and when a purchase no longer has
  the sats, which can happen because the web app frees a coin's earlier fee when it moves.

### 8.5 Value transforms

| | Today | On the server |
|---|---|---|
| T1 | A dollar number in JSON | The same digits as a decimal string, read from the export's own text and never through floating point. An exponent is written out. More than 30 decimals refuses the run |
| T2 | A sats number | The same integer. A fraction, or more than 21 million BTC, refuses the run |
| T3 | An ISO date and time | Its first ten characters, which is what the app shows and filters years by. If the time isn't midnight UTC the full text is kept in extensions. Also a date typed with slashes or without zeros (`2024/1/5`), year first, which is all the web app's own forms take; the text as typed is kept. Any other way refuses the run, because day and month could swap, and the report shows how it was written (`9/99/9999`), not what it says |
| T4 | `txid: "pending"`, `id: "pending#…"` | `txid` and `vout` `NULL`; the old id is kept in `import_items` |
| T5 | `txid` in capitals | Lower case |
| T6 | An old id in a reference | The new row's id. A reference to nothing (a deleted fund, for example) becomes `NULL`, keeps the old id in extensions, and is listed under `dangling_refs` |
| T7 | Text over its limit | Refuses the run, naming the field |
| T8 | Any field not named here | Kept in `extensions_json`, at every depth |
| T9 | `null`, missing and empty text | All `NULL`. Extensions note which one it was when that matters for rebuilding |

### 8.6 What the report counts

Per type: `in_export` (the manifest's `items`), each outcome's count (they add up to `in_export`),
and `expected_in_app`, what the app shows today. Per table: rows written, with `held`, `spent` and
`moved` coins separate, and how much audit proof came across: coins with and without a txid, and
purchases with and without a reference number. Then lists of what needs a look: `problems`, `not_shown`, `dangling_refs`,
`groups_without_allocations`, `purchases_used_elsewhere`, `spent_but_still_listed`,
`changed_since_import`, `accepted_missing`, `kept_times`, `unknown_fields`.

An entry is named by type and position in its list (`utxos #12`), never by old id, because a coin's
old id can contain its txid. No amount, name, address or txid appears in the lists. The totals of
§8.7 do hold amounts, so the report is shown only to the person who ran it, and never logged.

### 8.7 The totals must match

The report has a section to hold next to the Summary tab. Each figure is worked out twice:

1. **From the zip**, with the web app's own formulas (`summaryFilters.ts`, `costBasis.ts`) ported
   step for step, in the same order and the same floating point.
2. **From the rows just written**, by the code behind `/portfolio`, in exact arithmetic.

| Figure | Overall | Per wallet | Per fund | Must agree |
|---|---|---|---|---|
| Number of UTXOs | ✓ | ✓ | ✓ | Exactly |
| Total sats (as Summary shows it) | ✓ | ✓ | ✓ | Exactly |
| Sats held, network fees | ✓ | ✓ | ✓ | Exactly |
| Invested (cost basis) | ✓ | ✓ | ✓ | To the cent as shown, and within a millionth of a dollar underneath |
| Average cost basis per BTC | ✓ | ✓ | ✓ | To the cent as shown |
| Purchases: count, sats bought, unassigned, and in lots with their fees | ✓ | | | Exactly |
| Sales: count, sats, basis | ✓ | | | Exactly; basis as Invested |

A disagreement rolls the run back with status `totals_differ`, naming the figure. The allowance on
dollars exists only because the web app adds in floating point; when the two land either side of a
half cent, the millionth decides. A coin in `spent_but_still_listed` is taken out of the first
calculation and shown as its own line.

Independently of the importer, `reconcile-backup.ts` printed the same totals from the same zip, using
the relay app's real code. It went with that code; its figures for the golden zip are kept in
`server/tests/golden/reconcile.txt`.

### 8.8 Running it twice

```sql
CREATE TABLE import_runs (
  id              TEXT PRIMARY KEY,
  household_id    TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id),
  started_utc     TEXT NOT NULL,
  finished_utc    TEXT,
  dry_run         INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
  zip_sha256      TEXT NOT NULL,
  export_pubkey   TEXT NOT NULL,
  exported_at     TEXT NOT NULL,
  export_complete INTEGER NOT NULL CHECK (export_complete IN (0, 1)),
  status          TEXT NOT NULL CHECK (status IN ('ok', 'refused', 'totals_differ', 'failed')),
  report_json     TEXT NOT NULL
);

-- One row per entry ever imported. Written only by real runs.
CREATE TABLE import_items (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id),
  ef_type       TEXT NOT NULL,
  item_key      TEXT NOT NULL,     -- the old id; '<id>~2' for a repeated id; 'sha256-<hash>' with none;
                                   -- the d tag for the tax profile and other single records
  entry_sha256  TEXT NOT NULL,     -- of the entry, key order ignored
  event_id      TEXT NOT NULL,     -- the event it was read from
  outcome       TEXT NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  kept_json     TEXT,              -- the entry itself, only when it became no row
  first_run_id  TEXT NOT NULL REFERENCES import_runs(id),
  PRIMARY KEY (household_id, user_id, ef_type, item_key)
);
```

- **The same zip again:** every entry matches, so nothing is written: no row, version or change
  number. This holds after a person edits, sells, moves or deletes imported records in between.
- **A newer export into a server that already has data:** changed entries are listed and never
  overwrite. New **wallets, funds, goals and purchases** import. New **groups, coins, sales and
  transfers** import only if everything they touch is still as it was imported; otherwise the run is
  refused, because a new sale can't be laid over a coin that has changed on the server. The old app
  rewrites a purchase whenever it is assigned, so a purchase counts as unchanged while its sats, price and
  date are the same. A sale or transfer of a coin that is already here imports when it used the whole
  coin. A sale of part of one is refused, because the old app then changed the coin itself.
- The totals check (§8.7) runs on a first import. On a later run the server may rightly differ, so
  totals are shown and don't stop it.
- The simple rule: **make the export, import it, and from then on enter things only in the
  new app.** If something was entered in the old app after the export, the cleanest way is a fresh
  data folder and a new import, as long as nothing has been entered in the new one.

## 9. What each part of BACKEND.md means for NoMoXcel

| B § | For NoMoXcel |
|---|---|
| §1 Where the apps start from | The new server is a new binary, `nomoxcel`, on the crate, in a new `server/` folder. The old `apps/web/server`, with its sealed `nsec`, sessions and relay code, was removed after the switch-over |
| §2 Storage | Database is the record. `nomoxcel.db` |
| §3 Data folder | `NOMOXCEL_DATA`, `_LISTEN`, `_PUBLIC_URL`, `_ALSO_URLS`, `_TRUSTED_PROXIES`, `_SMTP_*`, `_OUTBOUND_ALLOW`, `_TIMEZONE`, `_MEMPOOL_URL`, `_MEMPOOL_WEB_URLS`, `_BTC_PRICE`. The old `NMX_*` variables aren't read |
| §4 Records | §1, §2. Lists inside events become one row per entry; import ids as N7 |
| §5 Accounts | Invitation only. A person signs in with NIP-07, NIP-46 or Amber, or a password. The server never holds their key |
| §6 API | §3. Six types are read-only outside operations (N2) |
| §7 Change feed | Crate, unchanged. An operation gives every row it touches a change number, in one commit, so a client never sees half of it |
| §8 Drafts | Crate, for single records (§5) |
| §9 Secrets | None until M11, then wallet configurations, per person (§6.3) |
| §10 Notifications | Crate, plus `coin_moved` and `coin_received` when watching is on (§7) |
| §11 Files | None (§2.12). The crate's store stays empty |
| §12 Jobs, outbound | §6. Prices from the household's Mempool and mempool.space; address and txid lookups from the household's Mempool only (§6.1); plus the peers a person connects |
| §13 Backups, CLI | Crate, plus `nomoxcel import` |
| §14 Migrations, MCP | §5; migrations are `nx_0001…` after the crate's `hs_…` |
| §15 Importer | §8, from the zip rather than relay batches, as FiatLife F8 |
| §16 Rules | `INVARIANTS.md` Part B |
| §17 Shared crate | Built on `homebrew-server` at a pinned revision, with N1, N2 and N6 added there first |

## 10. Keeping the clients compatible

- Until a client moves, it keeps reading and writing relays as today, and `docs/KIND_EVENTS.md` with
  `packages/spec` stays its contract. From the import on, relay data and server data are separate
  copies, and only the server's is current.
- Once a client moves, it talks only to `/api/v1`. `docs/openapi.json` becomes the contract, and
  CLAUDE.md's rule about changing schemas on every platform changes with it (M5).
- `docs/KIND_EVENTS.md`, `packages/spec` and `docs/EXPORT_FORMAT.md` stay as the record of the relay
  era.
- The old Android and Linux apps don't know about transfers, archived wallets or a sale's lots. If one
  of them saves a list, those details may be lost from the relay copy. It is safest not to save from them before the
  final export.
