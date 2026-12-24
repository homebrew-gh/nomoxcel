//! Made-up NoMoXcel exports (INVARIANTS "Test data"): zips in the exporter's format 1, built from a
//! description and signed with a throwaway key. Nothing here comes from real data, and nothing here
//! uses the importer's code: what a zip should turn into is counted as it is built.
#![allow(dead_code)]

use nostr::{Event, EventBuilder, JsonUtil, Keys, Kind, Tag, Timestamp};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub const T0: u64 = 1_797_777_010; // 2026-12-20T14:30:10Z
pub const PREFIX: &str = "io.nomoxcel.utxo.";

/// The types that are lists, and the payload key of each.
pub const LISTS: &[(&str, &str)] = &[
    ("utxos", "utxos"),
    ("purchases", "purchases"),
    ("purchase_groups", "groups"),
    ("wallets", "wallets"),
    ("funds", "funds"),
    ("spends", "spends"),
    ("transfers", "transfers"),
    ("savings_goals", "goals"),
];

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Part {
    Whole,
    Chunk(u32),
    Shard(u32),
}

/// One address of the export, as its latest event.
#[derive(Clone)]
pub struct Rec {
    pub ty: String,
    pub part: Part,
    pub event: Event,
    /// Older versions of the same address, in `raw.jsonl` only.
    pub older: Vec<Event>,
    pub status: &'static str,
    /// The payload as spelled.
    pub data: Option<String>,
    pub entries: Vec<String>,
}

impl Rec {
    pub fn d(&self) -> String {
        address(&self.ty, self.part)
    }
}

pub fn address(ty: &str, part: Part) -> String {
    match part {
        Part::Whole => format!("{PREFIX}{ty}"),
        Part::Chunk(n) => format!("{PREFIX}{ty}.{n}"),
        Part::Shard(n) => format!("{PREFIX}{ty}.s.{n}"),
    }
}

#[derive(Clone)]
pub struct ExportZipBuilder {
    pub keys: Keys,
    pub recs: Vec<Rec>,
    pub deletions: Vec<Event>,
}

/// The zip's parts, open to breaking before they are packed.
pub struct Parts {
    pub raw: String,
    pub records: String,
    pub manifest: Value,
}

pub fn sign(keys: &Keys, kind: u16, d: &str, content: &str, at: u64) -> Event {
    let mut b = EventBuilder::new(Kind::Custom(kind), content);
    if kind != 5 {
        b = b.tag(Tag::parse(["d", d]).unwrap());
    }
    b.custom_created_at(Timestamp::from(at)).sign_with_keys(keys).unwrap()
}

fn id_of(entry: &str) -> Option<String> {
    serde_json::from_str::<Value>(entry).unwrap()["id"].as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

impl ExportZipBuilder {
    pub fn new(keys: &Keys) -> Self {
        ExportZipBuilder { keys: keys.clone(), recs: vec![], deletions: vec![] }
    }

    /// Any record. Saying an address again replaces it, as a later export would hold it.
    pub fn put(&mut self, ty: &str, part: Part, status: &'static str, data: Option<String>, entries: Vec<String>, at: u64) -> &mut Rec {
        let event = sign(&self.keys, 30078, &address(ty, part), &format!("synthetic ciphertext {at}"), at);
        self.recs.retain(|r| !(r.ty == ty && r.part == part));
        self.recs.push(Rec { ty: ty.into(), part, event, older: vec![], status, data, entries });
        self.recs.last_mut().unwrap()
    }

    fn payload(ty: &str, entries: &[String], more: &str) -> String {
        let key = LISTS.iter().find(|(t, _)| *t == ty).unwrap_or_else(|| panic!("no list {ty}")).1;
        let v = if ["purchase_groups", "transfers"].contains(&ty) { 2 } else { 1 };
        format!(r#"{{"v":{v},"updated_at":"2026-12-20T14:00:00.000Z"{more},"{key}":[{}]}}"#, entries.join(","))
    }

    /// A list in one event. Entries are embedded exactly as written.
    pub fn list<S: Into<String>>(&mut self, ty: &str, entries: impl IntoIterator<Item = S>) -> &mut Rec {
        self.list_at(ty, entries, T0 - 1000)
    }
    pub fn list_at<S: Into<String>>(&mut self, ty: &str, entries: impl IntoIterator<Item = S>, at: u64) -> &mut Rec {
        let entries: Vec<String> = entries.into_iter().map(Into::into).collect();
        self.put(ty, Part::Whole, "live", Some(Self::payload(ty, &entries, "")), entries, at)
    }
    /// A list over the four shards, dealt out in turn.
    pub fn shards<S: Into<String>>(&mut self, ty: &str, entries: impl IntoIterator<Item = S>) {
        let mut four: [Vec<String>; 4] = Default::default();
        for (i, e) in entries.into_iter().enumerate() {
            four[i % 4].push(e.into());
        }
        for (i, entries) in four.into_iter().enumerate() {
            self.shard(ty, i as u32, entries);
        }
    }
    pub fn shard(&mut self, ty: &str, n: u32, entries: Vec<String>) {
        self.put(ty, Part::Shard(n), "live", Some(Self::payload(ty, &entries, "")), entries, T0 - 900 + u64::from(n));
    }
    /// The oldest way purchases were split.
    pub fn chunks(&mut self, ty: &str, chunks: Vec<Vec<String>>) {
        let manifest = format!(r#"{{"v":1,"updated_at":"2024-01-01T00:00:00.000Z","chunk_count":{}}}"#, chunks.len());
        self.put(ty, Part::Whole, "live", Some(manifest), vec![], T0 - 5000);
        for (i, entries) in chunks.into_iter().enumerate() {
            self.put(ty, Part::Chunk(i as u32), "live", Some(Self::payload(ty, &entries, &format!(r#","index":{i}"#))), entries, T0 - 5000);
        }
    }
    /// A record that is one object.
    pub fn single(&mut self, ty: &str, data: impl Into<String>) -> &mut Rec {
        self.put(ty, Part::Whole, "live", Some(data.into()), vec![], T0 - 1000)
    }
    pub fn tombstone(&mut self, ty: &str) {
        self.put(ty, Part::Whole, "tombstoned", Some(r#"{"deleted":true}"#.into()), vec![], T0 - 900);
    }
    pub fn failed(&mut self, ty: &str, part: Part) {
        self.put(ty, part, "failed", None, vec![], T0 - 800);
    }
    pub fn delete_by_kind5(&mut self) {
        let ev = sign(&self.keys, 5, "", "", T0);
        self.deletions.push(ev);
    }
    /// An older version of an address that also went into `raw.jsonl`.
    pub fn older(&mut self, ty: &str) {
        let keys = self.keys.clone();
        let r = self.recs.iter_mut().find(|r| r.ty == ty).unwrap();
        let e = sign(&keys, 30078, &r.d(), "older ciphertext", T0 - 9000);
        r.older.push(e);
    }

    pub fn event_id(&self, d: &str) -> String {
        self.recs.iter().find(|r| r.d() == format!("{PREFIX}{d}")).unwrap_or_else(|| panic!("no {d}")).event.id.to_hex()
    }

    /// Entries of a list in the export's order, after an older copy has yielded to the shards.
    pub fn entries(&self, ty: &str) -> Vec<String> {
        self.assemble(ty).1
    }

    /// The list as `records.json` has it, its entries, and the manifest's words about it.
    fn assemble(&self, ty: &str) -> (String, Vec<String>, Value) {
        let mut recs: Vec<&Rec> = self.recs.iter().filter(|r| r.ty == ty && r.status != "tombstoned").collect();
        recs.sort_by_key(|r| r.part);
        let sharded = recs.iter().any(|r| matches!(r.part, Part::Shard(_)));
        let in_shards: Vec<String> = recs.iter().filter(|r| matches!(r.part, Part::Shard(_))).flat_map(|r| r.entries.iter().filter_map(|e| id_of(e))).collect();
        let (mut sources, mut items, mut superseded, mut failed) = (vec![], vec![], vec![], vec![]);
        for r in &recs {
            if r.status == "failed" {
                failed.push(r.d());
                continue;
            }
            let old = !matches!(r.part, Part::Shard(_));
            let (gone, kept): (Vec<_>, Vec<_>) = r.entries.iter().partition(|e| old && id_of(e).is_some_and(|i| in_shards.contains(&i)));
            let role = match r.part {
                Part::Whole => "list",
                Part::Chunk(_) => "chunk",
                Part::Shard(_) => "shard",
            };
            sources.push(json!({"d_tag": r.d(), "event_id": r.event.id.to_hex(), "role": role, "items": r.entries.len(), "kept": kept.len()}));
            superseded.extend(gone.iter().map(|e| json!({"id": id_of(e), "d_tag": r.d(), "identical": false})));
            items.extend(kept.into_iter().cloned());
        }
        let has = |n: u32| recs.iter().any(|r| r.part == Part::Shard(n));
        let missing: Vec<String> = (0..4).filter(|n| sharded && !has(*n)).map(|n| address(ty, Part::Shard(n))).collect();
        let complete = missing.is_empty() && failed.is_empty();
        let text = format!(
            r#"{{"complete":{complete},"sources":{},"missing":{},"failed":{},"unused":[],"superseded":{},"duplicate_ids":[],"without_id":0,"items":[{}]}}"#,
            json!(sources),
            json!(missing),
            json!(failed),
            json!(superseded),
            items.join(",")
        );
        let said = json!({"complete": complete, "items": items.len(), "sources": sources, "missing": missing, "failed": failed, "unused": [], "superseded": superseded.len(),
            "superseded_differing": superseded.len(), "only_in_old_copy": 0, "duplicate_ids": 0, "without_id": 0});
        (text, items, said)
    }

    pub fn parts(&self) -> Parts {
        let pk = self.keys.public_key().to_hex();
        let mut events: Vec<&Event> = self.recs.iter().flat_map(|r| r.older.iter().chain([&r.event])).chain(&self.deletions).collect();
        events.sort_by_key(|e| (e.kind.as_u16(), e.tags.identifier().unwrap_or("").to_string(), e.created_at, e.id));
        let raw: String = events.iter().map(|e| e.as_json() + "\n").collect();
        let mut types: BTreeMap<&str, Vec<&Rec>> = BTreeMap::new();
        for r in &self.recs {
            types.entry(&r.ty).or_default().push(r);
        }
        let (mut by_type, mut said, mut texts, mut lists) = (serde_json::Map::new(), serde_json::Map::new(), vec![], vec![]);
        for (ty, recs) in &mut types {
            recs.sort_by_key(|r| r.d());
            let n = |s: &str| recs.iter().filter(|r| r.status == s).count();
            let mut items = None;
            if LISTS.iter().any(|(t, _)| t == ty) {
                let (text, entries, summary) = self.assemble(ty);
                items = Some(entries.len());
                said.insert((*ty).into(), summary);
                lists.push(format!("{}:{text}", json!(ty)));
            }
            by_type.insert((*ty).into(), json!({"items": items, "records": recs.len(), "live": n("live"), "tombstoned": n("tombstoned"), "failed": n("failed"),
                "deleted_by_kind5": 0, "versions": recs.iter().map(|r| 1 + r.older.len()).sum::<usize>()}));
            texts.push(format!("{}:[{}]", json!(ty), recs.iter().map(|r| record_text(r)).collect::<Vec<_>>().join(",")));
        }
        let dels: Vec<Value> = self.deletions.iter().map(|e| json!({"event_id": e.id.to_hex(), "created_at": e.created_at.as_secs(), "targets": {"a": [], "e": []}})).collect();
        let records = format!(
            r#"{{"format":1,"exported_at":"2026-12-20T14:30:10Z","pubkey":"{pk}","lists":{{{}}},"types":{{{}}},"deletions":{},"failures":[]}}"#,
            lists.join(","),
            texts.join(","),
            Value::Array(dels)
        );
        let failed = self.recs.iter().filter(|r| r.status == "failed").count();
        let complete = said.values().all(|l| l["complete"] == true) && failed == 0;
        let manifest = json!({
            "format": 1, "exported_at": "2026-12-20T14:30:10Z",
            "app": {"name": "nomoxcel-utxo", "server_version": "0.1.0", "package_version": "0.2.4:0"},
            "pubkey": pk, "npub": "npub1synthetic", "complete": complete, "problems": [], "relays": [],
            "counts": {"by_type": by_type, "records": self.recs.len(), "raw_events": events.len(), "deletion_events": self.deletions.len(), "failures": failed},
            "lists": said, "types_not_found": [], "failures": [], "files": {"exported": 0, "missing": []}, "raw_whitespace_normalized": []
        });
        Parts { raw, records, manifest }
    }

    pub fn zip(&self) -> Vec<u8> {
        self.parts().zip()
    }
}

fn record_text(r: &Rec) -> String {
    let tags: Vec<&[String]> = r.event.tags.iter().map(|t| t.as_slice()).collect();
    let err = if r.status == "failed" { json!({"stage": "decrypt", "reason": "synthetic"}) } else { Value::Null };
    format!(
        r#"{{"d_tag":{},"kind":30078,"event_id":"{}","created_at":{},"status":"{}","data":{},"plaintext":null,"error":{err},"tags":{},"versions":{},"deleted_by":[]}}"#,
        json!(r.d()),
        r.event.id.to_hex(),
        r.event.created_at.as_secs(),
        r.status,
        r.data.as_deref().unwrap_or("null"),
        json!(tags),
        1 + r.older.len(),
    )
}

impl Parts {
    pub fn entries(&self) -> Vec<(String, Vec<u8>)> {
        vec![
            ("raw.jsonl".to_string(), self.raw.clone().into_bytes()),
            ("records.json".into(), self.records.clone().into_bytes()),
            ("manifest.json".into(), serde_json::to_vec_pretty(&self.manifest).unwrap()),
        ]
    }
    pub fn zip(&self) -> Vec<u8> {
        pack(&self.entries())
    }
}

pub fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0u32, |c, b| (0..8).fold(c ^ *b as u32, |c, _| if c & 1 == 1 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 }))
}

/// A STORE zip, as the exporter packs one; names are not checked, so bad ones can be made.
pub fn pack(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let (mut out, mut cd) = (vec![], vec![]);
    for (name, data) in entries {
        let (crc, len, at) = (crc32(data).to_le_bytes(), (data.len() as u32).to_le_bytes(), (out.len() as u32).to_le_bytes());
        let mut common = vec![20, 0, 0, 8, 0, 0, 0, 0, 0x21, 0]; // version, UTF-8 names, STORE, time, date
        common.extend(crc);
        common.extend(len);
        common.extend(len);
        common.extend((name.len() as u16).to_le_bytes());
        common.extend([0, 0]);
        out.extend(b"PK\x03\x04");
        out.extend(&common);
        out.extend(name.as_bytes());
        out.extend(data);
        cd.extend(b"PK\x01\x02\x14\x03");
        cd.extend(&common);
        cd.extend([0u8; 6]);
        cd.extend((0o100600u32 << 16).to_le_bytes());
        cd.extend(at);
        cd.extend(name.as_bytes());
    }
    let n = (entries.len() as u16).to_le_bytes();
    let (size, at) = ((cd.len() as u32).to_le_bytes(), (out.len() as u32).to_le_bytes());
    out.extend(cd);
    out.extend(b"PK\x05\x06\0\0\0\0");
    out.extend(n);
    out.extend(n);
    out.extend(size);
    out.extend(at);
    out.extend([0, 0]);
    out
}

// ---- Entries nobody writes any more, and ones the app doesn't show ----

/// The odd ones: everything SCHEMA §8.3 to §8.5 names that today's web app doesn't write itself.
/// Kept apart from `generated` so the two can go in one export.
pub fn odd(z: &mut ExportZipBuilder) {
    let t = |n: u64| format!("{:064x}", 0xdef0_0000_0000u64 + n);
    let add = |z: &mut ExportZipBuilder, ty: &str, more: Vec<String>| {
        // Into the last shard, or the one list.
        let part = z.recs.iter().filter(|r| r.ty == ty).map(|r| r.part).max().unwrap_or(Part::Whole);
        let mut all = z.recs.iter().find(|r| r.ty == ty && r.part == part).map(|r| r.entries.clone()).unwrap_or_default();
        all.extend(more);
        z.put(ty, part, "live", Some(ExportZipBuilder::payload(ty, &all, "")), all, T0 - 500);
    };
    let s = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    add(z, "wallets", s(&[
        r#"{"id":"old w","name":"Old wallet","created_at":"2020-05-06","archived_at":"2024-05-06T07:08:09.123Z","color":"blue"}"#,
        r#"{"id":"old-w2","name":"Bare"}"#,
        r#"{"id":"hidden-w","name":"Broken","created_at":"not a date"}"#,
        r#"{"name":"No id"}"#,
        r#"{"name":"No id"}"#,
    ]));
    add(z, "funds", s(&[r#"{"id":"old-f","name":"Old fund","deep":{"a":[1.10,{"b":0.1234567890123456789,"c":null}]},"created_at":null}"#, r#"["not","a","fund"]"#]));
    add(z, "savings_goals", s(&[r#"{"id":"old-g","name":"Goal","scope":"overall","fund_id":"gone","wallet_id":null,"target_unit":"usd","target_value":1e5}"#, r#"{"id":"bad-g","name":"Goal","scope":"overall"}"#]));
    add(z, "purchases", s(&[
        r#"{"id":"o-digits","exchange":"Exchange 1","purchase_date":"2019-01-02T23:30:00-05:00","btc_amount_sats":1000001,"btc_price_usd":12345.678901234567,"group_id":null,"reference_number":""}"#,
        r#"{"id":"o-whole","exchange":"Exchange 1","purchase_date":"2019-02-03T00:00:00.000Z","btc_amount_sats":200000,"btc_price_usd":1.0E4,"group_id":"o-g-whole","reference_number":"O-1"}"#,
        r#"{"id":"o-first","exchange":"Exchange 1","purchase_date":"2019-02-04","btc_amount_sats":300000,"btc_price_usd":3500,"group_id":"o-g-first"}"#,
        r#"{"id":"o-used","exchange":"Exchange 1","purchase_date":"2019-02-05","btc_amount_sats":400000,"btc_price_usd":3600.50,"group_id":"no-such-group","extra":"kept"}"#,
        r#"{"id":"o-listed","exchange":"Exchange 1","purchase_date":"2019-02-06","btc_amount_sats":500000,"btc_price_usd":3700,"group_id":"o-g-listed"}"#,
        r#"{"id":"o-zero","exchange":"Exchange 1","purchase_date":"2019-02-07","btc_amount_sats":0,"btc_price_usd":0,"group_id":null}"#,
        r#"{"id":"o-bad","exchange":"Exchange 1","purchase_date":"soon","btc_amount_sats":7,"btc_price_usd":1}"#,
        r#"{"id":"o-neg","exchange":"Exchange 1","purchase_date":"2019-02-07","btc_amount_sats":-7,"btc_price_usd":1}"#,
    ]));
    add(z, "purchase_groups", s(&[
        r#"{"id":"o-g-whole","name":"Whole","purchase_ids":["o-whole","o-zero","never"],"allocations":null,"created_at":"2020-01-01T00:00:00Z"}"#,
        r#"{"id":"o-g-first","name":"First","purchase_ids":[]}"#,
        r#"{"id":"o-g-listed","name":"Listed","purchase_ids":["o-listed"],"created_at":"2020-01-01"}"#,
        r#"{"id":"o-g-manual","name":"By hand","purchase_ids":[],"allocations":[{"purchase_id":null,"sats":70000,"fees_sats":null,"acquired_at":"2017-08-09T10:00:00Z","basis_usd_total":12.345,"is_fallback":true},{"purchase_id":"o-digits","sats":0,"fees_sats":0}],"created_at":"2020-01-01T00:00:00.000Z"}"#,
        r#"{"id":"o-g-digits","name":"Digits","purchase_ids":["o-digits"],"allocations":[{"purchase_id":"o-digits","sats":999999,"fees_sats":2,"is_fallback":true}],"created_at":"2020-01-01T00:00:00.000Z"}"#,
        r#"{"id":"o-g-unknown","name":"Unknown","purchase_ids":["never"],"allocations":[{"purchase_id":"never","sats":5}]}"#,
        r#"{"id":"o-g-shared","name":"Shared","purchase_ids":[],"allocations":[]}"#,
        r#"{"id":"o-g-twice","name":"Twice","purchase_ids":[]}"#,
        r#"{"id":"o-g-twice","name":"Twice","purchase_ids":[]}"#,
        r#"{"id":"o-g-bad","name":"Bad","purchase_ids":["a","a"]}"#,
    ]));
    let coin = |id: &str, txid: &str, sats: u64, more: &str| format!(r#"{{"id":"{id}","txid":"{txid}","vout":1,"amount_sats":{sats}{more}}}"#);
    add(z, "utxos", vec![
        coin(&format!("{}#1", t(1)), &t(1).to_uppercase(), 200000, r#","group_id":"o-g-whole","wallet_id":"old w","fund_id":"old-f","received_at":"2020-01-01T00:00:00.000Z","label":"","future":{"x":[1,2]}"#),
        coin("pending#1", "pending", 300000, r#","group_id":"o-g-first","wallet_id":"deleted-wallet""#),
        coin("listed", "", 250000, r#","group_id":"o-g-listed","wallet_id":"old-w2","fees_sats":300000"#),
        coin(&t(2), &t(2), 70000, r#","group_id":"o-g-manual","cost_basis_usd":999"#),
        coin(&t(3), &t(3), 999999, r#","group_id":"o-g-digits","fees_sats":2,"block_height":123456,"derivation_hint":"made up""#),
        coin(&t(4), &t(4), 12345, r#","cost_basis_usd":20000.55,"received_at":"2018-01-01T12:00:00Z","group_id":"""#),
        coin(&t(5), &t(5), 111, ""),
        // Sold long ago, and still in the list.
        coin("still-listed", &t(6), 400, r#","cost_basis_usd":1000"#),
        coin("no-group", &t(7), 5, r#","group_id":"never""#),
        coin("share-1", &t(8), 5, r#","group_id":"o-g-shared""#),
        coin("share-2", &t(9), 5, r#","group_id":"o-g-shared""#),
        coin("twice", &t(10), 5, ""),
        coin("twice", &t(11), 5, ""),
        r#"{"id":"half","amount_sats":5}"#.into(),
    ]);
    add(z, "spends", s(&[
        // Android's and Linux's old sales.
        r#"{"id":"o-s-old","utxo_ids":["still-listed","long-gone"],"total_sats":900,"sell_price_usd":7000,"exchange_vendor":"Exchange 2","spend_date":"2021-03-04T05:06:07Z"}"#,
        r#"{"id":"o-s-parts","utxo_ids":["long-gone-2","long-gone"],"utxo_disposals":[{"utxo_id":"long-gone-2","sats_disposed":50}],"total_sats":50,"sell_price_usd":7000.25,"exchange_vendor":"Exchange 2","source_snapshots":null,"memo":"two\nlines"}"#,
        r#"{"id":"o-s-lots","utxo_ids":["long-gone-3"],"utxo_disposals":[{"utxo_id":"long-gone-3","sats_disposed":60,"cost_basis_usd":0.05,"lots":[{"purchase_id":"o-listed","acquired_at":"2019-02-06","sats_disposed":40,"basis_usd":0.03,"is_fallback":false},{"purchase_id":"deleted-purchase","acquired_at":null,"sats_disposed":20,"basis_usd":0.02,"is_fallback":false}]}],"total_sats":60,"sell_price_usd":1,"exchange_vendor":"Exchange 2"}"#,
        r#"{"id":"o-s-bad","utxo_ids":["x"],"total_sats":1}"#,
    ]));
    let side = |id: &str, txid: &str, sats: u64, lots: &str, more: &str| {
        format!(r#"{{"utxo_id":"{id}","txid":"{txid}","vout":0,"amount_sats":{sats},"allocations":[{lots}],"wallet_id":"w-gone","wallet_name":"Gone","group_id":"g {id}"{more}}}"#)
    };
    let lot = |sats: u64, fees: u64| format!(r#"{{"purchase_id":null,"sats":{sats},"fees_sats":{fees},"acquired_at":"2018-01-01","basis_usd_total":5,"is_fallback":true}}"#);
    let from = |n: u64| side(&format!("from-{n}"), &t(20 + n), 1000, &lot(1000, 0), r#","group_snapshot":null,"label":"As it was""#);
    let transfer = |id: &str, from: &str, to: &str| {
        format!(r#"{{"id":"{id}","operation_id":"op {id}","status":"committed","revision":1,"transfer_date":"2022-01-01","network_fees_sats":10,"sources":[{from}],"destination":{to}}}"#)
    };
    add(z, "transfers", vec![
        // Its new coin was deleted in the app afterwards.
        transfer("o-t-gone", &from(1), &side("to-1", &t(31), 990, &lot(990, 10), "")),
        // The sats don't add up.
        transfer("o-t-bad", &from(2), &side("to-2", &t(32), 980, &lot(980, 10), "")),
    ]);
    z.single("future_type", r#"{"id":"what","n":1.50}"#);
    z.tombstone("another_future_type");
    z.delete_by_kind5();
    z.older("wallets");
}

// ---- A made-up history, as the web app would have kept it ----

/// A small repeatable source of numbers.
pub struct Rng(pub u64);
impl Rng {
    pub fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
    fn between(&mut self, a: u64, b: u64) -> u64 {
        a + self.below(b - a)
    }
    fn one_in(&mut self, n: u64) -> bool {
        self.below(n) == 0
    }
}

#[derive(Clone)]
struct Lot {
    /// Place among the purchases; `None` for a lot with a typed-in cost.
    purchase: Option<usize>,
    sats: u64,
    fees: u64,
    /// For a typed-in cost, in cents.
    cents: u64,
}

#[derive(Clone)]
struct Coin {
    id: String,
    txid: String,
    vout: u64,
    sats: u64,
    fees: u64,
    wallet: Option<usize>,
    fund: Option<usize>,
    group: String,
    lots: Vec<Lot>,
}

/// Dollars in parts of 1e-20: sats times a price to twelve decimals.
type Usd = u128;

/// What the generator knows its export to hold, figure by figure.
#[derive(Default, Debug, Clone, PartialEq)]
pub struct Figures {
    pub coins: u64,
    pub held: u64,
    pub fees: u64,
    pub spendable: u64,
    pub invested: Usd,
}

impl Figures {
    /// The dollars, to the cent.
    pub fn invested(&self) -> String {
        cents(self.invested)
    }
}

pub fn cents(v: Usd) -> String {
    let c = (v + 5 * 10u128.pow(17)) / 10u128.pow(18);
    format!("{}.{:02}", c / 100, c % 100)
}

#[derive(Default, Debug, Clone)]
pub struct Expect {
    /// Rows by table.
    pub rows: BTreeMap<&'static str, usize>,
    pub overall: Figures,
    pub by_wallet: Vec<Figures>,
    pub by_fund: Vec<Figures>,
    pub unassigned: u64,
    pub sold: u64,
    pub sold_basis: Usd,
    /// Every txid and every purchase reference, of coins held and gone.
    pub txids: Vec<String>,
    pub references: Vec<String>,
}

struct Old {
    r: Rng,
    /// (sats, price in 1e-12 dollars, date, reference, taken)
    purchases: Vec<(u64, u64, String, String, u64)>,
    in_group: BTreeMap<usize, String>,
    coins: Vec<Coin>,
    groups: Vec<(String, Vec<Lot>)>,
    spends: Vec<String>,
    transfers: Vec<String>,
    wallets: usize,
    funds: usize,
    e: Expect,
    n: u64,
}

/// A price as JSON has it: up to seventeen digits, no zeros at the end.
fn price_text(p: u64) -> String {
    let t = format!("{}.{:012}", p / 10u64.pow(12), p % 10u64.pow(12));
    t.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The web app's hash of a coin's id, in the name of the group a sale made.
fn web_hash(s: &str) -> String {
    let step = |start: u32, by: u32| s.encode_utf16().fold(start, |h, c| (h ^ c as u32).wrapping_mul(by));
    format!("{:08x}{:08x}", step(0x811c9dc5, 0x01000193), step(0x9e3779b9, 0x85ebca6b))
}

impl Old {
    fn day(&mut self) -> String {
        let (y, m, d) = (self.r.between(2015, 2026), self.r.between(1, 13), self.r.between(1, 29));
        format!("{y}-{m:02}-{d:02}")
    }
    fn txid(&mut self) -> String {
        self.n += 1;
        let t = format!("{:064x}", 0xabc0_0000_0000u64 + self.n);
        self.e.txids.push(t.clone());
        t
    }
    fn count(&mut self, table: &'static str, n: usize) {
        *self.e.rows.entry(table).or_default() += n;
    }

    fn cost(&self, l: &Lot, sats: u64) -> Usd {
        match l.purchase {
            Some(p) => sats as Usd * self.purchases[p].1 as Usd,
            None => l.cents as Usd * 10u128.pow(18) * sats as Usd / l.sats as Usd,
        }
    }

    fn lots_json(&self, lots: &[Lot]) -> String {
        let one = |l: &Lot| match l.purchase {
            Some(p) => format!(r#"{{"purchase_id":"p-{p}","sats":{},"fees_sats":{}}}"#, l.sats, l.fees),
            None => format!(r#"{{"purchase_id":null,"sats":{},"fees_sats":{},"acquired_at":"2016-03-04","basis_usd_total":{}.{:02},"is_fallback":true}}"#, l.sats, l.fees, l.cents / 100, l.cents % 100),
        };
        lots.iter().map(one).collect::<Vec<_>>().join(",")
    }
    fn ids_json(lots: &[Lot]) -> String {
        lots.iter().filter_map(|l| l.purchase).map(|p| format!(r#""p-{p}""#)).collect::<Vec<_>>().join(",")
    }
    fn group_json(&self, id: &str, lots: &[Lot]) -> String {
        format!(r#"{{"id":"{id}","name":"Assigned","purchase_ids":[{}],"allocations":[{}],"created_at":"2024-01-02T03:04:05.678Z"}}"#, Self::ids_json(lots), self.lots_json(lots))
    }
    fn place(c: &Coin) -> (String, String) {
        let of = |v: Option<usize>, k: &str| v.map_or("null".to_string(), |n| format!(r#""{k}-{n}""#));
        (of(c.wallet, "w"), of(c.fund, "f"))
    }
    fn coin_json(&self, c: &Coin, extra: &str) -> String {
        let (w, f) = Self::place(c);
        format!(
            r#"{{"id":"{}","txid":"{}","vout":{},"address":"made-up-address","amount_sats":{},"fees_sats":{},"wallet_id":{w},"fund_id":{f},"group_id":"{}","label":"Coin","received_at":"2024-02-03","block_height":null{extra}}}"#,
            c.id, c.txid, c.vout, c.sats, c.fees, c.group
        )
    }

    /// Buys, and turns most of what was bought into coins of one to three lots.
    fn assign(&mut self) {
        let mut lots = vec![];
        for _ in 0..self.r.between(1, 4) {
            let p = self.purchases.len();
            let (sats, price, day) = (self.r.between(20_000, 90_000_000), self.r.between(300 * 10u64.pow(12), 90_000 * 10u64.pow(12)), self.day());
            let reference = format!("REF-{p}");
            self.e.references.push(reference.clone());
            let gross = if self.r.one_in(4) { sats - self.r.below(5_000) } else { sats };
            let fee = self.r.below(900);
            lots.push(Lot { purchase: Some(p), sats: gross - fee, fees: fee, cents: 0 });
            self.purchases.push((sats, price, day, reference, gross));
        }
        if self.r.one_in(9) {
            lots.push(Lot { purchase: None, sats: self.r.between(1_000, 900_000), fees: 0, cents: self.r.between(1, 90_000) });
        }
        let txid = self.txid();
        let vout = self.r.below(5);
        self.n += 1;
        let c = Coin {
            id: format!("{txid}#{vout}"),
            txid,
            vout,
            sats: lots.iter().map(|l| l.sats).sum(),
            fees: lots.iter().map(|l| l.fees).sum(),
            wallet: Some(self.r.below(self.wallets as u64 + 1) as usize).filter(|w| *w < self.wallets),
            fund: Some(self.r.below(self.funds as u64 + 1) as usize).filter(|f| *f < self.funds),
            group: format!("group-{}", self.n),
            lots,
        };
        self.coins.push(c);
    }

    /// Sells one or two coins, whole or in part.
    fn sell(&mut self) {
        let (n, day) = (self.spends.len(), self.day());
        let (mut ids, mut disposals, mut snapshots, mut total, mut position) = (vec![], vec![], vec![], 0, 0);
        for _ in 0..self.r.between(1, 3) {
            let at = self.r.below(self.coins.len() as u64) as usize;
            if ids.contains(&self.coins[at].id) {
                continue;
            }
            let mut c = self.coins[at].clone();
            let old = c.clone();
            let all = self.r.one_in(2);
            let (mut sold, mut kept, mut lots) = (vec![], vec![], vec![]);
            for l in &old.lots {
                // Some of every lot, or all of it.
                let take = if all { l.sats } else { self.r.between(1, l.sats) };
                let part = |sats: u64, fees: u64, cents: u64| Lot { purchase: l.purchase, sats, fees, cents };
                let fee = l.fees * take / l.sats;
                let cost = l.cents * take / l.sats;
                sold.push(part(take, fee, cost));
                if take < l.sats {
                    kept.push(part(l.sats - take, l.fees - fee, l.cents - cost));
                }
                let usd = self.cost(l, take);
                self.e.sold_basis += usd / 10u128.pow(8) * 10u128.pow(8);
                let (id, date) = l.purchase.map_or(("null".to_string(), "2016-03-04".to_string()), |p| (format!(r#""p-{p}""#), self.purchases[p].2.clone()));
                lots.push((take, usd, format!(r#"{{"purchase_id":{id},"acquired_at":"{date}","sats_disposed":{take},"basis_usd":{},"is_fallback":{}}}"#, usd_text(usd), l.purchase.is_none())));
                position += 1;
            }
            let took: u64 = lots.iter().map(|l| l.0).sum();
            // To twelve decimals each, so the parts and the whole agree.
            let basis: Usd = lots.iter().map(|l| l.1 / 10u128.pow(8)).sum();
            total += took;
            disposals.push(format!(
                r#"{{"utxo_id":"{}","sats_disposed":{took},"cost_basis_usd":{},"lots":[{}]}}"#,
                old.id,
                usd_text(basis * 10u128.pow(8)),
                lots.iter().map(|l| l.2.as_str()).collect::<Vec<_>>().join(",")
            ));
            snapshots.push(format!(r#"{{"utxo":{},"group_snapshot":{}}}"#, self.coin_json(&old, ""), self.group_json(&old.group, &old.lots)));
            ids.push(old.id.clone());
            let made = format!("spend-{n}:disposed:{}", web_hash(&old.id));
            self.groups.push((made, sold));
            if kept.is_empty() {
                self.coins.remove(at);
                self.count("utxos", 1);
            } else {
                c.sats -= took;
                c.fees = kept.iter().map(|l| l.fees).sum();
                c.lots = kept;
                self.coins[at] = c;
            }
            if self.coins.len() < 3 {
                break;
            }
        }
        self.e.sold += total;
        self.count("spends", 1);
        self.count("spend_inputs", ids.len());
        self.count("spend_lots", position);
        self.spends.push(format!(
            r#"{{"id":"spend-{n}","operation_id":"op-spend-{n}","status":"committed","revision":1,"utxo_ids":{},"utxo_disposals":[{}],"source_snapshots":[{}],"total_sats":{total},"sell_price_usd":61234.5,"exchange_vendor":"Exchange 9","spend_date":"{day}","sale_fees_usd":1.25,"reference_number":"SALE-{n}","memo":null}}"#,
            json!(ids),
            disposals.join(","),
            snapshots.join(",")
        ));
    }

    /// Moves one or more coins into one, with change half of the time.
    fn send(&mut self, most: u64) {
        let (n, day) = (self.transfers.len(), self.day());
        let mut from = vec![];
        for _ in 0..self.r.between(1, most + 1) {
            if self.coins.len() > 3 || from.is_empty() {
                from.push(self.coins.remove(self.r.below(self.coins.len() as u64) as usize));
            }
        }
        // One lot for each purchase, as the web app merges them.
        let mut pool: Vec<Lot> = vec![];
        for l in from.iter().flat_map(|c| &c.lots) {
            match pool.iter_mut().find(|p| p.purchase.is_some() && p.purchase == l.purchase) {
                Some(p) => p.sats += l.sats,
                None => pool.push(Lot { fees: 0, ..l.clone() }),
            }
        }
        let total: u64 = pool.iter().map(|l| l.sats).sum();
        let fee = self.r.between(1, 900).min(pool[0].sats - 1);
        // What every coin's fees took from a purchase is no longer written down anywhere.
        for l in from.iter().flat_map(|c| &c.lots) {
            if let Some(p) = l.purchase {
                self.purchases[p].4 -= l.fees;
            }
        }
        pool[0].sats -= fee;
        pool[0].fees = fee;
        let change = if self.r.one_in(2) { (total - fee) / 3 } else { 0 };
        let (mut to, mut back, mut left) = (vec![], vec![], change);
        for l in pool.into_iter().rev() {
            let take = left.min(l.sats);
            let keep = l.sats - take;
            left -= take;
            let (fee_back, cost_back) = (if keep == 0 { l.fees } else { 0 }, l.cents * take / l.sats);
            if take > 0 {
                back.push(Lot { purchase: l.purchase, sats: take, fees: fee_back, cents: cost_back });
            }
            if keep > 0 {
                to.push(Lot { purchase: l.purchase, sats: keep, fees: l.fees - fee_back, cents: l.cents - cost_back });
            }
        }
        let txid = self.txid();
        let mut made = vec![];
        for (role, vout, lots) in [("destination", 0, to), ("change", 1, back)] {
            if lots.is_empty() {
                continue;
            }
            made.push(Coin {
                id: format!("{txid}#{vout}"),
                txid: txid.clone(),
                vout,
                sats: lots.iter().map(|l| l.sats).sum(),
                fees: lots.iter().map(|l| l.fees).sum(),
                wallet: if role == "change" { from[0].wallet } else { Some(self.r.below(self.wallets as u64) as usize) },
                fund: from[0].fund,
                group: format!("group-op-{n}{}", if role == "change" { "-change" } else { "" }),
                lots,
            });
        }
        let side = |c: &Coin, more: &str| {
            let (w, f) = Self::place(c);
            let name = c.wallet.map_or("null".into(), |n| format!(r#""Wallet {n}""#));
            format!(
                r#"{{"utxo_id":"{}","txid":"{}","vout":{},"address":"made-up-address","wallet_id":{w},"wallet_name":{name},"fund_id":{f},"amount_sats":{},"group_id":"{}","label":"Coin","allocations":[{}]{more}}}"#,
                c.id, c.txid, c.vout, c.sats, c.group, self.lots_json(&c.lots)
            )
        };
        let sources: Vec<String> =
            from.iter().map(|c| side(c, &format!(r#","received_at":"2024-02-03","cost_basis_usd":null,"group_snapshot":{}"#, self.group_json(&c.group, &c.lots)))).collect();
        let text = format!(
            r#"{{"id":"transfer-{n}","operation_id":"op-{n}","status":"committed","revision":2,"transfer_date":"{day}","label":"Move","network_fees_sats":{fee},"sources":[{}],"destination":{},"change":{}}}"#,
            sources.join(","),
            side(&made[0], ""),
            made.get(1).map_or("null".into(), |c| side(c, ""))
        );
        self.transfers.push(text);
        self.count("transfers", 1);
        self.count("transfer_inputs", from.len());
        self.count("transfer_outputs", made.len());
        self.count("utxos", from.len());
        self.coins.extend(made);
    }
}

fn usd_text(v: Usd) -> String {
    let v = v / 10u128.pow(8);
    let t = format!("{}.{:012}", v / 10u128.pow(12), v % 10u128.pow(12));
    t.trim_end_matches('0').trim_end_matches('.').to_string()
}

pub struct Size {
    pub coins: usize,
    pub sales: usize,
    pub transfers: usize,
}

/// A household's worth of everything the web app writes today, and what it should turn into.
pub fn generated(keys: &Keys, seed: u64, size: &Size) -> (ExportZipBuilder, Expect) {
    let mut o = Old {
        r: Rng(seed),
        purchases: vec![],
        in_group: BTreeMap::new(),
        coins: vec![],
        groups: vec![],
        spends: vec![],
        transfers: vec![],
        wallets: 5,
        funds: 3,
        e: Expect::default(),
        n: 0,
    };
    for _ in 0..size.coins {
        o.assign();
    }
    // A coin moved, then sold; and sales and moves in any order.
    let (mut s, mut t) = (0, 0);
    while s < size.sales || t < size.transfers {
        if t < size.transfers && (s >= size.sales || o.r.one_in(3)) {
            o.send(3);
            t += 1;
        } else {
            o.sell();
            s += 1;
        }
    }
    for c in o.coins.clone() {
        o.groups.push((c.group.clone(), c.lots.clone()));
        for l in &c.lots {
            if let Some(p) = l.purchase {
                o.in_group.insert(p, c.group.clone());
            }
        }
    }

    let mut z = ExportZipBuilder::new(keys);
    z.list("wallets", (0..o.wallets).map(|i| format!(r#"{{"id":"w-{i}","name":"Wallet {i}","created_at":"2023-01-0{}T00:00:00.000Z","archived_at":null}}"#, i + 1)));
    z.list("funds", (0..o.funds).map(|i| format!(r#"{{"id":"f-{i}","name":"Fund {i}"}}"#)));
    z.list("savings_goals", [
        r#"{"id":"g-0","name":"All","scope":"overall","fund_id":null,"wallet_id":null,"target_unit":"btc","target_value":1.5,"created_at":"2024-01-01T00:00:00.000Z"}"#,
        r#"{"id":"g-1","name":"One","scope":"wallet","fund_id":null,"wallet_id":"w-1","target_unit":"usd","target_value":100000,"created_at":"2024-01-01T00:00:00.000Z"}"#,
    ]);
    z.shards("purchases", o.purchases.iter().enumerate().map(|(i, (sats, price, day, reference, _))| {
        let group = o.in_group.get(&i).map_or("null".into(), |g| format!(r#""{g}""#));
        format!(r#"{{"id":"p-{i}","exchange":"Exchange {}","purchase_date":"{day}","btc_amount_sats":{sats},"btc_price_usd":{},"group_id":{group},"reference_number":"{reference}"}}"#, i % 4, price_text(*price))
    }));
    z.list("purchase_groups", o.groups.iter().map(|(id, lots)| o.group_json(id, lots)));
    z.shards("utxos", o.coins.iter().map(|c| o.coin_json(c, "")));
    z.shards("spends", o.spends.clone());
    z.list("transfers", o.transfers.clone());
    z.single("settings", r#"{"v":1,"relays":["made-up"],"theme":"dark"}"#);
    z.single("tax_profile", r#"{"v":1,"updated_at":"2026-01-01T00:00:00.000Z","filing_status":"single","taxable_ordinary_income_usd":1000.5,"state":"MD","tax_rules_year":2025,"state_cap_gains_rate_pct":5.75,"apply_md_cap_gains_surtax":true}"#);

    let of = |pick: &dyn Fn(&Coin) -> bool| {
        let mut f = Figures::default();
        for c in o.coins.iter().filter(|c| pick(c)) {
            f.coins += 1;
            f.held += c.sats;
            f.fees += c.fees;
            f.spendable += c.sats.saturating_sub(c.fees);
            f.invested += c.lots.iter().map(|l| o.cost(l, l.sats)).sum::<Usd>();
        }
        f
    };
    let mut e = o.e.clone();
    e.overall = of(&|_| true);
    e.by_wallet = (0..o.wallets).map(|w| of(&|c| c.wallet == Some(w))).collect();
    e.by_fund = (0..o.funds).map(|f| of(&|c| c.fund == Some(f))).collect();
    let mut used: BTreeMap<usize, u64> = BTreeMap::new();
    for l in o.groups.iter().flat_map(|g| &g.1) {
        if let Some(p) = l.purchase {
            *used.entry(p).or_default() += l.sats + l.fees;
        }
    }
    e.unassigned = o.purchases.iter().enumerate().map(|(i, p)| p.0 - used.get(&i).copied().unwrap_or(0)).sum();
    for (t, n) in [
        ("wallets", o.wallets),
        ("funds", o.funds),
        ("savings_goals", 2),
        ("tax_profiles", 1),
        ("purchases", o.purchases.len()),
        ("purchase_groups", o.groups.len()),
        ("allocations", o.groups.iter().map(|g| g.1.len()).sum()),
        ("utxos", o.coins.len()),
    ] {
        *e.rows.entry(t).or_default() += n;
    }
    (z, e)
}
