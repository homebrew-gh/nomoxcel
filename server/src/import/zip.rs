//! Reading an export zip (SCHEMA §8.1). Strict on purpose: the exporter writes one plain shape, so
//! anything else is refused whole, before the database is touched. The reasons are fixed words, for
//! the log and the command line. The zip reader is FiatLife's.

use std::collections::{BTreeMap, HashMap, HashSet};

use nostr::{Event, JsonUtil};
use serde_json::{json, Map, Value};

use super::json::{self, J};

const PREFIX: &str = "io.nomoxcel.utxo.";
const KIND: u16 = 30078;
/// The types that are lists.
pub const LISTS: &[&str] = &["wallets", "funds", "purchases", "purchase_groups", "utxos", "spends", "transfers", "savings_goals"];
pub const SINGLES: &[&str] = &["tax_profile", "settings"];

pub struct Export {
    pub sha256: String,
    pub pubkey: String,
    pub exported_at: String,
    pub complete: bool,
    /// By type; every type of `LISTS` is here, empty when the export has none.
    pub lists: BTreeMap<&'static str, List>,
    /// The records that aren't lists, whatever their type.
    pub singles: Vec<Rec>,
}

#[derive(Default)]
pub struct List {
    pub items: Vec<Item>,
    /// d tags that should exist and weren't found, or couldn't be read.
    pub missing: Vec<String>,
    /// Entries of an older copy the export left out because a shard has the same id.
    pub superseded: usize,
}

pub struct Item {
    pub data: J,
    pub event_id: String,
    /// When that event was signed, in Unix seconds.
    pub at: u64,
    pub role: Role,
    /// The payload's own `v`.
    pub v: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Role {
    List,
    Chunk,
    Shard,
}

#[derive(Clone)]
pub struct Rec {
    pub ty: String,
    pub d: String,
    pub event_id: String,
    pub at: u64,
    pub status: Status,
    pub data: J,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Status {
    Live,
    Tombstoned,
    Failed,
}

type Refused = &'static str;

fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The entries of a STORE-only zip whose parts fill it exactly, in order.
fn entries(zip: &[u8]) -> Result<Vec<(&str, &[u8])>, Refused> {
    const BAD: Refused = "layout";
    let le = |at: usize, n: usize| -> Result<usize, Refused> { Ok(zip.get(at..at + n).ok_or(BAD)?.iter().rev().fold(0, |a, b| a << 8 | *b as usize)) };
    let end = zip.len().checked_sub(22).ok_or(BAD)?;
    // No comment, one disk, so the end record is the last 22 bytes. All-ones values mean ZIP64.
    if le(end, 4)? != 0x0605_4b50 || le(end + 4, 4)? != 0 || le(end + 20, 2)? != 0 || le(end + 8, 2)? != le(end + 10, 2)? || le(end + 10, 2)? == 0xffff {
        return Err(BAD);
    }
    let (count, size, start) = (le(end + 10, 2)?, le(end + 12, 4)?, le(end + 16, 4)?);
    if start + size != end {
        return Err(BAD);
    }
    let (mut out, mut names, mut at, mut next) = (vec![], HashSet::new(), start, 0);
    for _ in 0..count {
        let (flags, method, crc, packed, len) = (le(at + 8, 2)?, le(at + 10, 2)?, le(at + 16, 4)?, le(at + 20, 4)?, le(at + 24, 4)?);
        let (nl, xl, cl, local) = (le(at + 28, 2)?, le(at + 30, 2)?, le(at + 32, 2)?, le(at + 42, 4)?);
        let name = zip.get(at + 46..at + 46 + nl).ok_or(BAD)?;
        // Bit 11 (UTF-8 names) is the only flag the exporter's entries may carry.
        if le(at, 4)? != 0x0201_4b50 || flags & !0x0800 != 0 || method != 0 || packed != len || xl != 0 || cl != 0 || local != next {
            return Err(BAD);
        }
        let same = le(local, 4)? == 0x0403_4b50
            && (le(local + 6, 2)?, le(local + 8, 2)?, le(local + 14, 4)?, le(local + 18, 4)?, le(local + 22, 4)?) == (flags, method, crc, packed, len)
            && (le(local + 26, 2)?, le(local + 28, 2)?) == (nl, 0)
            && zip.get(local + 30..local + 30 + nl) == Some(name);
        let data = zip.get(local + 30 + nl..local + 30 + nl + len).ok_or(BAD)?;
        if !same || crc32(data) as usize != crc {
            return Err(BAD);
        }
        let name = std::str::from_utf8(name).map_err(|_| "entry name")?;
        if !matches!(name, "raw.jsonl" | "records.json" | "manifest.json") || !names.insert(name) {
            return Err("entry name");
        }
        out.push((name, data));
        next = local + 30 + nl + len;
        at += 46 + nl;
    }
    if next != start || at != end {
        return Err(BAD);
    }
    Ok(out)
}

fn crc32(data: &[u8]) -> u32 {
    static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    let t = TABLE.get_or_init(|| std::array::from_fn(|i| (0..8).fold(i as u32, |c, _| if c & 1 == 1 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 })));
    !data.iter().fold(!0u32, |c, b| t[((c ^ *b as u32) & 0xff) as usize] ^ (c >> 8))
}

/// EXPORT_FORMAT's type of an address: the d tag without the prefix and any shard or chunk number.
fn type_of(d: &str) -> Option<&str> {
    let rest = d.strip_prefix(PREFIX)?;
    let number = |n: &str| n.parse::<u32>().is_ok_and(|v| v.to_string() == n);
    Some(match rest.rsplit_once('.') {
        Some((head, n)) if !head.is_empty() && number(n) => head.strip_suffix(".s").filter(|t| !t.is_empty()).unwrap_or(head),
        _ => rest,
    })
}

fn record(ty: &str, r: &J, events: &HashMap<String, Event>, pubkey: &str) -> Result<Rec, Refused> {
    const BAD: Refused = "records";
    let text = |k: &str| r.get(k).and_then(J::str).ok_or(BAD);
    let status = match text("status")? {
        "live" => Status::Live,
        "tombstoned" => Status::Tombstoned,
        "failed" => Status::Failed,
        _ => return Err(BAD),
    };
    let (d, event_id) = (text("d_tag")?.to_string(), text("event_id")?.to_string());
    let e = events.get(&event_id).ok_or("events")?;
    if e.pubkey.to_hex() != pubkey || e.kind.as_u16() != KIND || r.get("kind").and_then(J::int) != Some(KIND.into()) || e.tags.identifier() != Some(d.as_str()) {
        return Err("events");
    }
    if type_of(&d) != Some(ty) {
        return Err(BAD);
    }
    Ok(Rec { ty: ty.into(), d, event_id, at: e.created_at.as_secs(), status, data: r.get("data").cloned().unwrap_or(J::Null) })
}

fn texts(v: Option<&J>) -> Result<Vec<String>, Refused> {
    v.and_then(J::arr).ok_or("records")?.iter().map(|s| s.str().map(str::to_string).ok_or("records")).collect()
}

fn list(l: &J, recs: &[Rec]) -> Result<List, Refused> {
    const BAD: Refused = "records";
    let count = |v: &J, k: &str| v.get(k).and_then(J::int).and_then(|n| usize::try_from(n).ok()).ok_or(BAD);
    let items = l.get("items").and_then(J::arr).ok_or(BAD)?;
    let mut out = List { items: Vec::with_capacity(items.len()), ..List::default() };
    let mut left = items.iter();
    for s in l.get("sources").and_then(J::arr).ok_or(BAD)? {
        let of = |k: &str| s.get(k).and_then(J::str);
        let rec = recs.iter().find(|r| Some(r.event_id.as_str()) == of("event_id") && Some(r.d.as_str()) == of("d_tag")).ok_or(BAD)?;
        let role = match of("role") {
            Some("list") => Role::List,
            Some("chunk") => Role::Chunk,
            Some("shard") => Role::Shard,
            _ => return Err(BAD),
        };
        let kept = count(s, "kept")?;
        if kept > count(s, "items")? {
            return Err("counts");
        }
        for _ in 0..kept {
            let data = left.next().ok_or("counts")?.clone();
            out.items.push(Item { data, event_id: rec.event_id.clone(), at: rec.at, role, v: rec.data.get("v").and_then(J::int) });
        }
    }
    if left.next().is_some() {
        return Err("counts");
    }
    out.missing = [texts(l.get("missing"))?, texts(l.get("failed"))?].concat();
    if (l.get("complete") == Some(&J::Bool(true))) != out.missing.is_empty() {
        return Err("counts");
    }
    out.superseded = l.get("superseded").and_then(J::arr).ok_or(BAD)?.len();
    Ok(out)
}

/// Read and check a whole export.
pub fn read(zip: &[u8]) -> Result<Export, Refused> {
    let mut parts: HashMap<&str, &[u8]> = entries(zip)?.into_iter().collect();
    let mut part = |n: &str| parts.remove(n).ok_or("missing part");
    let (raw, records, manifest) = (part("raw.jsonl")?, part("records.json")?, part("manifest.json")?);
    let doc = json::parse(records).ok_or("format")?;
    let manifest = json::parse(manifest).ok_or("format")?.value("", &mut Default::default());
    if doc.get("format").and_then(J::int) != Some(1) || manifest["format"] != 1 {
        return Err("format");
    }
    let pubkey = doc.get("pubkey").and_then(J::str).ok_or("format")?.to_string();
    if manifest["pubkey"] != pubkey.as_str() || !is_hash(&pubkey) {
        return Err("pubkey");
    }
    let exported_at = manifest["exported_at"].as_str().and_then(homebrew_server::clock::normalize_utc).ok_or("format")?;

    let mut events = HashMap::new();
    let mut lines = 0;
    for line in std::str::from_utf8(raw).map_err(|_| "events")?.lines() {
        let e = Event::from_json(line).ok().filter(|e| e.verify().is_ok()).ok_or("events")?;
        events.insert(e.id.to_hex(), e);
        lines += 1;
    }

    let (Some(J::Obj(types)), Some(J::Obj(lists))) = (doc.get("types"), doc.get("lists")) else { return Err("format") };
    let items_of = |ty: &str| lists.iter().find(|(t, _)| t == ty).map(|(_, l)| l.get("items").and_then(J::arr).map_or(0, <[J]>::len));
    // The counts first, as the file says them.
    let (mut counted, mut total) = (Map::new(), 0);
    for (ty, list) in types {
        // [records, live, tombstoned, failed, deleted_by_kind5, versions]
        let mut n = [0u64; 6];
        for r in list.arr().ok_or("format")? {
            let said = r.get("status").and_then(J::str).and_then(|s| ["live", "tombstoned", "failed"].iter().position(|k| *k == s)).ok_or("records")?;
            n[0] += 1;
            n[1 + said] += 1;
            n[4] += r.get("deleted_by").and_then(J::arr).is_some_and(|a| !a.is_empty()) as u64;
            n[5] += r.get("versions").and_then(J::int).and_then(|n| u64::try_from(n).ok()).ok_or("records")?;
        }
        total += n[0];
        let said = json!({"items": items_of(ty), "records": n[0], "live": n[1], "tombstoned": n[2], "failed": n[3], "deleted_by_kind5": n[4], "versions": n[5]});
        counted.insert(ty.clone(), said);
    }
    let counts = &manifest["counts"];
    if counts["by_type"] != Value::Object(counted) || counts["records"] != total || counts["raw_events"] != lines {
        return Err("counts");
    }

    let mut out = Export {
        sha256: homebrew_server::util::sha256_hex(zip),
        exported_at,
        complete: manifest["complete"] == true,
        lists: LISTS.iter().map(|t| (*t, List::default())).collect(),
        singles: vec![],
        pubkey,
    };
    let mut seen = HashSet::new();
    let mut read_lists = 0;
    for (ty, recs) in types {
        let recs = recs.arr().unwrap_or(&[]).iter().map(|r| record(ty, r, &events, &out.pubkey)).collect::<Result<Vec<_>, _>>()?;
        if !recs.iter().all(|r| seen.insert(r.d.clone())) {
            return Err("records");
        }
        match (LISTS.iter().find(|t| *t == ty), lists.iter().find(|(t, _)| t == ty)) {
            (Some(t), Some((_, l))) => {
                let said = &manifest["lists"][*t];
                if ["missing", "failed"].iter().any(|k| l.get(k).map(|v| v.value("", &mut Map::new())).as_ref() != said.get(k)) {
                    return Err("counts");
                }
                out.lists.insert(t, list(l, &recs)?);
                read_lists += 1;
            }
            (None, None) => out.singles.extend(recs),
            _ => return Err("records"),
        }
    }
    if read_lists != lists.len() {
        return Err("records");
    }
    out.singles.sort_by(|a, b| (&a.ty, &a.d).cmp(&(&b.ty, &b.d)));
    Ok(out)
}
