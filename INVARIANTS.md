# Invariants

The rules NoMoXcel's server must never break. [`SCHEMA.md`](SCHEMA.md) says what the system is; this
file says what must stay true while it changes. The tests are in `server/tests/`, under the names given
here. Labels such as M9 and Q5 come from the project's own plan, which isn't in this repository.

**For anyone changing the code (people or agents):**
- A change that adds a route, a writer, a record type, a credential path or an import mapping must
  still pass every test below.
- If a rule has to change, change this file and its test in the same commit, and say why.
- The reviewer owns these tests. Never weaken, skip or delete one to make it pass.
- Each test is written first and seen to fail (against the empty server, or with its guard reverted),
  then made to pass. Reports give exact pass and fail counts.
- Shared mechanisms are specified in the suite's `BACKEND.md` and in
  [homebrew-server](https://github.com/homebrew-gh/homebrew-server)'s `SPEC.md`, NoMoXcel's own in `SCHEMA.md`.
- **Tests use synthetic data only.** Nobody's real export enters the repo, a fixture, a log or a
  test. That includes its counts and totals.

A failing test's message starts with the rule it guards, for example `[N1]`.

## Part B: BACKEND.md §16, as they apply here

Rules 1–19 hold exactly as written there. Where the mechanism lives in the shared crate, the crate's
own test proves it in general, and NoMoXcel's test proves it over NoMoXcel's routes and types.

| Rule | What NoMoXcel's test adds | Planned tests | Milestone |
|---|---|---|---|
| B1 Hidden is the same as missing | Every route and MCP tool, for each of the 14 record types, answers byte-identically for a missing id, another household's record, another member's private record, a deleted record, a hidden parent's child, and a record a token can't see. Also: a duplicate-outpoint or "not enough sats left" error never reveals another member's private record | `inv_hidden_equals_missing`, `inv_outpoint_no_oracle` | M1 |
| B2 Derived data follows its source | `/portfolio` and each of its breakdowns, a purchase's assigned and unassigned sats, coin basis, cards, search, backlinks and the feed never count or name a record the caller can't see | `inv_derived_follows_source` | M1 |
| B3 Import ids never cross owners | `external_id` per household and creator on every table; two members importing zips with equal old ids each get their own rows and learn nothing | `inv_external_id_no_cross_owner` | M1, M2 |
| B4 Unknown fields survive | Unknown fields on create, edit and import come back unchanged after edits, operations, undo, drafts and export | `inv_unknown_fields_survive` | M1, M2 |
| B5 Validate before writing | Every create, edit, assign, link, spend, transfer, undo, batch, share, approval and import writes all or nothing, with a failure injected after every statement | `inv_failed_write_leaves_nothing` | M1, M2 |
| B6 Tokens can't become people | No token reaches account, token, admin, invitation, share or import routes; agents only draft | `inv_tokens_cant_become_people` | M1 |
| B7 Every route is classified | The sweep fails on an unclassified route; `openapi.json` matches | `inv_every_route_classified`, `openapi_matches_routes` | M1 |
| B8 Step-up and credential removal | Crate test | crate | — |
| B9 The server decides its own URL | Crate test | crate | — |
| B10 Password guesses are limited | Crate test | crate | — |
| B11 Cookie writes need Origin and JSON | Every NoMoXcel write route, and the import upload (`binary_body`: Origin still required) | `inv_cookie_writes_need_origin` | M1, M2 |
| B12 Secrets stay encrypted | Crate test. With M11: a wallet configuration, its xpubs and the addresses made from it are found nowhere in the data folder, backups, logs, responses, export or MCP results, only in their sealed rows | crate, `inv_wallet_config_never_shown` | M11 |
| B13 Background work is never lost | `btc_price` and `btc_daily` commit only while holding their lease; a failed fetch keeps the last price and its time | `inv_jobs_fenced` | M4 |
| B14 The server reaches out only where allowed | Only the price sources and granted peers. No request contains a txid, address, amount or id of anyone's, with one exception: a lookup a person asks for, or watching a person has turned on, sent only to the household's own Mempool (SCHEMA §6.1), never to a public host, also when their own one is down or unset. The importer makes no request at all | `inv_outbound_only_where_allowed`, `inv_import_makes_no_requests`, `inv_lookups_only_to_own_mempool`, `inv_watching_asks_only_the_own_mempool` | M2, M4, M9, M10 |
| B15 Email can't flood or find | Crate test | crate | — |
| B16 Migrations are crash-safe | NoMoXcel's own migrations re-run after a crash part way | `inv_migrations_rerunnable` | M1 |
| B17 A backup restores | Back up, keep writing, restore: every client's cursor answers `410`, a full listing equals the restored database, and `/portfolio` equals its value at the backup | `drill_restore` | M1, M7 |
| B18 Kill -9 never corrupts | At least 200 kills under mixed assigns, spends, transfers, undos and imports. After each restart `integrity_check` is `ok` and N3–N5 hold for the whole database | `drill_kill_loop` | M2 |
| B19 Every sweep proves it exercised something | Each test fails below its own floor of routes, types, callers, kills, operations or entries | in each test | all |

## Part N: NoMoXcel's own rules

### N1. Cost basis and totals survive the import exactly
The most important rule here.
- For every figure in SCHEMA §8.7, overall, per wallet and per fund, the number worked out from the
  zip with the web app's formulas equals the number worked out from the rows. Sats and counts are
  equal as integers. Dollars are equal to the cent as shown and within a millionth of a dollar.
- The Rust port of the web's formulas gives the same floating-point number, bit for bit, as the web's
  own code on the same data. Otherwise the first check would compare the server with itself.
- Every dollar and price value has exactly the digits the export had. Nothing is rounded on the way
  in, and no import path parses one as floating point except the port above.
- If a total differs, nothing is written.
- The test must catch a deliberate one-sat and a deliberate one-cent error in each of: a coin's
  amount, its fee, a lot's sats, a purchase's price, a wallet id, a fund id.
- Tests: `import_totals_match_summary`, `summary_port_equals_web_vectors`,
  `import_keeps_every_digit`, `import_rolls_back_when_totals_differ`,
  `import_totals_check_catches_planted_errors`.

### N2. The import's counts match
- For every type, the outcomes add up to the manifest's `items`.
- `written` equals what the app shows for that type (`expected_in_app`).
- Rows per table equal what the entries say: allocations = the lots the app uses; spent coins = the
  fully sold ones; moved coins = the transfers' sources; no more and no fewer.
- The generator that made the zip works out the same numbers from what it put in, and agrees.
- Tests: `import_counts_match_manifest`, `large_export_imports_whole`.

### N3. Sats are never made or lost
At every commit, for the whole database:
- a held coin's `amount_sats` equals the sum of its allocations' `sats` (for coins with lots, except
  an imported coin that already differed, which keeps its difference);
- a purchase's `sats + fees_sats` across live allocations, plus `used_elsewhere_sats`, never exceeds
  its `amount_sats` (with the same exception for imported data that already did);
- a transfer's inputs equal its destination, change and network fee together;
- a sale's `total_sats` equals its inputs' `sats_disposed`, and each input's equals its lots';
- no group is used by two held coins.
- Tests: `prop_sats_conserved` (random sequences of at least 10,000 operations, checked after each),
  `nomoxcel check` runs the same checks on any database.

### N4. Undo is exact
- Assign then delete, spend then undo, transfer then undo: each returns every affected coin, group,
  allocation and purchase to the values it had, every field included (`version` and `updated_*`
  aside). That includes the fee, block height and derivation hint that today's app loses.
- An undo that can't be exact, because something it needs has changed, is refused and writes nothing.
- Tests: `undo_restores_every_field`, `undo_refused_after_later_use`.

### N5. History is frozen
- After a sale or transfer is recorded, nothing changes its sats, lots, basis or snapshots: not an
  edit of the purchase, wallet, fund or coin, and not a later operation.
- Tests: `history_unchanged_by_later_edits`.

### N6. The lot arithmetic matches the web app
- Fee splits, partial sales, transfers with change, unassigned sats and basis agree with today's web
  code on the shared vectors in `docs/vectors/`, to the sat, including ties in the largest-remainder
  split.
- A vector is changed only when a maintainer rules that today's behaviour is wrong, and the change says so.
- Tests: `vectors_lot_math`, `vectors_operations`, `vectors_summary` in Rust; the same files in
  Vitest.

### N7. Running the import again creates nothing new
- The same zip a second time leaves every row, version, change number and `import_items` byte for
  byte as it was.
- The same after a person edited, sold, moved, deleted or hard-deleted imported records in between.
- A newer export: changed entries are listed and not written; new ones follow SCHEMA §8.8; a new sale
  or transfer touching a changed coin refuses the run.
- Two runs at once end as if one followed the other.
- Dry run, real run, same zip again: the first and third write only their `import_runs` row.
- Tests: `import_twice_creates_nothing`, `import_newer_export`, `import_concurrent_runs`.

### N8. Nothing in the export is lost
- Every entry ends in exactly one outcome, and every entry that became no row has its content kept
  in `import_items`, or is named in the report of a refused run.
- **Round trip:** rebuilding each entry from its rows, extensions and `import_items` gives JSON equal
  to the export's, with key order ignored and numbers compared as decimals. The only differences
  allowed are a purchase's `group_id` and a group's `purchase_ids` when they can be derived.
- Tests: `import_round_trips_every_entry`, `import_keeps_hidden_entries`.

### N9. A bad or incomplete zip writes nothing
- Each refusal in SCHEMA §8.1, and each value no transform accepts, leaves the database as it was. The
  error text never repeats the zip's content.
- A missing or unreadable shard stops the run unless the person accepts that exact part.
- An unfinished sale or transfer stops the run.
- Tests: `import_refuses_bad_zips` (one case per refusal), `import_stops_on_missing_shard`,
  `import_stops_on_unfinished_operation`.

### N10. An operation happens once
- Sending the same operation twice with one `external_id` applies it once and answers the same.
- Two people, or two tabs, spending the same coin at the same moment: one succeeds, the other gets
  `409`, and the coin is spent once.
- Tests: `operation_retry_applies_once`, `concurrent_spends_one_wins`.

### N11. No keys, and holdings stay out of logs
- A value that looks like an `nsec`, an extended private key or a WIF key is refused in every text
  field, with an error that doesn't repeat it. (A seed phrase can't be told from ordinary words
  reliably, so the app's forms say not to enter one.)
- No log line, error text, notification or import list contains a txid, address, amount, label or
  relay address.
- The import report's totals are shown only to the person who ran it.
- Tests: `no_key_material_accepted`, `logs_hold_no_holdings` (runs every operation and the import with
  marked values, then searches the log and data folder).

### N12. The tax profile is private
- It can't be made `household`, never appears in another member's list, card, search, feed or
  backlink, and `/share` skips it.
- Tests: `tax_profile_always_private`.

### N13. Missing proof is never hidden
- Every coin without a txid is counted in `/portfolio` and the import report, and found by the
  `without_txid` filter, whether it is held, sold or moved.
- The import never makes up a txid. A coin stored as `pending` arrives without one, and every real txid,
  output number and purchase reference in the export arrives unchanged.
- A suggested txid is never saved until the person confirms it.
- Linking a txid later changes only the coin's outpoint: no sats, lot, basis, sale or snapshot.
- Tests: `missing_txids_are_counted`, `import_keeps_every_txid_and_reference`,
  `link_changes_only_the_outpoint`.

### N14. The watcher only watches
- Watching never creates, edits or deletes a record, whatever Mempool answers.
- A failed, partial or late answer never marks a coin as moved. Only a transaction that spends it does.
- It is off until a person turns it on, covers only that person's coins, and stops at once when turned off.
- Another member never learns of a private coin through a notice, a mark or a count.
- Notices hold no amount, address, txid or label, and the same event is sent once.
- Tests: `watch_writes_no_records`, `watch_failure_is_not_a_move`, `watch_notices_hold_no_holdings`,
  `turning_it_off_stops_it`, `watching_is_each_persons_own`, `a_move_and_a_payment_are_noticed_once`.

## Test data

- **`ExportZipBuilder`** (Rust, test-only) writes EF-format zips from a described portfolio, signed
  with generated keys, and works out the expected counts and totals by itself.
- **The golden zip** came from the relay app's real exporter, run on synthetic events made with that
  app's own functions, so the importer is tested against what the exporter actually wrote. That app is
  gone, so the zip is kept as it is (`server/tests/golden/README.md`).
- **It covers what one person's data may not:** partial and full sales, transfers with and without change, a
  coin moved and then sold, sales from the old Android and Linux apps, groups without allocations,
  manual-basis lots, an older copy next to shards, chunked lists, hidden entries of every kind,
  17-digit prices, unknown fields at depth.
- **The large export** is generated: at least 2,000 purchases, 500 coins, 200 sales and 100 transfers.
- **The vectors** (`docs/vectors/*.json`) were generated once from the relay app's web code, on synthetic
  portfolios, and then checked by hand on a sample.
- All txids, addresses and labels are visibly made up, from a seeded generator.

## Which tests enforce which rule

| Rule | Milestone | State |
|---|---|---|
| B1–B7, B11, B16, B17, B19 | M1 | Written |
| B18, the importer's parts of B3, B4, B5, B11, B14 | M2 | Written |
| B13, B14 (prices) | M4 | Written |
| B14 (lookups) | M9 | Written |
| B14 (watching) | M10 | Written (`inv_watching_asks_only_the_own_mempool`) |
| B8–B10, B12, B15 | crate | The crate's own tests, run at the pinned revision |
| N3–N6, N10–N13 | M1 | Written |
| N1, N2, N7–N9, the importer's part of N13 | M2 | Written |
| N6 in the web app | M5 | Written (`apps/web/web/tests/vectors.test.ts`) |
| N6 in the Android app | M6 | Written (`apps/android/app/src/test/kotlin/io/nomoxcel/utxo/data/VectorsTest.kt`) |
| N14 | M10 | Written (`server/tests/watch.rs`) |
| B12, for wallet configurations | M12 | Written |
