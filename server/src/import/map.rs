//! Turning the entries the app shows into rows (SCHEMA §8.4, §8.5). Nothing here touches the
//! database: what comes out is written, or not, by `mod.rs`.
//!
//! What a column can't say again goes into the row's extensions under [`NOTES`], so the entry can be
//! rebuilt from its rows (INVARIANTS N8): `was` holds a field as it was, `missing` names the ones the
//! entry didn't have, and `exact` spells numbers a float can't hold.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use homebrew_server::records::ImportRow;
use homebrew_server::util::{has_controls, new_id, sha256_hex};
use serde_json::{json, Map, Value};

use super::json::J;
use super::shown::{is_null, sats, text, truthy};
use super::zip::Export;
use crate::exact::Exact;
use crate::lots::SATS_PER_BTC;
use crate::types::{is_txid, MAX_SATS};

pub const NOTES: &str = "org.nomoxcel.import";
/// Lists of the report that say what needs a look (SCHEMA §8.6).
pub const LOOKS: &[&str] = &[
    "problems",
    "not_shown",
    "dangling_refs",
    "groups_without_allocations",
    "purchases_used_elsewhere",
    "spent_but_still_listed",
    "accepted_missing",
    "kept_times",
    "unknown_fields",
    "changed_since_import",
];
const SHORT: usize = 200;
const LONG: usize = 20_000;

pub type Looks = BTreeMap<&'static str, Vec<Value>>;

/// What this run does with one entry.
#[derive(Clone)]
pub struct Fate {
    pub outcome: &'static str,
    /// Its key in `import_items`.
    pub key: String,
    /// The main row, new or old: (record type, id).
    pub row: Option<(&'static str, String)>,
}

pub fn record_type(ty: &str) -> &'static str {
    match ty {
        "wallets" => "wallet",
        "funds" => "fund",
        "purchases" => "purchase",
        "purchase_groups" => "purchase_group",
        "utxos" => "utxo",
        "spends" => "spend",
        "transfers" => "transfer",
        "savings_goals" => "savings_goal",
        _ => "tax_profile",
    }
}

/// How the report names an entry: by type and place, because an old id can hold a txid.
pub fn name(ty: &str, i: usize) -> String {
    format!("{ty} #{}", i + 1)
}

/// `2026-12-20T14:30:10.000Z` for a Unix time.
pub fn utc(secs: u64) -> String {
    // Howard Hinnant's `civil_from_days`.
    let (days, s) = ((secs / 86_400) as i64 + 719_468, secs % 86_400);
    let (era, doe) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z", s / 3_600, s / 60 % 60, s % 60)
}

/// A time as the server stores it, when the text says one exactly.
fn stamp(s: &str) -> Option<String> {
    homebrew_server::clock::normalize_utc(s).or_else(|| homebrew_server::clock::normalize_utc(&format!("{s}T00:00:00Z")).filter(|_| s.len() == 10))
}

pub fn is_day(s: &str) -> bool {
    s.len() == 10 && homebrew_server::clock::normalize_utc(&format!("{s}T00:00:00Z")).is_some()
}
/// The day a text names: ISO, or typed with slashes or without zeros, which is what the current app's
/// forms take (`normalizePurchaseDateInput`). `None` for any other way, where day and month could swap.
pub fn day(s: &str) -> Option<String> {
    if let Some(d) = s.get(..10).filter(|d| is_day(d)) {
        return Some(d.into());
    }
    let typed = s.trim().replace('/', "-");
    let parts: Vec<&str> = typed.split('-').collect();
    let [y, m, d] = parts[..] else { return None };
    let fits = y.len() == 4 && [m, d].iter().all(|p| (1..=2).contains(&p.len())) && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()));
    Some(format!("{y}-{m:0>2}-{d:0>2}")).filter(|t| fits && is_day(t))
}

/// How a text is written, without what it says: `9` for each digit and `a` for each letter.
fn written_as(s: &str) -> String {
    s.chars().take(30).map(|c| if c.is_numeric() { '9' } else if c.is_alphabetic() { 'a' } else { c }).collect()
}

/// `external_id` for an entry, or a part of one.
fn external(ty: &str, old: &str, part: &str) -> String {
    let fits = !old.is_empty() && old.len() <= 150 && !old.chars().any(|c| c.is_whitespace() || c.is_control());
    let old = if fits { old.to_string() } else { sha256_hex(old.as_bytes()) };
    format!("nostr:{ty}:{old}{part}")
}

/// The web app's own hash of a coin's id, in the id of the group a sale made (`spendMath.ts`).
fn web_hash(s: &str) -> String {
    let (mut a, mut b) = (0x811c_9dc5u32, 0x9e37_79b9u32);
    for c in s.encode_utf16() {
        a = (a ^ u32::from(c)).wrapping_mul(0x0100_0193);
        b = (b ^ u32::from(c)).wrapping_mul(0x85eb_ca6b);
    }
    format!("{a:08x}{b:08x}")
}

/// Reads one object field by field, and remembers what the columns don't say.
struct Take<'a> {
    v: &'a J,
    seen: HashSet<&'static str>,
    pub body: Map<String, Value>,
    was: Vec<(String, J)>,
    missing: Vec<&'static str>,
    bad: Vec<&'static str>,
    dangling: Vec<&'static str>,
    times: Vec<&'static str>,
}

type Ids = HashMap<String, String>;

impl<'a> Take<'a> {
    fn new(v: &'a J) -> Self {
        Take { v, seen: HashSet::new(), body: Map::new(), was: vec![], missing: vec![], bad: vec![], dangling: vec![], times: vec![] }
    }
    fn put(&mut self, column: &str, v: impl Into<Value>) {
        self.body.insert(column.into(), v.into());
    }
    fn note(&mut self, k: &'static str) {
        if let Some(v) = self.v.get(k) {
            self.was.push((k.into(), v.clone()));
        }
    }
    /// The value, when there is one. A missing field is noted, and `null` is what an empty column says.
    fn raw(&mut self, k: &'static str) -> Option<&'a J> {
        self.seen.insert(k);
        match self.v.get(k) {
            None => {
                self.missing.push(k);
                None
            }
            Some(J::Null) => None,
            v => v,
        }
    }
    /// A field without a column.
    fn keep(&mut self, k: &'static str) {
        self.seen.insert(k);
        self.note(k);
    }
    /// The old id is the entry's key, unless it is empty.
    fn id(&mut self) {
        self.seen.insert("id");
        if truthy(self.v, "id").is_none() {
            self.note("id");
        }
    }
    /// Kept by the caller in another way.
    fn skip(&mut self, k: &'static str) {
        self.seen.insert(k);
    }
    fn str(&mut self, k: &'static str) -> Option<&'a str> {
        let v = self.raw(k)?;
        match v {
            J::Str(s) if s.is_empty() => {
                self.note(k);
                None
            }
            J::Str(s) => Some(s),
            _ => {
                self.bad.push(k);
                None
            }
        }
    }
    fn text(&mut self, k: &'static str, column: &str, max: usize) {
        if let Some(s) = self.str(k) {
            if s.chars().count() > max || has_controls(s, max > SHORT) {
                self.bad.push(k);
            } else {
                self.put(column, s);
            }
        }
    }
    /// Text the server needs: a blank one is refused there.
    fn required(&mut self, k: &'static str, column: &str) {
        self.text(k, column, SHORT);
        if self.body.get(column).and_then(Value::as_str).is_none_or(|s| s.trim().is_empty()) && !self.bad.contains(&k) {
            self.bad.push(k);
        }
    }
    /// T1: the same digits, as a decimal.
    fn usd(&mut self, k: &'static str, column: &str) {
        let Some(v) = self.raw(k) else { return };
        let plain = match v {
            J::Num(n) => Exact::plain(n).filter(|_| Exact::parse(n).is_some_and(|x| x >= Exact::zero())),
            _ => None,
        };
        match plain {
            Some(p) => self.put(column, p.trim_start_matches('-')),
            None => self.bad.push(k),
        }
    }
    fn int(&mut self, k: &'static str, column: &str, max: i64) {
        let Some(v) = self.raw(k) else { return };
        match v.int().filter(|n| (0..=max).contains(n)) {
            Some(n) => self.put(column, n),
            None => self.bad.push(k),
        }
    }
    /// T2.
    fn sats(&mut self, k: &'static str, column: &str) {
        self.int(k, column, MAX_SATS);
    }
    /// T3: the day the app shows, and the whole text when it says more.
    fn date(&mut self, k: &'static str, column: &str) {
        let Some(s) = self.str(k) else { return };
        let Some(d) = day(s) else {
            self.bad.push(k);
            return;
        };
        if s != d {
            self.note(k);
            // A longer text that isn't just midnight says more than the day.
            if s.starts_with(&d) && !stamp(s).is_some_and(|t| t.ends_with("T00:00:00.000Z")) {
                self.times.push(k);
            }
        }
        self.put(column, d);
    }
    /// A time in one of the record's own columns: what it says, unless that isn't a plain time.
    fn time(&mut self, k: &'static str) -> Option<String> {
        self.seen.insert(k);
        if self.v.get(k).is_none() {
            self.missing.push(k);
        }
        let t = text(self.v, k).and_then(stamp);
        if t.is_none() || t.as_deref() != text(self.v, k) {
            self.note(k);
        }
        t
    }
    /// T6: the new row's id, or nothing and a note.
    fn refer(&mut self, k: &'static str, column: &str, ids: &Ids) {
        let Some(s) = self.str(k) else { return };
        match ids.get(s) {
            Some(id) => self.put(column, id.as_str()),
            None => {
                self.note(k);
                self.dangling.push(k);
            }
        }
    }
    /// A yes or no the server works out itself.
    fn flag(&mut self, k: &'static str, column: &str, is: bool) {
        self.seen.insert(k);
        match self.v.get(k) {
            None => self.missing.push(k),
            Some(v) if *v == J::Bool(is) => {}
            _ => self.note(k),
        }
        self.put(column, is);
    }
    /// For a column that has a value even when the entry has none.
    fn or(&mut self, k: &'static str, column: &str, default: impl Into<Value>) {
        if !self.body.contains_key(column) {
            self.put(column, default);
            if self.v.get(k) == Some(&J::Null) {
                self.note(k);
            }
        }
    }
    fn unknown(&self) -> Vec<&'a (String, J)> {
        match self.v {
            J::Obj(o) => o.iter().filter(|(k, _)| !self.seen.contains(k.as_str())).collect(),
            _ => vec![],
        }
    }
}

/// A coin as a sale or transfer took it.
struct Use<'a> {
    ty: &'static str,
    entry: usize,
    n: usize,
    when: String,
    coin: &'a J,
    status: &'static str,
}

/// What a run writes beyond plain rows, and what has to be true first.
#[derive(Default)]
pub struct Plan {
    pub rows: Vec<ImportRow>,
    /// (table, row, snapshot).
    pub snapshots: Vec<(&'static str, String, Value)>,
    /// Coins a transfer made that were gone from the old app: kept for the transfer, deleted.
    pub deleted: Vec<String>,
    /// Coins imported earlier that a new sale or transfer used up: (coin, status, entry).
    pub used_up: Vec<(String, &'static str, String)>,
    /// Records of an earlier run that new ones build on: (type, id, entry).
    pub touches: Vec<(&'static str, String, String)>,
    pub looks: Looks,
    /// Old ids of coins that are still listed though an old sale used them.
    pub still_listed: BTreeSet<String>,
}

pub struct Mapper<'a> {
    e: &'a Export,
    fates: &'a BTreeMap<&'static str, Vec<Fate>>,
    /// Old id to live row, by type.
    ids: &'a BTreeMap<&'static str, Ids>,
    /// Old ids of coins imported earlier and deleted here since.
    gone: &'a HashSet<String>,
    purchases: HashMap<&'a str, &'a J>,
    wallet_names: HashMap<&'a str, &'a str>,
    /// Whether the app shows an entry.
    shown: &'a dyn Fn(&str, usize) -> bool,
    plan: Plan,
}

impl<'a> Mapper<'a> {
    pub fn new(e: &'a Export, fates: &'a BTreeMap<&'static str, Vec<Fate>>, ids: &'a BTreeMap<&'static str, Ids>, gone: &'a HashSet<String>, shown: &'a dyn Fn(&str, usize) -> bool) -> Self {
        let plan = Plan { looks: LOOKS.iter().map(|l| (*l, vec![])).collect(), ..Plan::default() };
        let mut m = Mapper { e, fates, ids, gone, purchases: HashMap::new(), wallet_names: HashMap::new(), shown, plan };
        m.purchases = m.entries("purchases").filter_map(|(_, v)| Some((text(v, "id")?, v))).collect();
        m.wallet_names = m.entries("wallets").filter_map(|(_, v)| Some((text(v, "id")?, text(v, "name")?))).collect();
        m
    }

    /// The entries of a list the app shows.
    fn entries(&self, ty: &'static str) -> impl Iterator<Item = (usize, &'a J)> + 'a {
        let (e, shown) = (self.e, self.shown);
        e.lists[ty].items.iter().enumerate().filter(move |(i, _)| shown(ty, *i)).map(|(i, item)| (i, &item.data))
    }
    /// Of those, the ones this run writes.
    fn new_ones(&self, ty: &'static str) -> Vec<(usize, &'a J)> {
        self.entries(ty).filter(|(i, _)| self.fates[ty][*i].outcome == "written").collect()
    }
    fn row_id(&self, ty: &str, i: usize) -> String {
        self.fates[ty][i].row.as_ref().map(|r| r.1.clone()).unwrap_or_default()
    }

    fn look(&mut self, list: &'static str, entry: &str, more: Value) {
        let mut v = json!({"entry": entry});
        if let (Some(v), Some(m)) = (v.as_object_mut(), more.as_object()) {
            v.extend(m.clone());
        }
        let l = self.plan.looks.entry(list).or_default();
        if !l.contains(&v) {
            l.push(v);
        }
    }

    /// Reports what a part of an entry had, and hands back its body with the notes in it.
    fn close(&mut self, t: Take<'_>, entry: &str) -> Map<String, Value> {
        for (list, fields) in [("problems", &t.bad), ("dangling_refs", &t.dangling), ("kept_times", &t.times)] {
            for f in fields {
                let date = list == "problems" && (f.ends_with("_date") || *f == "received_at");
                match text(t.v, f).filter(|_| date) {
                    Some(s) => self.look(list, entry, json!({"field": f, "written_as": written_as(s)})),
                    None => self.look(list, entry, json!({"field": f})),
                }
            }
        }
        let unknown = t.unknown();
        for (k, _) in &unknown {
            // A field's name, unless it could be something else.
            let plain = k.len() <= 40 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            self.look("unknown_fields", entry, json!({"field": if plain { k } else { "?" }}));
        }
        let mut was = t.was;
        was.extend(unknown.into_iter().cloned());
        let (mut notes, mut exact) = (Map::new(), Map::new());
        if !was.is_empty() {
            notes.insert("was".into(), J::Obj(was).value("", &mut exact));
        }
        if !t.missing.is_empty() {
            notes.insert("missing".into(), json!(t.missing));
        }
        if !exact.is_empty() {
            notes.insert("exact".into(), Value::Object(exact));
        }
        let mut body = t.body;
        if !notes.is_empty() {
            body.insert(NOTES.into(), Value::Object(notes));
        }
        body
    }

    fn row(&mut self, rtype: &str, id: String, external_id: String, (created, updated): (&str, &str), mut body: Map<String, Value>) {
        if matches!(rtype, "wallet" | "fund" | "purchase" | "purchase_group" | "utxo" | "spend" | "transfer" | "savings_goal") {
            body.insert("visibility".into(), json!("household"));
        }
        self.plan.rows.push(ImportRow { rtype: rtype.into(), id, external_id, created_utc: created.into(), updated_utc: updated.into(), body });
    }
    /// The one row of an entry.
    fn main_row(&mut self, ty: &'static str, i: usize, created: Option<String>, body: Map<String, Value>) {
        let at = utc(self.e.lists[ty].items[i].at);
        let external_id = external(ty, &self.fates[ty][i].key, "");
        self.row(record_type(ty), self.row_id(ty, i), external_id, (created.as_deref().unwrap_or(&at), &at), body);
    }

    pub fn run(mut self) -> Plan {
        for ty in ["wallets", "funds", "purchases", "savings_goals"] {
            let mut seen = HashSet::new();
            for (i, v) in self.entries(ty) {
                // The app shows both, and nothing says which of them the others mean.
                if text(v, "id").is_some_and(|id| !id.is_empty() && !seen.insert(id)) {
                    self.look("problems", &name(ty, i), json!({"reason": "repeated_id"}));
                }
            }
        }
        self.plain();
        let lots = self.lots();
        self.purchase_rows(&lots);
        self.coins_and_history(&lots);
        self.tax_profile();
        self.plan
    }

    /// Wallets, funds and goals.
    fn plain(&mut self) {
        for (i, v) in self.new_ones("wallets") {
            let mut t = Take::new(v);
            t.id();
            t.required("name", "name");
            let created = t.time("created_at");
            let archived = truthy(v, "archived_at").is_some();
            let at = if is_null(v.get("archived_at")) { t.raw("archived_at").and(None) } else { t.time("archived_at") };
            t.put("is_archived", archived);
            if archived {
                t.put("archived_utc", at.unwrap_or_else(|| utc(self.e.lists["wallets"].items[i].at)));
            }
            let body = self.close(t, &name("wallets", i));
            self.main_row("wallets", i, created, body);
        }
        for (i, v) in self.new_ones("funds") {
            let mut t = Take::new(v);
            t.id();
            t.required("name", "name");
            let created = t.time("created_at");
            let body = self.close(t, &name("funds", i));
            self.main_row("funds", i, created, body);
        }
        for (i, v) in self.new_ones("savings_goals") {
            let mut t = Take::new(v);
            t.id();
            t.required("name", "name");
            t.required("scope", "scope");
            t.required("target_unit", "target_unit");
            t.usd("target_value", "target_value");
            for (k, scope, ty) in [("fund_id", "fund", "funds"), ("wallet_id", "wallet", "wallets")] {
                if text(v, "scope") == Some(scope) {
                    t.refer(k, k, &self.ids[ty]);
                    if !t.body.contains_key(k) {
                        // A goal for a fund or wallet has to name one.
                        t.bad.push(k);
                    }
                } else if t.raw(k).is_some() {
                    t.note(k);
                }
            }
            let created = t.time("created_at");
            let body = self.close(t, &name("savings_goals", i));
            self.main_row("savings_goals", i, created, body);
        }
    }

    /// The lots each shown group has in the app (`purchasesByGroupId`): places in its allocations, or
    /// whole purchases where it has none.
    fn lots(&self) -> BTreeMap<usize, Lots<'a>> {
        let mut out = BTreeMap::new();
        let mut first: HashMap<&str, &str> = HashMap::new();
        for (_, p) in self.entries("purchases") {
            if let (Some(g), Some(id)) = (truthy(p, "group_id"), text(p, "id")) {
                first.entry(g).or_insert(id);
            }
        }
        for (i, g) in self.entries("purchase_groups") {
            let listed = g.get("allocations").and_then(J::arr).unwrap_or(&[]);
            let whole = |id: &'a str| self.purchases.get(id).filter(|p| sats(p, "btc_amount_sats") > Some(0)).map(|_| id);
            let mut l = Lots::default();
            if listed.is_empty() {
                l.whole = g.get("purchase_ids").and_then(J::arr).unwrap_or(&[]).iter().filter_map(J::str).filter_map(whole).collect();
            } else {
                l.listed = (0..listed.len()).filter(|n| sats(&listed[*n], "sats") > Some(0)).collect();
            }
            if l.whole.is_empty() && l.listed.is_empty() {
                l.whole = text(g, "id").and_then(|g| first.get(g).copied()).and_then(whole).into_iter().collect();
                l.by_first_name = !l.whole.is_empty();
            }
            out.insert(i, l);
        }
        out
    }

    fn purchase_rows(&mut self, lots: &BTreeMap<usize, Lots<'a>>) {
        let mut in_a_lot: HashSet<&str> = HashSet::new();
        for (i, g) in self.entries("purchase_groups") {
            let l = &lots[&i];
            in_a_lot.extend(&l.whole);
            let listed = g.get("allocations").and_then(J::arr).unwrap_or(&[]);
            in_a_lot.extend(l.listed.iter().filter_map(|n| text(&listed[*n], "purchase_id")));
        }
        for (i, v) in self.new_ones("purchases") {
            let mut t = Take::new(v);
            t.id();
            t.required("exchange", "exchange");
            t.date("purchase_date", "purchase_date");
            t.sats("btc_amount_sats", "amount_sats");
            t.usd("btc_price_usd", "price_usd_per_btc");
            t.text("reference_number", "reference_number", SHORT);
            t.keep("group_id");
            // A purchase that says it belongs to a group no lot of which it is counts as used up.
            if truthy(v, "group_id").is_some() && text(v, "id").is_some_and(|id| !in_a_lot.contains(id)) {
                if let Some(n) = t.body.get("amount_sats").cloned() {
                    t.put("used_elsewhere_sats", n);
                    self.look("purchases_used_elsewhere", &name("purchases", i), json!({}));
                }
            }
            let body = self.close(t, &name("purchases", i));
            self.main_row("purchases", i, None, body);
        }
    }

    /// A row of an earlier run that this one builds on.
    fn touch(&mut self, ty: &'static str, old: &str, entry: &str) {
        match self.ids[ty].get(old) {
            Some(id) => self.plan.touches.push((record_type(ty), id.clone(), entry.into())),
            None => self.look("problems", entry, json!({"reason": "changed_since_import"})),
        }
    }

    fn group_rows(&mut self, lots: &BTreeMap<usize, Lots<'a>>, held: &HashSet<&str>, sold: &HashSet<String>) {
        for (i, g) in self.new_ones("purchase_groups") {
            let (entry, old, l) = (name("purchase_groups", i), text(g, "id").unwrap_or(""), &lots[&i]);
            let mut t = Take::new(g);
            t.id();
            t.required("name", "name");
            let created = t.time("created_at");
            if held.contains(old) && self.entries("utxos").any(|(n, u)| truthy(u, "group_id") == Some(old) && self.fates["utxos"][n].outcome != "written") {
                // New lots for a coin that is here already.
                self.look("problems", &entry, json!({"reason": "changed_since_import"}));
            }
            t.put("role", if held.contains(old) { "coin" } else if sold.contains(old) { "disposed" } else { "unlinked" });
            let listed = g.get("allocations").and_then(J::arr).unwrap_or(&[]);
            let of_lots: Vec<&str> = if l.whole.is_empty() { listed.iter().filter_map(|a| text(a, "purchase_id")).collect() } else { l.whole.clone() };
            t.skip("purchase_ids");
            if g.get("purchase_ids").and_then(J::arr).map(|a| a.iter().filter_map(J::str).collect::<Vec<_>>()) != Some(of_lots) {
                t.note("purchase_ids");
            }
            // The rows say what the allocations were, unless the app uses only some of them.
            let gone = t.raw("allocations").is_none();
            if gone && g.get("allocations").is_some() || !gone && (listed.is_empty() || l.listed.len() != listed.len()) {
                t.note("allocations");
            }
            if listed.is_empty() {
                let more = if l.by_first_name { json!({"by_first_purchase": true}) } else { json!({}) };
                self.look("groups_without_allocations", &entry, more);
            }
            let at = utc(self.e.lists["purchase_groups"].items[i].at);
            let created = created.unwrap_or_else(|| at.clone());
            let body = self.close(t, &entry);
            self.main_row("purchase_groups", i, Some(created.clone()), body);

            let id = self.row_id("purchase_groups", i);
            let mut parts = vec![];
            for p in &l.whole {
                self.touch("purchases", p, &entry);
                parts.push(json!({"purchase_id": self.ids["purchases"].get(*p), "sats": sats(self.purchases[p], "btc_amount_sats")}).as_object().cloned().unwrap_or_default());
            }
            for n in &l.listed {
                let mut t = Take::new(&listed[*n]);
                if let Some(p) = text(&listed[*n], "purchase_id") {
                    self.touch("purchases", p, &entry);
                }
                t.refer("purchase_id", "purchase_id", &self.ids["purchases"]);
                t.sats("sats", "sats");
                t.sats("fees_sats", "fees_sats");
                t.or("fees_sats", "fees_sats", 0);
                t.date("acquired_at", "acquired_date");
                t.usd("basis_usd_total", "basis_usd_total");
                t.flag("is_fallback", "is_fallback", text(&listed[*n], "purchase_id").is_none());
                parts.push(self.close(t, &entry));
            }
            for (n, mut body) in parts.into_iter().enumerate() {
                body.insert("purchase_group_id".into(), json!(id));
                body.insert("position".into(), json!(n));
                self.row("allocation", new_id(), external("purchase_groups", &self.fates["purchase_groups"][i].key, &format!("/lot/{}", n + 1)), (&created, &at), body);
            }
        }
    }

    /// A coin's columns, from the coin itself or from what a transfer kept of it.
    fn coin(&self, v: &'a J, status: &str) -> Take<'a> {
        let mut t = Take::new(v);
        if v.get("utxo_id").is_some() {
            // A transfer's.
            for k in ["utxo_id", "wallet_name", "allocations", "group_snapshot"] {
                t.skip(k);
            }
        } else {
            t.id();
        }
        t.put("status", status);
        // T4, T5.
        let txid = t.str("txid").unwrap_or("").trim().to_ascii_lowercase();
        if txid.is_empty() || txid == "pending" {
            t.skip("vout");
            if text(v, "txid") != Some("") {
                t.note("txid");
            }
            t.note("vout");
        } else if is_txid(&txid) {
            if text(v, "txid") != Some(&txid) {
                t.note("txid");
            }
            t.put("txid", txid);
            t.int("vout", "vout", u32::MAX.into());
        } else {
            t.bad.push("txid");
            t.skip("vout");
        }
        t.sats("amount_sats", "amount_sats");
        t.sats("fees_sats", "fees_sats");
        t.refer("wallet_id", "wallet_id", &self.ids["wallets"]);
        t.refer("fund_id", "fund_id", &self.ids["funds"]);
        t.text("label", "label", SHORT);
        t.text("address", "address", SHORT);
        t.date("received_at", "received_date");
        t.int("block_height", "block_height", 1_000_000_000);
        t.text("derivation_hint", "derivation_hint", SHORT);
        t.usd("cost_basis_usd", "cost_basis_usd_per_btc");
        t
    }

    /// Lots as a snapshot has them, and whether every purchase in them is here.
    fn portrait_lots(&self, lots: &[J]) -> (Vec<Value>, bool) {
        let mut whole = true;
        let list = lots.iter().filter_map(|a| {
            let n = sats(a, "sats").filter(|n| *n > 0)?;
            let number = |v: &J, k: &str| v.get(k).and_then(|v| if let J::Num(n) = v { Exact::parse(n) } else { None }).unwrap_or_else(Exact::zero);
            let (id, acquired, basis) = match text(a, "purchase_id") {
                Some(p) => match (self.ids["purchases"].get(p), self.purchases.get(p)) {
                    (Some(id), Some(p)) => (Some(id), text(p, "purchase_date"), number(p, "btc_price_usd").share(n, SATS_PER_BTC)),
                    _ => {
                        whole = false;
                        (None, None, Exact::zero())
                    }
                },
                None => (None, text(a, "acquired_at"), number(a, "basis_usd_total")),
            };
            Some(json!({"purchase_id": id, "acquired_date": acquired.and_then(day), "sats": n, "fees_sats": sats(a, "fees_sats").unwrap_or(0), "basis_usd": basis.stored()}))
        });
        (list.collect(), whole)
    }

    /// A coin just before a sale or transfer, in the shape `ops.rs` keeps and undoes. Without `after`
    /// it is history only.
    fn snapshot(&self, coin: &'a J, row: Option<&str>, group: Option<&J>, lots: &[J], wallet: Option<&str>, after: Value, was: J) -> Value {
        const FIELDS: &[&str] = &[
            "status", "txid", "vout", "amount_sats", "fees_sats", "wallet_id", "fund_id", "purchase_group_id", "label", "address", "received_date", "block_height",
            "derivation_hint", "cost_basis_usd_per_btc",
        ];
        let t = self.coin(coin, "held");
        let mut utxo: Map<String, Value> = FIELDS.iter().map(|k| (k.to_string(), t.body.get(*k).cloned().unwrap_or(Value::Null))).collect();
        utxo.insert("id".into(), json!(row));
        let (list, whole) = self.portrait_lots(lots);
        let mut s = json!({"utxo": utxo, "wallet_name": wallet, "lots": list, "was": was.text()});
        if let Some(g) = group {
            s["group"] = json!({"name": text(g, "name")});
        }
        if whole && t.bad.is_empty() && row.is_some() {
            s["after"] = after;
        }
        s
    }

    fn coins_and_history(&mut self, lots: &BTreeMap<usize, Lots<'a>>) {
        let listed: HashMap<&'a str, (usize, &'a J)> = self.entries("utxos").filter_map(|(i, v)| Some((text(v, "id")?, (i, v)))).collect();
        let (spends, transfers) = (self.new_ones("spends"), self.new_ones("transfers"));

        // The coins each new sale and transfer used up, and the last one for each.
        let mut last: BTreeMap<&'a str, Use<'a>> = BTreeMap::new();
        let mut used = |old: &'a str, u: Use<'a>| {
            if last.get(old).is_none_or(|l| l.when <= u.when) {
                last.insert(old, u);
            }
        };
        let mut old_sales: HashSet<&'a str> = HashSet::new();
        for (i, v) in &spends {
            if v.get("utxo_disposals").and_then(J::arr).is_none_or(<[J]>::is_empty) {
                old_sales.extend(v.get("utxo_ids").and_then(J::arr).unwrap_or(&[]).iter().filter_map(J::str));
            }
            for p in parts_of(v) {
                let (Some(coin), Some(d)) = (p.snapshot.and_then(|s| s.get("utxo")), p.disposal) else { continue };
                if sats(d, "sats_disposed") == sats(coin, "amount_sats") {
                    used(p.coin, Use { ty: "spends", entry: *i, n: p.n, when: text(v, "spend_date").and_then(day).unwrap_or_default(), coin, status: "spent" });
                }
            }
        }
        for (i, v) in &transfers {
            for (n, s) in v.get("sources").and_then(J::arr).unwrap_or(&[]).iter().enumerate() {
                if let Some(old) = text(s, "utxo_id") {
                    used(old, Use { ty: "transfers", entry: *i, n, when: text(v, "transfer_date").and_then(day).unwrap_or_default(), coin: s, status: "moved" });
                }
            }
        }

        // Every coin's row: the listed ones, then those only history knows.
        let mut rows: Ids = self.ids["utxos"].clone();
        let (mut held, mut sold): (HashSet<&'a str>, HashSet<String>) = Default::default();
        let mut outpoints = HashSet::new();
        for (i, v) in self.entries("utxos") {
            let (entry, old) = (name("utxos", i), text(v, "id").unwrap_or(""));
            let spent = old_sales.contains(old);
            if let Some(g) = truthy(v, "group_id") {
                if spent {
                    sold.insert(g.into());
                } else {
                    held.insert(g);
                }
            }
            if spent {
                self.look("spent_but_still_listed", &entry, json!({}));
                self.plan.still_listed.insert(old.into());
            }
            if self.fates["utxos"][i].outcome != "written" {
                if spent {
                    self.use_up(old, "spent", &entry);
                }
                continue;
            }
            let mut t = self.coin(v, if spent { "spent" } else { "held" });
            t.refer("group_id", "purchase_group_id", &self.ids["purchase_groups"]);
            if let Some(g) = truthy(v, "group_id") {
                self.touch("purchase_groups", g, &entry);
            }
            if let (Some(txid), false) = (t.body.get("txid").cloned(), spent) {
                if !outpoints.insert((txid.to_string(), t.body.get("vout").cloned().unwrap_or(Value::Null).to_string())) {
                    self.look("problems", &entry, json!({"reason": "same_outpoint"}));
                }
            }
            let body = self.close(t, &entry);
            self.main_row("utxos", i, None, body);
        }
        for (old, u) in &last {
            if listed.contains_key(old) {
                continue;
            }
            let entry = name(u.ty, u.entry);
            if rows.contains_key(*old) {
                self.use_up(old, u.status, &entry);
                continue;
            }
            if self.gone.contains(*old) {
                self.look("problems", &entry, json!({"reason": "changed_since_import"}));
                continue;
            }
            let id = self.history_coin(u.ty, u.entry, u.coin, u.status, &format!("/coin/{}", u.n + 1));
            rows.insert(old.to_string(), id);
        }
        // A coin a transfer made and nothing here has: deleted in the old app since.
        for (i, v) in &transfers {
            for role in ["destination", "change"] {
                let Some(o) = v.get(role).filter(|o| **o != J::Null) else { continue };
                let old = text(o, "utxo_id").unwrap_or("");
                if !rows.contains_key(old) {
                    let id = self.history_coin("transfers", *i, o, "held", &format!("/coin/{role}"));
                    self.look("dangling_refs", &name("transfers", *i), json!({"field": format!("{role}.utxo_id")}));
                    self.plan.deleted.push(id.clone());
                    rows.insert(old.into(), id);
                }
            }
        }

        for (i, v) in spends {
            self.spend(i, v, &rows, &listed, &mut sold);
        }
        for (i, v) in transfers {
            self.transfer(i, v, &rows);
        }
        self.group_rows(lots, &held, &sold);
    }

    /// A new sale or transfer took a coin an earlier run imported.
    fn use_up(&mut self, old: &str, status: &'static str, entry: &str) {
        self.touch("utxos", old, entry);
        if let Some(id) = self.ids["utxos"].get(old) {
            self.plan.used_up.push((id.clone(), status, entry.into()));
        }
    }

    /// The row of a coin only a sale or transfer still knows. Its notes are in that one's snapshot.
    fn history_coin(&mut self, ty: &'static str, i: usize, v: &'a J, status: &str, part: &str) -> String {
        let mut t = self.coin(v, status);
        t.was.clear();
        t.missing.clear();
        t.skip("group_id");
        let whole = t.unknown().iter().map(|(k, _)| k.clone()).collect::<Vec<_>>();
        let mut body = self.close(t, &name(ty, i));
        if !whole.is_empty() {
            body.remove(NOTES);
        }
        let item = &self.e.lists[ty].items[i];
        let (id, at) = (new_id(), utc(item.at));
        self.row("utxo", id.clone(), external(ty, &self.fates[ty][i].key, part), (&at, &at), body);
        id
    }

    fn spend(&mut self, i: usize, v: &'a J, rows: &Ids, listed: &HashMap<&'a str, (usize, &'a J)>, sold: &mut HashSet<String>) {
        let (entry, old, id) = (name("spends", i), text(v, "id").unwrap_or(""), self.row_id("spends", i));
        let mut t = Take::new(v);
        t.id();
        t.sats("total_sats", "total_sats");
        t.usd("sell_price_usd", "sell_price_usd_per_btc");
        t.required("exchange_vendor", "exchange_vendor");
        t.text("reference_number", "reference_number", SHORT);
        t.date("spend_date", "spend_date");
        t.usd("sale_fees_usd", "sale_fees_usd");
        t.text("memo", "memo", LONG);
        for k in ["operation_id", "status", "revision"] {
            t.keep(k);
        }
        t.skip("utxo_ids");
        for k in ["utxo_disposals", "source_snapshots"] {
            if t.raw(k).is_some_and(|l| l.arr().is_some_and(<[J]>::is_empty)) {
                t.note(k);
            }
        }
        let body = self.close(t, &entry);
        self.main_row("spends", i, None, body);

        let at = utc(self.e.lists["spends"].items[i].at);
        let mut position = 0;
        for p in parts_of(v) {
            let row = rows.get(p.coin).cloned();
            if row.is_none() {
                self.look("dangling_refs", &entry, json!({"field": "utxo_ids"}));
            }
            let earlier = |id: &String| self.fates["utxos"].iter().all(|f| f.row.as_ref().is_none_or(|r| r.1 != *id) || f.outcome != "written") && self.ids["utxos"].get(p.coin) == Some(id);
            let part_only = p.disposal.is_some_and(|d| sats(d, "sats_disposed") < p.snapshot.and_then(|s| s.get("utxo")).and_then(|u| sats(u, "amount_sats")));
            if part_only && row.as_ref().is_some_and(earlier) {
                // The coin here still has the sats this sale took.
                self.look("problems", &entry, json!({"reason": "changed_since_import"}));
            }
            let input = new_id();
            let nothing = J::Obj(vec![]);
            let mut t = Take::new(p.disposal.unwrap_or(&nothing));
            t.skip("utxo_id");
            if p.disposal.is_some() {
                t.sats("sats_disposed", "sats_disposed");
                t.usd("cost_basis_usd", "basis_usd");
                if t.raw("lots").is_some_and(|l| l.arr().is_some_and(<[J]>::is_empty)) {
                    t.note("lots");
                }
            }
            t.put("spend_id", id.as_str());
            t.put("position", p.n);
            t.put("utxo_id", json!(row));
            // The lots of the sale have a group of their own, or were the coin's when it is still listed.
            let made = format!("{old}:disposed:{}", web_hash(p.coin));
            let still = listed.get(p.coin).filter(|_| p.disposal.is_none()).and_then(|(_, c)| truthy(c, "group_id")).map(str::to_string);
            if let Some(g) = [Some(made), still].into_iter().flatten().find(|g| self.ids["purchase_groups"].contains_key(g)) {
                t.put("disposed_group_id", self.ids["purchase_groups"][&g].as_str());
                sold.insert(g);
            }
            let body = self.close(t, &entry);
            self.row("spend_input", input.clone(), external("spends", &self.fates["spends"][i].key, &format!("/input/{}", p.n + 1)), (&at, &at), body);

            let number = |n: Option<usize>| n.map_or(J::Null, |n| J::Num(n.to_string()));
            let was = J::Obj(vec![
                ("utxo_id".into(), J::Str(p.coin.into())),
                ("at".into(), J::Arr(p.at.into_iter().map(number).collect())),
                ("snapshot".into(), p.snapshot.cloned().unwrap_or(J::Null)),
            ]);
            let snapshot = match (p.snapshot, p.disposal) {
                (Some(s), Some(d)) => {
                    let coin = s.get("utxo").unwrap_or(&J::Null);
                    let group = s.get("group_snapshot").filter(|g| **g != J::Null);
                    let (had, went) = (sats(coin, "amount_sats").unwrap_or(0), sats(d, "sats_disposed").unwrap_or(0));
                    let after = if went == had { json!({"status": "spent", "amount_sats": had}) } else { json!({"status": "held", "amount_sats": had.saturating_sub(went)}) };
                    let lots = group.and_then(|g| g.get("allocations")).and_then(J::arr).unwrap_or(&[]);
                    let wallet = truthy(coin, "wallet_id").and_then(|w| self.wallet_names.get(w).copied());
                    self.snapshot(coin, row.as_deref(), group, lots, wallet, after, was)
                }
                _ => json!({"was": was.text()}),
            };
            self.plan.snapshots.push(("spend_inputs", input.clone(), snapshot));

            for l in p.disposal.and_then(|d| d.get("lots")).and_then(J::arr).unwrap_or(&[]) {
                let mut t = Take::new(l);
                t.refer("purchase_id", "purchase_id", &self.ids["purchases"]);
                t.date("acquired_at", "acquired_date");
                t.sats("sats_disposed", "sats");
                t.usd("basis_usd", "basis_usd");
                t.flag("is_fallback", "is_fallback", l.get("is_fallback") == Some(&J::Bool(true)));
                t.put("spend_id", id.as_str());
                t.put("spend_input_id", input.as_str());
                t.put("position", position);
                let body = self.close(t, &entry);
                position += 1;
                self.row("spend_lot", new_id(), external("spends", &self.fates["spends"][i].key, &format!("/lot/{position}")), (&at, &at), body);
            }
        }
    }

    fn transfer(&mut self, i: usize, v: &'a J, rows: &Ids) {
        let (entry, id) = (name("transfers", i), self.row_id("transfers", i));
        let mut t = Take::new(v);
        t.id();
        t.date("transfer_date", "transfer_date");
        t.text("label", "label", SHORT);
        t.sats("network_fees_sats", "network_fees_sats");
        for k in ["operation_id", "status", "revision"] {
            t.keep(k);
        }
        t.skip("sources");
        t.skip("destination");
        t.raw("change");
        let body = self.close(t, &entry);
        self.main_row("transfers", i, None, body);

        let at = utc(self.e.lists["transfers"].items[i].at);
        let sources = v.get("sources").and_then(J::arr).unwrap_or(&[]).iter().enumerate().map(|(n, s)| (s, "transfer_input", n, ""));
        let outputs = ["destination", "change"].into_iter().filter_map(|r| Some((v.get(r).filter(|o| **o != J::Null)?, "transfer_output", 0, r)));
        for (o, rtype, n, role) in sources.chain(outputs) {
            let mut t = Take::new(o);
            t.sats("amount_sats", "amount_sats");
            t.text("wallet_name", "wallet_name", SHORT);
            t.put("transfer_id", id.as_str());
            let row = rows.get(text(o, "utxo_id").unwrap_or("")).cloned();
            t.put("utxo_id", json!(row));
            let (table, part, status) = if rtype == "transfer_input" {
                t.put("position", n);
                ("transfer_inputs", format!("/input/{}", n + 1), "moved")
            } else {
                t.put("role", role);
                ("transfer_outputs", format!("/output/{role}"), "held")
            };
            for f in std::mem::take(&mut t.bad) {
                self.look("problems", &entry, json!({"field": f}));
            }
            let (row_id, body) = (new_id(), t.body);
            self.row(rtype, row_id.clone(), external("transfers", &self.fates["transfers"][i].key, &part), (&at, &at), body);
            let group = o.get("group_snapshot").filter(|g| **g != J::Null);
            let lots = o.get("allocations").and_then(J::arr).unwrap_or(&[]);
            let after = json!({"status": status, "amount_sats": sats(o, "amount_sats")});
            let snapshot = self.snapshot(o, row.as_deref(), group, lots, truthy(o, "wallet_name"), after, o.clone());
            self.plan.snapshots.push((table, row_id, snapshot));
        }
    }

    fn tax_profile(&mut self) {
        let e = self.e;
        for (r, f) in e.singles.iter().zip(&self.fates["singles"]) {
            let (Some((rtype @ "tax_profile", id)), "written") = (&f.row, f.outcome) else { continue };
            let v = &r.data;
            let mut t = Take::new(v);
            t.required("filing_status", "filing_status");
            t.usd("taxable_ordinary_income_usd", "taxable_ordinary_income_usd");
            t.int("tax_rules_year", "tax_rules_year", 2200);
            if t.body.get("tax_rules_year").and_then(Value::as_i64).is_none_or(|y| y < 2009) && !t.bad.contains(&"tax_rules_year") {
                t.bad.push("tax_rules_year");
            }
            // As `parseTaxProfile` tidies them.
            t.skip("state");
            let state = text(v, "state").unwrap_or("").trim().to_uppercase();
            if text(v, "state") != Some(&state) {
                t.note("state");
            }
            if state.is_empty() || state.chars().count() > SHORT || has_controls(&state, false) {
                t.bad.push("state");
            }
            for k in ["state_cap_gains_rate_pct", "local_cap_gains_rate_pct"] {
                let Some(n) = t.raw(k) else { continue };
                let rate = n.f64().map(|f| f.clamp(0.0, 100.0));
                if J::Num(rate.unwrap_or(-1.0).to_string()).canonical() != n.canonical() {
                    t.note(k);
                }
                if let Some(f) = rate {
                    t.put(k, f);
                }
            }
            for (k, max) in [("state_rate_label", SHORT), ("local_rate_label", SHORT), ("rate_notes", LONG)] {
                let Some(raw) = t.raw(k) else { continue };
                let tidy = raw.str().unwrap_or("").trim();
                if raw.str() != Some(tidy) || tidy.is_empty() {
                    t.note(k);
                }
                if tidy.chars().count() > max || has_controls(tidy, max > SHORT) {
                    t.bad.push(k);
                } else if !tidy.is_empty() {
                    t.put(k, tidy);
                }
            }
            let surtax = match v.get("apply_md_cap_gains_surtax") {
                Some(J::Bool(b)) => *b,
                _ => state == "MD",
            };
            t.flag("apply_md_cap_gains_surtax", "apply_md_cap_gains_surtax", surtax);
            t.put("state", state);
            t.keep("v");
            t.keep("updated_at");
            t.put("visibility", "private");
            let body = self.close(t, "tax_profile");
            let at = utc(r.at);
            self.row(rtype, id.clone(), external("tax_profile", &r.d, ""), (&at, &at), body);
        }
    }
}

/// A group's lots as the app counts them.
#[derive(Default)]
struct Lots<'a> {
    /// Places in its own allocations.
    listed: Vec<usize>,
    /// Purchases taken whole.
    whole: Vec<&'a str>,
    /// It names none itself; the first purchase naming it is its lot.
    by_first_name: bool,
}

/// One coin of a sale: where it stands in the sale's three lists, and what they say of it.
struct SpendPart<'a> {
    n: usize,
    coin: &'a str,
    at: [Option<usize>; 3],
    disposal: Option<&'a J>,
    snapshot: Option<&'a J>,
}

fn parts_of(v: &J) -> Vec<SpendPart<'_>> {
    let list = |k: &str| v.get(k).and_then(J::arr).unwrap_or(&[]);
    let mut out: Vec<SpendPart> = vec![];
    let mut place: HashMap<&str, usize> = HashMap::new();
    let ids = list("utxo_ids").iter().map(J::str);
    let disposals = list("utxo_disposals").iter().map(|d| text(d, "utxo_id"));
    let snapshots = list("source_snapshots").iter().map(|s| s.get("utxo").and_then(|u| text(u, "id")));
    for (which, coins) in [ids.collect::<Vec<_>>(), disposals.collect(), snapshots.collect()].into_iter().enumerate() {
        for (i, coin) in coins.into_iter().enumerate() {
            let Some(coin) = coin else { continue };
            let n = *place.entry(coin).or_insert_with(|| {
                out.push(SpendPart { n: out.len(), coin, at: [None; 3], disposal: None, snapshot: None });
                out.len() - 1
            });
            out[n].at[which] = Some(i);
            match which {
                1 => out[n].disposal = Some(&list("utxo_disposals")[i]),
                2 => out[n].snapshot = Some(&list("source_snapshots")[i]),
                _ => {}
            }
        }
    }
    out
}

/// Whether an entry is a sale or transfer the old app hasn't finished.
pub fn unfinished(v: &J) -> bool {
    matches!(text(v, "status"), Some("intent" | "reversing")) && !is_null(v.get("status"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn hashes_as_the_web_app_does() {
        // From `deterministicId` in `spendMath.ts`.
        for (text, hash) in WEB_HASHES {
            assert_eq!(super::web_hash(text), *hash, "{text}");
        }
    }
    const WEB_HASHES: &[(&str, &str)] =
        &[("", "811c9dc59e3779b9"), ("made-up#0", "ad91fdb19be6777d"), ("pending#made-up-1", "56f5097435db6878"), ("é😀", "44cc4da167a191a5")];

    #[test]
    fn times_of_events() {
        assert_eq!(super::utc(1_797_777_010), "2026-12-20T14:30:10.000Z");
        assert_eq!(super::utc(951_782_399), "2000-02-28T23:59:59.000Z");
        assert_eq!(super::utc(951_782_400), "2000-02-29T00:00:00.000Z");
        assert_eq!(super::utc(0), "1970-01-01T00:00:00.000Z");
    }
}
