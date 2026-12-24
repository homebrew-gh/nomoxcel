//! Cards (SCHEMA §4). Every count, sum, date and name from another record comes only from records
//! the caller can see (B §16 rule 2). A card never carries a txid, address, derivation hint,
//! reference number or memo.

use rusqlite::types::Value as SqlValue;
use rusqlite::Transaction;
use serde_json::Value;

use homebrew_server::auth::Caller;
use homebrew_server::records::{CardParts, Record};
use homebrew_server::State;

use crate::coins;
use crate::exact::Exact;
use crate::lots::{basis, SATS_PER_BTC};
use crate::routes::{grouped, show_usd};
use crate::summary::totals;
use crate::types::{dollars, sats_of, visible_record, visible_rows};

const MAX: usize = 140;

fn cut(s: &str) -> String {
    if s.chars().count() <= MAX {
        return s.to_string();
    }
    s.chars().take(MAX - 1).chain(['…']).collect()
}

fn sats(n: u64) -> String {
    grouped(&n.to_string())
}

fn btc(n: u64) -> String {
    (Exact::from(n) / SATS_PER_BTC).rounded(8)
}

/// The type whose card a part of something shows, and the field naming it.
pub fn parent(t: &str) -> Option<(&'static str, &'static str)> {
    match t {
        "allocation" => Some(("purchase_group", "purchase_group_id")),
        "spend_input" | "spend_lot" => Some(("spend", "spend_id")),
        "transfer_input" | "transfer_output" => Some(("transfer", "transfer_id")),
        _ => None,
    }
}

pub fn card(tx: &Transaction<'_>, st: &State, caller: &Caller, t: &str, rec: &Record) -> rusqlite::Result<CardParts> {
    if let Some((up, field)) = parent(t) {
        return match rec.str(field).map(|id| visible_record(tx, st, caller, up, id)).transpose()?.flatten() {
            Some(p) => card(tx, st, caller, up, &p),
            None => Ok(CardParts::default()),
        };
    }
    let g = |k: &str| rec.str(k).map(str::to_string);
    let n = |k: &str| sats_of(&rec.fields, k);
    let fig = |l: &str, v: String| (l.to_string(), v);
    let mut c = CardParts { title: g("name").unwrap_or_default(), icon: Some(t.to_string()), ..Default::default() };
    match t {
        "wallet" | "fund" => {
            let cond = format!("r.{t}_id = ? AND r.status = 'held'");
            let recs = visible_rows(tx, st, caller, &rec.household_id, "utxo", &cond, vec![SqlValue::Text(rec.id.clone())], "r.id")?;
            let held = recs.iter().map(|r| Ok(coins::read(tx, r)?.0)).collect::<rusqlite::Result<Vec<_>>>()?;
            let sum = totals(&held);
            c.summary = Some(format!("{} {}", sum.utxo_count, if sum.utxo_count == 1 { "UTXO" } else { "UTXOs" }));
            if t == "wallet" {
                c.date = recs.iter().filter_map(|r| r.str("received_date")).max().map(str::to_string);
            }
            c.figures = vec![fig("Sats", sats(sum.held_sats)), fig("BTC", btc(sum.held_sats)), fig("Cost basis", show_usd(&sum.invested_usd))];
            if let Some((_, usd)) = crate::prices::now(tx)? {
                c.figures.push(fig("Value", show_usd(&usd.share(sum.held_sats, SATS_PER_BTC))));
            }
        }
        "purchase" => {
            c.title = g("exchange").unwrap_or_default();
            c.date = g("purchase_date");
            c.summary = c.date.as_ref().map(|d| format!("bought {d}"));
            let left = n("amount_sats").saturating_sub(coins::assigned_sats(tx, &rec.id)? + n("used_elsewhere_sats"));
            c.figures = vec![fig("Sats", sats(n("amount_sats"))), fig("Price", show_usd(&dollars(rec, "price_usd_per_btc"))), fig("Unassigned", sats(left))];
        }
        "utxo" => {
            c.title = g("label").filter(|l| !l.trim().is_empty()).unwrap_or_else(|| "UTXO".into());
            c.summary = wallet(tx, st, caller, rec.str("wallet_id"))?;
            c.date = g("received_date");
            c.figures = vec![fig("Sats", sats(n("amount_sats")))];
            if rec.str("status") == Some("held") {
                c.figures.push(fig("Cost basis", show_usd(&basis(&coins::read(tx, rec)?.0))));
            } else {
                c.figures.push(fig("Status", if rec.str("status") == Some("spent") { "sold" } else { "moved" }.into()));
            }
        }
        "spend" => {
            c.title = g("exchange_vendor").unwrap_or_default();
            c.date = g("spend_date");
            c.summary = Some(c.date.as_ref().map_or("sold".into(), |d| format!("sold {d}")));
            c.figures = vec![fig("Sats", sats(n("total_sats"))), fig("Price", show_usd(&dollars(rec, "sell_price_usd_per_btc")))];
        }
        "transfer" => {
            c.title = g("label").filter(|l| !l.trim().is_empty()).unwrap_or_else(|| "Transfer".into());
            c.date = g("transfer_date");
            let rows = |t: &str, cond: &str, order: &str| visible_rows(tx, st, caller, &rec.household_id, t, cond, vec![SqlValue::Text(rec.id.clone())], order);
            let from = rows("transfer_input", "r.transfer_id = ?", "r.position")?;
            let to = rows("transfer_output", "r.transfer_id = ? AND r.role = 'destination'", "r.id")?;
            let names = |rows: &[Record]| -> rusqlite::Result<String> {
                let mut v: Vec<String> = vec![];
                for r in rows {
                    if let Some(name) = coins::history(tx, r)?.0.filter(|n| !v.contains(n)) {
                        v.push(name);
                    }
                }
                Ok(if v.is_empty() { "no wallet".into() } else { v.join(", ") })
            };
            c.summary = Some(format!("from {} to {}", names(&from)?, names(&to)?));
            let moved: u64 = to.iter().map(|r| sats_of(&r.fields, "amount_sats")).sum();
            c.figures = vec![fig("Sats", sats(moved)), fig("Network fee", sats(n("network_fees_sats")))];
        }
        "savings_goal" => {
            c.summary = match rec.str("scope") {
                Some("wallet") => wallet(tx, st, caller, rec.str("wallet_id"))?,
                Some("fund") => name_of(tx, st, caller, "fund", rec.str("fund_id"))?,
                _ => Some("everything".into()),
            };
            let target = dollars(rec, "target_value");
            c.figures = vec![fig("Target", if rec.str("target_unit") == Some("btc") { format!("{} BTC", target.stored()) } else { show_usd(&target) })];
        }
        // Lots, on their own: what they belong to is a coin or a sale.
        "purchase_group" => {
            let role = rec.str("role");
            let (up, cond) = if role == Some("disposed") {
                ("spend", "r.id IN (SELECT spend_id FROM spend_inputs WHERE disposed_group_id = ? AND deleted_utc IS NULL)")
            } else {
                ("utxo", "r.purchase_group_id = ?")
            };
            if let Some(p) = visible_rows(tx, st, caller, &rec.household_id, up, cond, vec![SqlValue::Text(rec.id.clone())], "r.id")?.first() {
                return card(tx, st, caller, up, p);
            }
        }
        // Only its owner can ask for it, and it says nothing.
        "tax_profile" => c.title = "Tax profile".into(),
        _ => {}
    }
    c.title = cut(&c.title);
    c.summary = c.summary.filter(|s| !s.is_empty()).map(|s| cut(&s));
    Ok(c)
}

fn name_of(tx: &Transaction<'_>, st: &State, caller: &Caller, t: &str, id: Option<&str>) -> rusqlite::Result<Option<String>> {
    let rec = id.map(|id| visible_record(tx, st, caller, t, id)).transpose()?.flatten();
    Ok(rec.and_then(|r| r.fields.get("name").and_then(Value::as_str).map(str::to_string)))
}

fn wallet(tx: &Transaction<'_>, st: &State, caller: &Caller, id: Option<&str>) -> rusqlite::Result<Option<String>> {
    name_of(tx, st, caller, "wallet", id)
}
