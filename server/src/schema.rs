//! NoMoXcel's tables (SCHEMA.md §2). The crate's own tables (accounts, links, jobs, …) come from
//! `homebrew-server`'s migrations, which always run first.

use homebrew_server::db::Migration;

/// B §4's common columns, in the crate's order (SCHEMA §1.1).
macro_rules! record_columns {
    () => {
        "
  id               TEXT PRIMARY KEY,
  household_id     TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  owner_user_id    TEXT NOT NULL REFERENCES users(id),
  visibility       TEXT NOT NULL CHECK (visibility IN ('private', 'household')),
  version          INTEGER NOT NULL DEFAULT 1,
  change_seq       INTEGER NOT NULL,
  created_utc      TEXT NOT NULL,
  updated_utc      TEXT NOT NULL,
  deleted_utc      TEXT,
  created_by       TEXT NOT NULL,
  updated_by       TEXT NOT NULL,
  external_id      TEXT,
  extensions_json  TEXT NOT NULL DEFAULT '{}',
  creator_user_id  TEXT NOT NULL REFERENCES users(id),"
    };
}

/// The three indexes every record table has (SCHEMA §1.1).
macro_rules! record_indexes {
    ($t:literal) => {
        concat!(
            "CREATE UNIQUE INDEX idx_", $t, "_external_id ON ", $t, " (household_id, creator_user_id, external_id)
  WHERE external_id IS NOT NULL AND deleted_utc IS NULL;
CREATE UNIQUE INDEX idx_", $t, "_change_seq ON ", $t, " (change_seq);
CREATE INDEX idx_", $t, "_list ON ", $t, " (household_id, deleted_utc, created_utc DESC, id DESC);
"
        )
    };
}

pub const MIGRATIONS: &[Migration] = &[Migration {
    id: "nx_0001",
    sql: concat!(
        "CREATE TABLE wallets (", record_columns!(), "
  name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  is_archived   INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  archived_utc  TEXT
);
", record_indexes!("wallets"),
        "CREATE TABLE funds (", record_columns!(), "
  name  TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200)
);
", record_indexes!("funds"),
        "CREATE TABLE purchases (", record_columns!(), "
  exchange             TEXT NOT NULL,
  purchase_date        TEXT NOT NULL,
  amount_sats          INTEGER NOT NULL CHECK (amount_sats >= 0),
  price_usd_per_btc    TEXT NOT NULL,
  reference_number     TEXT,
  used_elsewhere_sats  INTEGER NOT NULL DEFAULT 0 CHECK (used_elsewhere_sats >= 0)
);
", record_indexes!("purchases"),
        "CREATE TABLE purchase_groups (", record_columns!(), "
  name  TEXT NOT NULL,
  role  TEXT NOT NULL CHECK (role IN ('coin', 'disposed', 'unlinked'))
);
", record_indexes!("purchase_groups"),
        "CREATE TABLE allocations (", record_columns!(), "
  purchase_group_id  TEXT NOT NULL REFERENCES purchase_groups(id) ON DELETE CASCADE,
  position           INTEGER NOT NULL,
  purchase_id        TEXT REFERENCES purchases(id),
  sats               INTEGER NOT NULL CHECK (sats > 0),
  fees_sats          INTEGER NOT NULL DEFAULT 0 CHECK (fees_sats >= 0),
  acquired_date      TEXT,
  basis_usd_total    TEXT,
  is_fallback        INTEGER NOT NULL DEFAULT 0 CHECK (is_fallback IN (0, 1)),
  CHECK ((purchase_id IS NULL) = (is_fallback = 1))
);
", record_indexes!("allocations"), "
CREATE INDEX idx_allocations_group ON allocations (purchase_group_id, position);
CREATE INDEX idx_allocations_purchase ON allocations (purchase_id) WHERE purchase_id IS NOT NULL;
",
        // `is_gone` only serves the list, which leaves sold and moved coins out unless asked.
        "CREATE TABLE utxos (", record_columns!(), "
  status                  TEXT NOT NULL CHECK (status IN ('held', 'spent', 'moved')),
  txid                    TEXT CHECK (txid IS NULL OR (length(txid) = 64 AND txid NOT GLOB '*[^0-9a-f]*')),
  vout                    INTEGER CHECK (vout IS NULL OR vout BETWEEN 0 AND 4294967295),
  amount_sats             INTEGER NOT NULL CHECK (amount_sats >= 0),
  fees_sats               INTEGER CHECK (fees_sats IS NULL OR fees_sats >= 0),
  wallet_id               TEXT REFERENCES wallets(id),
  fund_id                 TEXT REFERENCES funds(id),
  purchase_group_id       TEXT REFERENCES purchase_groups(id),
  label                   TEXT,
  address                 TEXT,
  received_date           TEXT,
  block_height            INTEGER,
  derivation_hint         TEXT,
  cost_basis_usd_per_btc  TEXT,
  is_gone                 INTEGER GENERATED ALWAYS AS (status <> 'held') VIRTUAL,
  CHECK (txid IS NOT NULL OR vout IS NULL)
);
", record_indexes!("utxos"), "
CREATE UNIQUE INDEX idx_utxos_group ON utxos (purchase_group_id)
  WHERE purchase_group_id IS NOT NULL AND status = 'held' AND deleted_utc IS NULL;
CREATE UNIQUE INDEX idx_utxos_outpoint ON utxos (household_id, owner_user_id, visibility, txid, vout)
  WHERE txid IS NOT NULL AND status = 'held' AND deleted_utc IS NULL;
CREATE INDEX idx_utxos_wallet ON utxos (wallet_id) WHERE wallet_id IS NOT NULL;
CREATE INDEX idx_utxos_fund ON utxos (fund_id) WHERE fund_id IS NOT NULL;
",
        "CREATE TABLE spends (", record_columns!(), "
  total_sats              INTEGER NOT NULL CHECK (total_sats >= 0),
  sell_price_usd_per_btc  TEXT NOT NULL,
  exchange_vendor         TEXT NOT NULL,
  reference_number        TEXT,
  spend_date              TEXT,
  sale_fees_usd           TEXT,
  memo                    TEXT
);
", record_indexes!("spends"),
        "CREATE TABLE spend_inputs (", record_columns!(), "
  spend_id           TEXT NOT NULL REFERENCES spends(id) ON DELETE CASCADE,
  position           INTEGER NOT NULL,
  utxo_id            TEXT REFERENCES utxos(id),
  sats_disposed      INTEGER,
  basis_usd          TEXT,
  disposed_group_id  TEXT REFERENCES purchase_groups(id),
  snapshot_json      TEXT NOT NULL DEFAULT '{}'
);
", record_indexes!("spend_inputs"), "
CREATE INDEX idx_spend_inputs_spend ON spend_inputs (spend_id, position);
CREATE INDEX idx_spend_inputs_utxo ON spend_inputs (utxo_id) WHERE utxo_id IS NOT NULL;
CREATE INDEX idx_spend_inputs_group ON spend_inputs (disposed_group_id) WHERE disposed_group_id IS NOT NULL;
",
        "CREATE TABLE spend_lots (", record_columns!(), "
  spend_id        TEXT NOT NULL REFERENCES spends(id) ON DELETE CASCADE,
  spend_input_id  TEXT NOT NULL REFERENCES spend_inputs(id) ON DELETE CASCADE,
  position        INTEGER NOT NULL,
  purchase_id     TEXT REFERENCES purchases(id),
  acquired_date   TEXT,
  sats            INTEGER NOT NULL,
  basis_usd       TEXT NOT NULL,
  is_fallback     INTEGER NOT NULL DEFAULT 0 CHECK (is_fallback IN (0, 1))
);
", record_indexes!("spend_lots"), "
CREATE INDEX idx_spend_lots_spend ON spend_lots (spend_id, position);
CREATE INDEX idx_spend_lots_input ON spend_lots (spend_input_id);
CREATE INDEX idx_spend_lots_purchase ON spend_lots (purchase_id) WHERE purchase_id IS NOT NULL;
",
        "CREATE TABLE transfers (", record_columns!(), "
  transfer_date      TEXT NOT NULL,
  label              TEXT,
  network_fees_sats  INTEGER NOT NULL CHECK (network_fees_sats >= 0)
);
", record_indexes!("transfers"),
        "CREATE TABLE transfer_inputs (", record_columns!(), "
  transfer_id    TEXT NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  utxo_id        TEXT NOT NULL REFERENCES utxos(id),
  amount_sats    INTEGER NOT NULL,
  wallet_name    TEXT,
  snapshot_json  TEXT NOT NULL DEFAULT '{}'
);
", record_indexes!("transfer_inputs"), "
CREATE INDEX idx_transfer_inputs_transfer ON transfer_inputs (transfer_id, position);
CREATE INDEX idx_transfer_inputs_utxo ON transfer_inputs (utxo_id);
",
        "CREATE TABLE transfer_outputs (", record_columns!(), "
  transfer_id    TEXT NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  role           TEXT NOT NULL CHECK (role IN ('destination', 'change')),
  utxo_id        TEXT NOT NULL REFERENCES utxos(id),
  amount_sats    INTEGER NOT NULL,
  wallet_name    TEXT,
  snapshot_json  TEXT NOT NULL DEFAULT '{}'
);
", record_indexes!("transfer_outputs"), "
CREATE INDEX idx_transfer_outputs_transfer ON transfer_outputs (transfer_id);
CREATE INDEX idx_transfer_outputs_utxo ON transfer_outputs (utxo_id);
",
        "CREATE TABLE savings_goals (", record_columns!(), "
  name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  scope         TEXT NOT NULL CHECK (scope IN ('overall', 'fund', 'wallet')),
  fund_id       TEXT REFERENCES funds(id),
  wallet_id     TEXT REFERENCES wallets(id),
  target_unit   TEXT NOT NULL CHECK (target_unit IN ('usd', 'btc')),
  target_value  TEXT NOT NULL,
  CHECK ((scope = 'fund') = (fund_id IS NOT NULL)),
  CHECK ((scope = 'wallet') = (wallet_id IS NOT NULL))
);
", record_indexes!("savings_goals"),
        "CREATE TABLE tax_profiles (", record_columns!(), "
  filing_status                TEXT NOT NULL CHECK (filing_status IN ('single', 'married_joint')),
  taxable_ordinary_income_usd  TEXT NOT NULL,
  state                        TEXT NOT NULL,
  tax_rules_year               INTEGER NOT NULL,
  state_cap_gains_rate_pct     REAL,
  state_rate_label             TEXT,
  local_cap_gains_rate_pct     REAL,
  local_rate_label             TEXT,
  rate_notes                   TEXT,
  apply_md_cap_gains_surtax    INTEGER NOT NULL DEFAULT 0 CHECK (apply_md_cap_gains_surtax IN (0, 1))
);
", record_indexes!("tax_profiles"), "
CREATE UNIQUE INDEX idx_tax_profiles_one ON tax_profiles (household_id, owner_user_id)
  WHERE deleted_utc IS NULL;
",
        // Not a record: no owner, no feed (SCHEMA §2.13).
        "CREATE TABLE btc_daily_prices (
  date    TEXT PRIMARY KEY,
  usd     TEXT NOT NULL,
  source  TEXT NOT NULL
);
",
        // Not records either: what each import did (SCHEMA §8.8).
        "CREATE TABLE import_runs (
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

CREATE TABLE import_items (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id),
  ef_type       TEXT NOT NULL,
  item_key      TEXT NOT NULL,
  entry_sha256  TEXT NOT NULL,
  event_id      TEXT NOT NULL,
  outcome       TEXT NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  kept_json     TEXT,
  first_run_id  TEXT NOT NULL REFERENCES import_runs(id),
  PRIMARY KEY (household_id, user_id, ef_type, item_key)
);
"
    ),
}, Migration {
    id: "nx_0002",
    // Watching addresses (SCHEMA §6.2). None of these is a record: no version, no feed, no undo.
    sql: "CREATE TABLE watchers (
  household_id  TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  on_utc        TEXT NOT NULL,
  reviewed_utc  TEXT,
  tried_utc     TEXT,
  checked_utc   TEXT,
  trouble       TEXT,
  PRIMARY KEY (household_id, user_id),
  FOREIGN KEY (household_id, user_id) REFERENCES household_members(household_id, user_id) ON DELETE CASCADE
);

CREATE TABLE coin_watch (
  utxo_id       TEXT PRIMARY KEY REFERENCES utxos(id) ON DELETE CASCADE,
  household_id  TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  checked_as    TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('ok', 'moved', 'differs', 'not_found', 'ambiguous')),
  confirmed     INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
  seen_txid     TEXT,
  seen_sats     INTEGER,
  checked_utc   TEXT NOT NULL,
  notified_utc  TEXT,
  FOREIGN KEY (household_id, user_id) REFERENCES watchers(household_id, user_id) ON DELETE CASCADE
);
CREATE INDEX idx_coin_watch_user ON coin_watch (household_id, user_id);

CREATE TABLE watch_payments (
  household_id  TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  txid          TEXT NOT NULL,
  vout          INTEGER NOT NULL,
  address       TEXT NOT NULL,
  amount_sats   INTEGER NOT NULL,
  confirmed     INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
  date          TEXT,
  first_seen_utc TEXT NOT NULL,
  notified_utc  TEXT,
  dismissed_utc TEXT,
  PRIMARY KEY (household_id, user_id, txid, vout),
  FOREIGN KEY (household_id, user_id) REFERENCES watchers(household_id, user_id) ON DELETE CASCADE
);
",
}];
