//! Which entries today's app shows: the checks of `appData.ts`, one by one, so that an entry it
//! hides can't change a total by coming back (SCHEMA §8.3). Like `web.rs`, this follows the web app,
//! oddities included.

use std::collections::{BTreeMap, HashMap, HashSet};

use super::json::J;
use super::zip::{Export, Item, Role};

/// The largest whole number JavaScript holds exactly.
const SAFE: f64 = 9_007_199_254_740_991.0;

/// Why the app hides an entry, or `None` when it shows it, by type and place in the list.
pub type Hidden = BTreeMap<&'static str, Vec<Option<&'static str>>>;

pub fn is_null(v: Option<&J>) -> bool {
    matches!(v, None | Some(J::Null))
}
pub fn text<'a>(v: &'a J, k: &str) -> Option<&'a str> {
    v.get(k).and_then(J::str)
}
/// JavaScript's `value || null` for text.
pub fn truthy<'a>(v: &'a J, k: &str) -> Option<&'a str> {
    text(v, k).filter(|s| !s.is_empty())
}
fn safe(v: Option<&J>) -> Option<u64> {
    v.and_then(J::f64).filter(|f| f.fract() == 0.0 && (0.0..=SAFE).contains(f)).map(|f| f as u64)
}
pub fn sats(v: &J, k: &str) -> Option<u64> {
    safe(v.get(k))
}
fn is_safe(v: &J, k: &str) -> bool {
    sats(v, k).is_some()
}
fn opt_safe(v: &J, k: &str) -> bool {
    is_null(v.get(k)) || is_safe(v, k)
}
fn is_amount(v: &J, k: &str) -> bool {
    v.get(k).and_then(J::f64).is_some_and(|f| f >= 0.0)
}
fn opt_amount(v: &J, k: &str) -> bool {
    is_null(v.get(k)) || is_amount(v, k)
}
fn is_text(v: &J, k: &str) -> bool {
    text(v, k).is_some()
}
fn opt_text(v: &J, k: &str) -> bool {
    is_null(v.get(k)) || is_text(v, k)
}
fn is_object(v: &J) -> bool {
    matches!(v, J::Obj(_))
}
fn only(v: &J, keys: &[&str]) -> bool {
    matches!(v, J::Obj(o) if o.iter().all(|(k, _)| keys.contains(&k.as_str())))
}
fn unique<T: std::hash::Hash + Eq>(it: impl IntoIterator<Item = T>) -> bool {
    let mut seen = HashSet::new();
    it.into_iter().all(|v| seen.insert(v))
}
fn sum(it: impl IntoIterator<Item = u64>) -> Option<u64> {
    it.into_iter().try_fold(0u64, |a, b| a.checked_add(b).filter(|n| *n as f64 <= SAFE))
}
fn list<'a>(v: &'a J, k: &str) -> &'a [J] {
    v.get(k).and_then(J::arr).unwrap_or(&[])
}
fn texts<'a>(v: &'a J, k: &str) -> Option<Vec<&'a str>> {
    v.get(k)?.arr()?.iter().map(J::str).collect()
}

/// Whether JavaScript's `Date.parse` takes a text. Its rules for anything but an ISO date are its
/// own, so a text that might pass counts as passing: then the entry is shown here too, and the run is
/// refused for the date rather than quietly leaving the entry out.
pub fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    if !b.iter().any(u8::is_ascii_digit) {
        return false;
    }
    let n = |r: std::ops::Range<usize>| s.get(r).filter(|t| t.bytes().all(|c| c.is_ascii_digit())).and_then(|t| t.parse::<u32>().ok());
    let (Some(_), Some(month), Some(day)) = (n(0..4), n(5..7), n(8..10)) else { return true };
    if b[4] != b'-' || b[7] != b'-' {
        return true;
    }
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    match (b.get(10), n(11..13)) {
        (Some(b'T'), Some(hour)) => hour <= 24,
        _ => true,
    }
}
fn date(v: &J, k: &str) -> bool {
    text(v, k).is_some_and(is_date)
}
fn opt_date(v: &J, k: &str) -> bool {
    is_null(v.get(k)) || date(v, k)
}

fn purchase(v: &J) -> bool {
    is_text(v, "id") && is_text(v, "exchange") && date(v, "purchase_date") && is_safe(v, "btc_amount_sats") && is_amount(v, "btc_price_usd")
}
fn utxo(v: &J) -> bool {
    is_text(v, "id") && is_text(v, "txid") && is_safe(v, "vout") && is_safe(v, "amount_sats")
}
fn wallet(v: &J) -> bool {
    is_text(v, "id") && is_text(v, "name") && opt_date(v, "created_at") && opt_date(v, "archived_at")
}
fn fund(v: &J) -> bool {
    is_text(v, "id") && is_text(v, "name")
}
fn goal(v: &J) -> bool {
    let id = |k: &str| matches!(v.get(k), Some(J::Null | J::Str(_)));
    is_text(v, "id")
        && is_text(v, "name")
        && matches!(text(v, "scope"), Some("overall" | "fund" | "wallet"))
        && id("fund_id")
        && id("wallet_id")
        && matches!(text(v, "target_unit"), Some("usd" | "btc"))
        && matches!(v.get("target_value"), Some(J::Num(n)) if n.parse::<f64>().is_ok_and(|f| f > 0.0))
}
fn group(v: &J) -> bool {
    is_text(v, "id")
        && is_text(v, "name")
        && texts(v, "purchase_ids").is_some_and(unique)
        && (is_null(v.get("allocations")) || v.get("allocations").and_then(J::arr).is_some_and(|a| a.iter().all(allocation)))
}
fn allocation(v: &J) -> bool {
    let bought = match v.get("purchase_id") {
        Some(J::Null) => false,
        Some(J::Str(_)) => true,
        _ => return false,
    };
    only(v, &["purchase_id", "sats", "fees_sats", "acquired_at", "basis_usd_total", "is_fallback"])
        && is_safe(v, "sats")
        && opt_safe(v, "fees_sats")
        && opt_amount(v, "basis_usd_total")
        && opt_date(v, "acquired_at")
        && (bought || (v.get("is_fallback") == Some(&J::Bool(true)) && date(v, "acquired_at") && is_amount(v, "basis_usd_total")))
}
fn lot_sats(v: &J) -> Option<u64> {
    sum(list(v, "allocations").iter().map(|a| sats(a, "sats").unwrap_or(0)))
}

fn snapshot_group(v: &J) -> bool {
    let (Some(ids), Some(lots)) = (texts(v, "purchase_ids"), v.get("allocations").and_then(J::arr)) else { return false };
    let bought: Vec<&str> = lots.iter().filter_map(|a| text(a, "purchase_id")).collect();
    only(v, &["id", "name", "purchase_ids", "allocations", "created_at"])
        && truthy(v, "id").is_some()
        && is_text(v, "name")
        && ids.iter().all(|i| !i.is_empty())
        && unique(&ids)
        && lots.iter().all(allocation)
        && date(v, "created_at")
        && unique(&bought)
        && bought.len() == ids.len()
        && bought.iter().all(|b| ids.contains(b))
}

fn disposal(v: &J) -> bool {
    let lot = |l: &J| {
        is_object(l)
            && matches!(l.get("purchase_id"), Some(J::Null | J::Str(_)))
            && (l.get("acquired_at") == Some(&J::Null) || date(l, "acquired_at"))
            && sats(l, "sats_disposed").is_some_and(|n| n > 0)
            && is_amount(l, "basis_usd")
            && matches!(l.get("is_fallback"), Some(J::Bool(_)))
    };
    is_text(v, "utxo_id")
        && sats(v, "sats_disposed").is_some_and(|n| n > 0)
        && opt_amount(v, "cost_basis_usd")
        && (is_null(v.get("lots"))
            || v.get("lots").and_then(J::arr).is_some_and(|l| l.iter().all(lot) && l.iter().filter_map(|l| sats(l, "sats_disposed")).sum::<u64>() == sats(v, "sats_disposed").unwrap_or(0)))
}
fn source_snapshot(v: &J) -> bool {
    let (Some(coin), Some(g)) = (v.get("utxo"), v.get("group_snapshot")) else { return false };
    if !only(v, &["utxo", "group_snapshot"]) || !utxo(coin) {
        return false;
    }
    if *g == J::Null {
        return is_null(coin.get("group_id"));
    }
    snapshot_group(g) && text(g, "id") == text(coin, "group_id")
}
fn sorted<'a>(it: impl IntoIterator<Item = Option<&'a str>>) -> Vec<Option<&'a str>> {
    let mut v: Vec<_> = it.into_iter().collect();
    v.sort();
    v
}
fn spend(v: &J) -> bool {
    let Some(ids) = texts(v, "utxo_ids") else { return false };
    let array = |k: &str| v.get(k).and_then(J::arr);
    let known_status = matches!(text(v, "status"), Some("intent" | "committed"));
    let revised = sats(v, "revision").is_some_and(|n| n > 0);
    let disposals = is_null(v.get("utxo_disposals"))
        || array("utxo_disposals").is_some_and(|d| {
            d.iter().all(disposal) && unique(d.iter().map(|r| text(r, "utxo_id"))) && sum(d.iter().filter_map(|r| sats(r, "sats_disposed"))) == sats(v, "total_sats")
        });
    let coin_id = |s: &'_ J| s.get("utxo").and_then(|u| text(u, "id")).map(str::to_string);
    let snapshots = is_null(v.get("source_snapshots")) || array("source_snapshots").is_some_and(|s| s.iter().all(source_snapshot) && unique(s.iter().map(coin_id)));
    // Old sales have none of the four; new ones have them all, about the same coins.
    let old = v.get("operation_id").is_none() && v.get("status").is_none() && v.get("revision").is_none() && is_null(v.get("source_snapshots"));
    let new = || {
        let (Some(d), Some(s)) = (array("utxo_disposals"), array("source_snapshots")) else { return false };
        let want = sorted(ids.iter().map(|i| Some(*i)));
        truthy(v, "operation_id").is_some()
            && known_status
            && revised
            && s.len() == ids.len()
            && want == sorted(d.iter().map(|r| text(r, "utxo_id")))
            && want == sorted(s.iter().map(|r| r.get("utxo").and_then(|u| text(u, "id"))))
            && d.iter().all(|r| !list(r, "lots").is_empty())
    };
    is_text(v, "id")
        && (v.get("operation_id").is_none() || truthy(v, "operation_id").is_some())
        && (v.get("status").is_none() || known_status)
        && (v.get("revision").is_none() || revised)
        && unique(&ids)
        && is_safe(v, "total_sats")
        && is_amount(v, "sell_price_usd")
        && is_text(v, "exchange_vendor")
        && disposals
        && snapshots
        && (old || new())
}

const SIDE: &[&str] = &["utxo_id", "txid", "vout", "address", "wallet_id", "wallet_name", "fund_id", "amount_sats", "group_id", "label", "allocations"];
const SOURCE: &[&str] = &[
    "utxo_id", "txid", "vout", "address", "wallet_id", "wallet_name", "amount_sats", "group_id", "cost_basis_usd", "received_at", "fund_id", "label", "allocations",
    "group_snapshot",
];
fn side(v: &J) -> bool {
    is_text(v, "utxo_id")
        && is_text(v, "txid")
        && is_safe(v, "vout")
        && opt_text(v, "wallet_id")
        && opt_text(v, "wallet_name")
        && is_safe(v, "amount_sats")
        && v.get("allocations").and_then(J::arr).is_some_and(|a| a.iter().all(allocation))
}
/// The lots of a group, in one order and spelling.
fn normal(lots: &[J]) -> Vec<String> {
    let mut v: Vec<String> = lots
        .iter()
        .map(|a| {
            let number = |k: &str| a.get(k).and_then(J::f64);
            let bought = text(a, "purchase_id");
            let fallback = a.get("is_fallback").filter(|v| **v != J::Null).cloned().unwrap_or(J::Bool(bought.is_none()));
            format!("{bought:?} {:?} {:?} {:?} {:?} {fallback:?}", number("sats"), number("fees_sats").unwrap_or(0.0), text(a, "acquired_at"), number("basis_usd_total"))
        })
        .collect();
    v.sort();
    v
}
fn source(v: &J) -> bool {
    let snapshot = match v.get("group_snapshot") {
        None | Some(J::Null) => true,
        Some(g) => {
            snapshot_group(g) && text(g, "id") == text(v, "group_id") && lot_sats(g) == sats(v, "amount_sats") && normal(list(g, "allocations")) == normal(list(v, "allocations"))
        }
    };
    only(v, SOURCE) && side(v) && snapshot && lot_sats(v) == sats(v, "amount_sats")
}
fn output(v: &J) -> bool {
    only(v, SIDE) && side(v) && is_text(v, "group_id")
}
fn transfer(v: &J) -> bool {
    const KEYS: &[&str] = &["id", "operation_id", "status", "revision", "transfer_date", "label", "network_fees_sats", "sources", "destination", "change"];
    let (sources, change) = (list(v, "sources"), v.get("change").filter(|c| **c != J::Null));
    let Some(to) = v.get("destination") else { return false };
    let shape = only(v, KEYS)
        && truthy(v, "id").is_some()
        && truthy(v, "operation_id").is_some()
        && matches!(text(v, "status"), Some("intent" | "committed" | "reversing"))
        && sats(v, "revision").is_some_and(|n| n > 0)
        && date(v, "transfer_date")
        && is_safe(v, "network_fees_sats")
        && !sources.is_empty()
        && sources.iter().all(source)
        && unique(sources.iter().map(|s| text(s, "utxo_id")))
        && unique(sources.iter().filter_map(|s| truthy(s, "group_id")))
        && output(to)
        && change.is_none_or(|c| output(c) && text(c, "utxo_id") != text(to, "utxo_id") && text(c, "group_id") != text(to, "group_id"));
    let outputs: Vec<&J> = [Some(to), change].into_iter().flatten().collect();
    let fees = outputs.iter().flat_map(|o| list(o, "allocations")).map(|a| sats(a, "fees_sats").unwrap_or(0));
    shape
        && outputs.iter().all(|o| lot_sats(o) == sats(o, "amount_sats"))
        && sum(fees) == sats(v, "network_fees_sats")
        && sum(outputs.iter().map(|o| sats(o, "amount_sats").unwrap_or(0)).chain(sats(v, "network_fees_sats"))) == sum(sources.iter().filter_map(|s| sats(s, "amount_sats")))
}

pub fn tax_profile(v: &J) -> bool {
    matches!(text(v, "filing_status"), Some("single" | "married_joint"))
        && matches!(v.get("taxable_ordinary_income_usd"), Some(J::Num(_)))
        && is_text(v, "state")
        && matches!(v.get("tax_rules_year"), Some(J::Num(_)))
}

fn key(v: &J, k: &str) -> Option<String> {
    text(v, k).map(str::to_string)
}

/// Hides every shown entry having a key that another shown entry has too.
fn no_repeats(items: &[Item], hidden: &mut [Option<&'static str>], keys: impl Fn(&J) -> Vec<String>) {
    let all: Vec<Vec<String>> = items.iter().zip(hidden.iter()).map(|(i, h)| if h.is_none() { keys(&i.data) } else { vec![] }).collect();
    let mut n: HashMap<&str, usize> = HashMap::new();
    all.iter().flatten().for_each(|k| *n.entry(k).or_default() += 1);
    for (h, ks) in hidden.iter_mut().zip(&all) {
        if ks.iter().any(|k| n[k.as_str()] > 1) {
            *h = Some("repeated_id");
        }
    }
}

pub fn hidden(e: &Export) -> Hidden {
    let guard = |ty: &'static str, check: fn(&J) -> bool| -> Vec<Option<&'static str>> {
        let one = |i: &Item| {
            // The parts of a list the app reads, and the versions it knows.
            let read = match i.role {
                Role::List => true,
                Role::Chunk => ty == "purchases",
                Role::Shard => ["purchases", "utxos", "spends"].contains(&ty),
            };
            if !read {
                Some("not_read")
            } else if ["purchase_groups", "transfers"].contains(&ty) && i.v != Some(2) {
                Some("unknown_version")
            } else {
                (!check(&i.data)).then_some("broken")
            }
        };
        e.lists[ty].items.iter().map(one).collect()
    };
    let purchases = guard("purchases", purchase);
    let id = |v: &J| key(v, "id").map(|k| format!("id {k}"));

    let mut groups = guard("purchase_groups", group);
    let items = &e.lists["purchase_groups"].items;
    no_repeats(items, &mut groups, |v| id(v).into_iter().collect());
    let bought: HashSet<&str> = e.lists["purchases"].items.iter().zip(&purchases).filter(|(_, h)| h.is_none()).filter_map(|(i, _)| text(&i.data, "id")).collect();
    for (i, h) in items.iter().zip(&mut groups) {
        if h.is_none() && list(&i.data, "allocations").iter().filter_map(|a| text(a, "purchase_id")).any(|p| !bought.contains(p)) {
            *h = Some("unknown_purchase");
        }
    }

    let mut utxos = guard("utxos", utxo);
    let known: HashSet<&str> = items.iter().zip(&groups).filter(|(_, h)| h.is_none()).filter_map(|(i, _)| text(&i.data, "id")).collect();
    let items = &e.lists["utxos"].items;
    no_repeats(items, &mut utxos, |v| id(v).into_iter().collect());
    // `!utxo.group_id`: any other falsy value is no group either.
    let of = |v: &J| -> Option<Option<String>> {
        match v.get("group_id") {
            None | Some(J::Null | J::Bool(false)) => None,
            Some(J::Str(s)) if s.is_empty() => None,
            Some(J::Num(n)) if n.parse() == Ok(0.0) => None,
            Some(v) => Some(v.str().map(str::to_string)),
        }
    };
    let mut holders: HashMap<String, usize> = HashMap::new();
    for (i, h) in items.iter().zip(&mut utxos) {
        match of(&i.data) {
            Some(g) if h.is_none() => match g.filter(|g| known.contains(g.as_str())) {
                Some(g) => *holders.entry(g).or_default() += 1,
                None => *h = Some("unknown_group"),
            },
            _ => {}
        }
    }
    for (i, h) in items.iter().zip(&mut utxos) {
        if h.is_none() && truthy(&i.data, "group_id").is_some_and(|g| holders[g] > 1) {
            *h = Some("shared_group");
        }
    }

    let mut spends = guard("spends", spend);
    no_repeats(&e.lists["spends"].items, &mut spends, |v| id(v).into_iter().chain(key(v, "operation_id").map(|k| format!("op {k}"))).collect());
    let mut transfers = guard("transfers", transfer);
    no_repeats(&e.lists["transfers"].items, &mut transfers, |v| {
        let outputs = [v.get("destination"), v.get("change")].into_iter().flatten();
        let of = outputs.flat_map(|o| [key(o, "utxo_id").map(|k| format!("coin {k}")), key(o, "group_id").map(|k| format!("group {k}"))]);
        [id(v), key(v, "operation_id").map(|k| format!("op {k}"))].into_iter().chain(of).flatten().collect()
    });

    BTreeMap::from([
        ("wallets", guard("wallets", wallet)),
        ("funds", guard("funds", fund)),
        ("savings_goals", guard("savings_goals", goal)),
        ("purchases", purchases),
        ("purchase_groups", groups),
        ("utxos", utxos),
        ("spends", spends),
        ("transfers", transfers),
    ])
}

#[cfg(test)]
mod tests {
    #[test]
    fn dates_as_javascript_has_them() {
        for s in ["2024-01-02", "2024-02-30", "2024-01-02T03:04:05Z", "2024-01-02T03:04:05.123456Z", "2024-01-02T24:00:00Z", "2024-01-02T03:04:05+05:30", "2024", "2024-05", "01/02/2024", "foo 2020", " 2024-01-02"] {
            assert!(super::is_date(s), "{s:?}");
        }
        for s in ["", " ", "not a date", "pending", "2024-13-01", "2024-00-10", "2024-01-32", "2024-01-02T25:00:00Z"] {
            assert!(!super::is_date(s), "{s:?}");
        }
    }
}
