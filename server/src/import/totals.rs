//! The totals check (SCHEMA §8.7): what today's Summary tab says of the zip, next to what the rows
//! just written say, figure by figure.

use std::collections::{BTreeSet, HashMap};

use rusqlite::types::Value as SqlValue;
use rusqlite::Transaction;
use serde_json::{json, Map, Value};

use homebrew_server::accounts::Household;
use homebrew_server::auth::Caller;
use homebrew_server::{ApiResult, State};

use super::json::J;
use super::shown::{sats, text, truthy};
use super::zip::Export;
use crate::coins;
use crate::exact::Exact;
use crate::lots::Coin;
use crate::summary::{totals, Totals};
use crate::types::{dollars, sats_of, visible_rows};
use crate::web::{Allocation, Filter, Group, Number, Portfolio, Purchase, Summary, Utxo};

fn number(v: &J, k: &str) -> Option<Number> {
    match v.get(k) {
        Some(J::Num(n)) => Number::new(n),
        _ => None,
    }
}

/// The export as the web app holds it.
fn portfolio(e: &Export, shown: &dyn Fn(&str, usize) -> bool, still_listed: &BTreeSet<String>) -> Portfolio {
    let own = |v: &J, k: &str| truthy(v, k).map(str::to_owned);
    let of = |ty: &'static str| e.lists[ty].items.iter().enumerate().filter(move |(i, _)| shown(ty, *i)).map(|(_, i)| &i.data);
    let allocation = |a: &J| Allocation {
        purchase_id: text(a, "purchase_id").map(str::to_owned),
        sats: sats(a, "sats").unwrap_or(0),
        fees_sats: sats(a, "fees_sats").unwrap_or(0),
        acquired_at: text(a, "acquired_at").map(str::to_owned),
        basis_usd_total: number(a, "basis_usd_total"),
        is_fallback: a.get("is_fallback") == Some(&J::Bool(true)),
    };
    Portfolio {
        purchases: of("purchases")
            .map(|p| Purchase {
                id: text(p, "id").unwrap_or("").into(),
                date: text(p, "purchase_date").unwrap_or("").into(),
                sats: sats(p, "btc_amount_sats").unwrap_or(0),
                price: number(p, "btc_price_usd").unwrap_or(Number { text: "0".into(), value: 0.0 }),
                group_id: own(p, "group_id"),
            })
            .collect(),
        groups: of("purchase_groups")
            .map(|g| Group {
                id: text(g, "id").unwrap_or("").into(),
                purchase_ids: g.get("purchase_ids").and_then(J::arr).unwrap_or(&[]).iter().filter_map(J::str).map(str::to_owned).collect(),
                allocations: g.get("allocations").and_then(J::arr).unwrap_or(&[]).iter().map(allocation).collect(),
                created_at: text(g, "created_at").map(str::to_owned),
            })
            .collect(),
        utxos: of("utxos")
            .filter(|u| text(u, "id").is_none_or(|id| !still_listed.contains(id)))
            .map(|u| Utxo {
                sats: sats(u, "amount_sats").unwrap_or(0),
                fees_sats: sats(u, "fees_sats").unwrap_or(0),
                wallet_id: own(u, "wallet_id"),
                fund_id: own(u, "fund_id"),
                group_id: own(u, "group_id"),
                received_at: own(u, "received_at"),
                cost_basis_usd: number(u, "cost_basis_usd"),
            })
            .collect(),
    }
}

/// A floating-point figure as exact as it is.
fn exact(f: f64) -> Option<Exact> {
    Exact::parse(&format!("{f:.12}"))
}

struct Comparison {
    differ: Vec<String>,
}

impl Comparison {
    fn whole(&mut self, at: &str, k: &str, zip: u64, rows: u64) -> (String, Value) {
        if zip != rows {
            self.differ.push(format!("{at}.{k}"));
        }
        (k.into(), json!({"zip": zip, "rows": rows}))
    }

    /// Dollars agree within a millionth; per BTC, as shown to the cent is enough.
    fn usd(&mut self, at: &str, k: &str, zip: f64, rows: &Exact, cent: bool) -> (String, Value) {
        let zip = exact(zip);
        let millionth = Exact::parse("0.000001").expect("a decimal");
        let agree = zip.as_ref().is_some_and(|z| (z.clone() - rows.clone()).abs() <= millionth || (cent && z.rounded(2) == rows.rounded(2)));
        if !agree {
            self.differ.push(format!("{at}.{k}"));
        }
        (k.into(), json!({"zip": zip.map(|z| z.rounded(2)), "rows": rows.rounded(2)}))
    }

    fn summary(&mut self, at: &str, zip: &Summary, rows: &Totals, held: u64) -> Map<String, Value> {
        let mut m = Map::from_iter([
            self.whole(at, "utxo_count", zip.utxo_count as u64, rows.utxo_count as u64),
            self.whole(at, "total_sats", zip.total_sats as u64, rows.spendable_sats),
            self.whole(at, "held_sats", held, rows.held_sats),
            self.whole(at, "network_fee_sats", zip.network_fee_sats, rows.network_fee_sats),
            self.whole(at, "purchase_count", zip.purchase_count as u64, rows.purchase_count as u64),
            self.usd(at, "invested_usd", zip.invested_usd, &rows.invested_usd, false),
        ]);
        let (k, v) = match (zip.basis_usd_per_btc, &rows.basis_usd_per_btc) {
            (Some(z), Some(r)) => self.usd(at, "basis_usd_per_btc", z, r, true),
            (None, None) => ("basis_usd_per_btc".into(), json!({"zip": null, "rows": null})),
            _ => {
                self.differ.push(format!("{at}.basis_usd_per_btc"));
                ("basis_usd_per_btc".into(), Value::Null)
            }
        };
        m.insert(k, v);
        m
    }
}

/// Both sides of every figure. `status` is `agree` or `differ`; on a later run, when the server may
/// rightly have moved on, `shown_only`.
pub fn compare(
    tx: &Transaction<'_>,
    s: &State,
    caller: &Caller,
    h: &Household,
    e: &Export,
    shown: &dyn Fn(&str, usize) -> bool,
    still_listed: &BTreeSet<String>,
    ids: &std::collections::BTreeMap<&'static str, HashMap<String, String>>,
    first: bool,
) -> ApiResult<Value> {
    let mine = || vec![SqlValue::Text(caller.user_id.clone())];
    let rows_of = |t: &str, more: &str| visible_rows(tx, s, caller, &h.id, t, &format!("r.created_by LIKE 'importer:%' AND r.owner_user_id = ?{more}"), mine(), "r.id");
    let recs = rows_of("utxo", " AND r.status = 'held'")?;
    let coins = coins::read_all(tx, &h.id, &recs)?;
    let zip = portfolio(e, shown, still_listed);

    let mut c = Comparison { differ: vec![] };
    let mut part = |at: &str, of_zip: &dyn Fn(&Utxo) -> bool, of_rows: &dyn Fn(&Coin) -> bool| {
        let some = Portfolio { utxos: zip.utxos.iter().filter(|u| of_zip(u)).cloned().collect(), ..zip.clone() };
        let held = some.utxos.iter().map(|u| u.sats).sum();
        c.summary(at, &some.summary(Filter::default()), &totals(coins.iter().filter(|c| of_rows(c))), held)
    };
    let overall = part("overall", &|_| true, &|_| true);
    let mut by = |list: &'static str, at: &str, zip_id: fn(&Utxo) -> Option<&str>, row_id: fn(&Coin) -> Option<&str>| {
        let mut out = vec![];
        let entries = e.lists[list].items.iter().enumerate().filter(|(i, _)| shown(list, *i));
        for (i, v) in entries {
            let Some(old) = text(&v.data, "id") else { continue };
            let here = ids[list].get(old).map(String::as_str);
            let mut m = Map::from_iter([("name".to_string(), json!(text(&v.data, "name")))]);
            m.extend(part(&format!("{at} #{}", i + 1), &|u| zip_id(u) == Some(old), &|c| here.is_some() && row_id(c) == here));
            out.push(Value::Object(m));
        }
        let known = |id: &str| ids[list].contains_key(id);
        let mut m = Map::from_iter([("name".to_string(), Value::Null)]);
        m.extend(part(&format!("{at} none"), &|u| zip_id(u).is_none_or(|w| !known(w)), &|c| row_id(c).is_none()));
        out.push(Value::Object(m));
        out
    };
    let by_wallet = by("wallets", "by_wallet", |u| u.wallet_id.as_deref(), |c| c.wallet_id.as_deref());
    let by_fund = by("funds", "by_fund", |u| u.fund_id.as_deref(), |c| c.fund_id.as_deref());

    let bought = rows_of("purchase", "")?;
    let mut free = 0;
    for p in &bought {
        let used = coins::assigned_sats(tx, &p.id)? + sats_of(&p.fields, "used_elsewhere_sats");
        free += sats_of(&p.fields, "amount_sats").saturating_sub(used);
    }
    let in_lots: u64 = rows_of("allocation", "")?.iter().map(|a| sats_of(&a.fields, "sats") + sats_of(&a.fields, "fees_sats")).sum();
    let purchases = Map::from_iter([
        c.whole("purchases", "count", zip.purchases.len() as u64, bought.len() as u64),
        c.whole("purchases", "bought_sats", zip.purchases.iter().map(|p| p.sats).sum(), bought.iter().map(|p| sats_of(&p.fields, "amount_sats")).sum()),
        c.whole("purchases", "unassigned_sats", zip.unassigned().iter().sum(), free),
        c.whole("purchases", "sats_in_lots", zip.in_lots(), in_lots),
    ]);

    let sales = || e.lists["spends"].items.iter().enumerate().filter(|(i, _)| shown("spends", *i)).map(|(_, i)| &i.data);
    let sold = rows_of("spend", "")?;
    // `spendBasisUsd`, for each sale and then for all.
    let basis = sales().fold(0.0, |sum, v| {
        sum + v.get("utxo_disposals").and_then(J::arr).unwrap_or(&[]).iter().fold(0.0, |s, d| s + d.get("cost_basis_usd").and_then(J::f64).unwrap_or(0.0))
    });
    let their_basis: Exact = rows_of("spend_input", "")?.iter().map(|i| dollars(i, "basis_usd")).sum();
    let sales = Map::from_iter([
        c.whole("sales", "count", sales().count() as u64, sold.len() as u64),
        c.whole("sales", "sold_sats", sales().filter_map(|v| sats(v, "total_sats")).sum(), sold.iter().map(|s| sats_of(&s.fields, "total_sats")).sum()),
        c.usd("sales", "basis_usd", basis, &their_basis, false),
    ]);
    let status = if !first { "shown_only" } else if c.differ.is_empty() { "agree" } else { "differ" };
    Ok(json!({"status": status, "differ": c.differ, "overall": overall, "by_wallet": by_wallet, "by_fund": by_fund, "purchases": purchases, "sales": sales}))
}
