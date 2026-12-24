# NoMoXcel export format (version 1)

**Export everything** (web app → Settings) downloads one zip holding all of a user's NoMoXcel data
from the relay-based app. NoMoXcel's rebuilt server imports this file instead of reading relays, so
the rebuilt server never needs the user's nsec. This document is the contract between the two.
Version 0.2.4 is the last that writes the file, and its code is no longer in this repo, so the format
doesn't change any more. It follows FiatLife's
export format; the lists are NoMoXcel's own.

The export is read-only. It sends relays only `REQ`, `CLOSE` and NIP-42 `AUTH`. It publishes
nothing and deletes nothing.

## Privacy

- The zip is sensitive. `records.json` is the user's UTXOs, purchases and cost basis in plain
  text. The server builds the zip in memory and returns it only as the response to
  `POST /api/export`, which needs an unlocked session. It is never written to the server's data
  folder, and the server logs only counts.
- `raw.jsonl` holds only what relays already hold: NIP-44 ciphertext, tags and signatures.
- `manifest.json` holds counts, event ids, `d` tags, relay URLs and error messages. It never holds
  record contents or entry ids, because a UTXO's id can contain its txid.

## Zip layout

| Path | What |
|------|------|
| `raw.jsonl` | Every in-scope event from every relay, every version, as received |
| `records.json` | Each list put back together, and the latest version of each event, decrypted |
| `files/<sha256>` | Reserved for files that records reference. Never written today, see [Files](#files) |
| `manifest.json` | What was read, what is in the zip and what is missing |

The zip is uncompressed (method STORE), with UTF-8 names and no ZIP64, so it holds at most 4 GiB. A
larger export fails with an error instead of producing a truncated zip. The file name is
`nomoxcel-export-YYYYMMDDTHHMMSSZ.zip` (UTC). Entries appear in this order: `raw.jsonl`,
`records.json`, `manifest.json`.

## What is in scope

Only events signed by the user's key whose id and signature verify:

| Kind | Which |
|------|-------|
| 30078 | `d` tag starts with `io.nomoxcel.utxo.` |
| 5 | NIP-09 deletions with an `a` tag naming an in-scope address (`30078:<pubkey>:io.nomoxcel.utxo.…`), or an `e` tag naming an in-scope event id |

Other events by the same key (other apps' data) are counted as `events_out_of_scope` in the
manifest and are not exported. Events a relay returns that are not the user's, fail verification,
or are not the kind that was asked for are listed under the relay's `rejected` and are not exported.

## How relays are read

Every relay in the web app's Settings is read in turn over a raw WebSocket, so the exact bytes of
each event are kept. Relays configured only in the Android or Linux app are not read; add them in
the web app first. For each kind (30078, 5) the server pages with `until`, newest first, with
`limit` 500, and keeps paging until a page brings no new event. It does not stop on a short page,
because a relay's own cap may be below 500. A relay counts as **incomplete** (`complete: false`,
with reasons in `errors`) when:

- it cannot be reached, or the connection drops;
- a page gets no `EOSE` within 60 seconds;
- it closes a subscription (`CLOSED`), unless the reason is `auth-required` and a retry after
  NIP-42 auth succeeds;
- a full page shares a single `created_at`, so events past the relay's cap at that second may be
  out of reach of `until` paging;
- 2,000 pages go by without the read finishing;
- its URL is one the server refuses to connect to (plain `ws://` outside the local exceptions).

Whatever an incomplete relay did return is still exported. The export fails outright, with no zip,
only when no relay could be read at all.

## `raw.jsonl`

One event per line, UTF-8, each line ending in `\n`. Each line is the event object exactly as the
relay sent it inside `["EVENT", <sub>, <event>]`, byte for byte. Events are deduplicated by id
across relays (the first copy received is kept) and sorted by kind, then `d` tag, then
`created_at`, then id. Every version found on any relay is kept. NIP-01 relays normally hold only
the newest version per address, but different relays may hold different versions.

A literal CR or LF in an event can only be whitespace between JSON tokens, because JSON strings
escape them. If a relay sends one, it is replaced by a space so each event stays on one line, and
the event id is listed in `manifest.json` under `raw_whitespace_normalized`. Signatures cover the
canonical serialization, not these bytes, so every line can still be verified.

## `records.json`

```json
{
  "format": 1,
  "exported_at": "2026-12-22T14:30:10Z",
  "pubkey": "<hex>",
  "lists": {
    "utxos": <list>,
    "purchases": <list>,
    …
  },
  "types": {
    "utxos": [ <record>, … ],
    "settings": [ <record> ],
    …
  },
  "deletions": [ <deletion>, … ],
  "failures": [ <failure>, … ]
}
```

An importer reads the entries of a list type from `lists`, and `settings` and `tax_profile` from
`types`. `types` also holds every event the lists were made from.

### Types

A record is one address (`d` tag). Its type is the `d` tag without `io.nomoxcel.utxo.` and without
a shard (`.s.<n>`) or chunk (`.<n>`) suffix:

| Type | Kind of record | Payload key of the list |
|------|----------------|-------------------------|
| `utxos`, `purchases`, `spends` | list, split over shards | same as the type |
| `purchase_groups` | list | `groups` |
| `wallets`, `funds`, `transfers` | list | same as the type |
| `savings_goals` | list | `goals` |
| `settings`, `tax_profile` | one object | |

Any other `io.nomoxcel.utxo.` address becomes a type of its own, so a record type this document
doesn't name is still exported. It is not treated as a list. Records in each type are sorted by `d`
tag.

### List

The apps have stored split lists in three ways over time: one event (`<type>`), a manifest with
numbered chunks (`<type>` holding `chunk_count`, and `<type>.0`, `<type>.1`, …), and today's four
shards (`<type>.s.0` to `<type>.s.3`). An older copy can still sit on a relay next to the shards.
The export puts them together with the rule the apps use:

1. If a shard exists, all four are expected. Entries come from the shards, in order.
2. If an older copy exists too, its entries come first, except those whose `id` is also in a
   shard. The shard's copy is newer and wins.
3. Nothing else is dropped, merged or checked.

```json
{
  "complete": true,
  "sources": [
    { "d_tag": "io.nomoxcel.utxo.purchases", "event_id": "<hex>", "role": "list", "items": 40, "kept": 0 },
    { "d_tag": "io.nomoxcel.utxo.purchases.s.0", "event_id": "<hex>", "role": "shard", "items": 11, "kept": 11 }
  ],
  "missing": [],
  "failed": [],
  "unused": [],
  "superseded": [{ "id": "…", "d_tag": "io.nomoxcel.utxo.purchases", "identical": true }],
  "duplicate_ids": [],
  "without_id": 0,
  "items": [ { … }, … ]
}
```

- **`items`:** the entries, each embedded **verbatim**: the same key order, number spelling and
  unknown fields at every depth as the plaintext the app wrote.
- **`sources`:** the events the list was made from, in order. `role` is `list` (the single event or
  the chunk manifest), `chunk` or `shard`. `items` is how many entries the event holds, and `kept`
  how many of them are in the list. The `kept` values add up to the length of `items`, and give the
  source of each entry, because sources and entries are in the same order.
- **`missing`:** `d` tags that should exist but are on no relay: a shard when another shard exists,
  a chunk its manifest counts, or the manifest when there are chunks. The apps only write a shard
  once something falls in it, so with few entries a missing shard may never have existed. The
  export can't tell the difference, so it reports it.
- **`failed`:** `d` tags whose latest version could not be read. An older version is not used in
  its place.
- **`unused`:** leftover `d` tags the apps ignore, such as chunks past `chunk_count`. Their entries
  are in `types`, not in `items`.
- **`superseded`:** entries of the older copy left out under rule 2. `identical` is false when the
  two copies differ in anything but key order.
- **`duplicate_ids`:** ids that more than one entry in `items` has. **`without_id`:** how many
  entries have no string `id`.
- **`complete`:** true when `missing` and `failed` are empty.

A source that is a tombstone (`"deleted": true`) has no entries.

### Record

```json
{
  "d_tag": "io.nomoxcel.utxo.purchases.s.0",
  "kind": 30078,
  "event_id": "<hex>",
  "created_at": 1797777010,
  "status": "live",
  "data": { … },
  "plaintext": null,
  "error": null,
  "tags": [["d", "io.nomoxcel.utxo.purchases.s.0"]],
  "versions": 2,
  "deleted_by": []
}
```

- **Latest version:** the event with the greatest `created_at`. On a tie, the lowest event id
  wins, as in NIP-01. `event_id`, `created_at`, `tags` and `data` describe that version. `versions`
  is how many versions of the address are in `raw.jsonl`.
- **`data`:** the decrypted JSON payload, embedded **verbatim**, like list items. `null` when it
  could not be decrypted or parsed.
- **`status`:**
  - `live`: decrypted and parsed, and not a tombstone.
  - `tombstoned`: the payload is an object with `"deleted": true`. The record is kept.
  - `failed`: the latest version could not be read. `error` is `{"stage", "reason"}`, where `stage`
    is `empty` (no content), `decrypt` (NIP-44 failed), `parse` (decrypted, but not JSON; the text
    is in `plaintext`) or `shape` (JSON, but without the list its type should hold, or with an
    unusable `chunk_count`; the payload is still in `data`).
- **`deleted_by`:** the ids of kind-5 events that cover the latest version. An `a` tag covers it
  when the deletion's `created_at` is at or after the version's, per NIP-09. An `e` tag covers it
  when it names the latest event id. `status` and `lists` still follow the content, so a record can
  be `live` with a non-empty `deleted_by`. The importer decides what that means.

### Deletion

Every exported kind-5 event, including those whose target no longer exists on any relay:

```json
{ "event_id": "<hex>", "created_at": 1797777010, "targets": { "a": ["30078:<pubkey>:io.nomoxcel.utxo.…"], "e": [] } }
```

### Failure

Every event version that failed to read, the latest version and older ones alike. `shape` is
checked for the latest version only.

```json
{ "event_id": "<hex>", "kind": 30078, "d_tag": "io.nomoxcel.utxo.…", "created_at": 1797777010,
  "latest": true, "stage": "decrypt", "reason": "…" }
```

The raw event is always in `raw.jsonl`, so nothing that failed is lost.

### What `records.json` does not do

It does not apply the checks the apps apply when they read. The apps hide an entry that has an
invalid shape, points to a purchase or purchase group that doesn't exist, or shares its id with
another entry (for UTXOs, spends and transfers). The export keeps all of them, so its counts can be
higher than the app's. The importer's report names the hidden ones, under `not_shown`.

## Files

No NoMoXcel record references a file, and the app has no file server. As a safeguard, the export
looks in every decrypted version for a string of 64 hex characters under a key whose name contains
`hash` or `sha256`, at any depth. If one is found, it is listed in the manifest under
`files.missing` and the export is marked incomplete, because there is nowhere to fetch it from.

## `manifest.json`

```json
{
  "format": 1,
  "exported_at": "2026-12-22T14:30:10Z",
  "app": { "name": "nomoxcel-utxo", "server_version": "0.1.0", "package_version": "0.2.4:0" },
  "pubkey": "<hex>",
  "npub": "npub1…",
  "complete": false,
  "problems": ["io.nomoxcel.utxo.spends.s.3: this part of spends is on no relay that was read. …"],
  "relays": [
    {
      "url": "wss://… (as configured)",
      "resolved_url": "ws://… (as dialled; StartOS rewrites some hosts)",
      "complete": true,
      "errors": [],
      "events_received": { "30078": 60, "5": 2 },
      "events_exported": 21,
      "events_out_of_scope": 41,
      "rejected": [{ "event_id": "<hex or null>", "reason": "…" }]
    }
  ],
  "counts": {
    "by_type": {
      "purchases": { "items": 40, "records": 5, "live": 5, "tombstoned": 0, "failed": 0, "deleted_by_kind5": 0, "versions": 7 },
      "settings": { "items": null, "records": 1, "live": 1, "tombstoned": 0, "failed": 0, "deleted_by_kind5": 0, "versions": 1 }
    },
    "records": 20,
    "raw_events": 21,
    "deletion_events": 0,
    "failures": 0
  },
  "lists": {
    "purchases": { "complete": true, "items": 40, "sources": [ … ], "missing": [], "failed": [], "unused": [],
                   "superseded": 40, "superseded_differing": 0, "only_in_old_copy": 0, "duplicate_ids": 0, "without_id": 0 }
  },
  "types_not_found": ["tax_profile"],
  "failures": [ <failure>, … ],
  "files": { "exported": 0, "missing": [{ "sha256": "…", "referenced_by": [{ "d_tag": "…", "event_id": "…", "latest": true, "path": "/…" }] }] },
  "raw_whitespace_normalized": []
}
```

- `counts.by_type` always equals what `records.json` holds. `items` is the length of the type's
  list, and `null` for a type that is not a list. **This is the number to compare with the app.**
  `records` counts addresses, so a split list has several. `live`, `tombstoned` and `failed` count
  their `status`.
- `lists` repeats each list without its entries and ids. `only_in_old_copy` counts entries that
  come from an older copy although there are shards.
- `events_received` counts unique events per kind from that relay, before scoping. Each relay's
  `events_exported` counts its own events, so with several relays the sum exceeds
  `counts.raw_events`.
- `complete` is true only when every configured relay was read completely, every latest version was
  read, no shard, chunk or manifest is missing, and no file is referenced. `problems` says why it is
  false. Older versions that failed, superseded or repeated entries, and `types_not_found` do not
  make an export incomplete.
- `package_version` comes from the `NMX_PACKAGE_VERSION` environment variable, and is `null` when
  that is unset.

## Checking an export

1. `manifest.json` → `complete` is `true`, or every item in `problems` is understood.
2. For each type, `items` in `counts.by_type` matches what the app shows.
3. The import screen's **Check the zip**, or `nomoxcel import --dry-run`, gives the counts, the Summary
   tab's totals per wallet and fund, and the entries the app hid. It changes nothing.
4. Optional: verify every line of `raw.jsonl` (id and signature) with any Nostr library.
