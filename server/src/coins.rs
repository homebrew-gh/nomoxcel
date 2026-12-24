//! Reading coins and what they are made of from the database (SCHEMA §2.3 to §2.6).
//!
//! A purchase, the lots taken from it and the coins holding them always have one owner and one
//! visibility (`ops.rs` keeps it so, `check.rs` checks it). So whoever sees a purchase sees all of
//! what was taken from it, and none of these sums can count something hidden.

use std::collections::HashMap;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};

use homebrew_server::auth::Caller;
use homebrew_server::records::{self, Record};
use homebrew_server::{ApiError, ApiResult, State};

use crate::exact::Exact;
use crate::lots::{basis, lots, Coin, Piece, SATS_PER_BTC};
use crate::types::sats_of;

/// Sats of a purchase that lots have taken, fees included.
pub fn assigned_sats(tx: &Transaction<'_>, purchase_id: &str) -> rusqlite::Result<u64> {
    tx.prepare_cached("SELECT COALESCE(SUM(sats + fees_sats), 0) FROM allocations WHERE purchase_id = ?1 AND deleted_utc IS NULL")?
        .query_row([purchase_id], |r| r.get(0))
}

fn exact(text: Option<String>) -> Exact {
    text.as_deref().and_then(Exact::parse).unwrap_or_else(Exact::zero)
}

/// The lots matching a condition on `a` (allocations), by group and in order: each with its part of
/// the network fee.
fn pieces_where(tx: &Transaction<'_>, cond: &str, args: Vec<SqlValue>) -> rusqlite::Result<HashMap<String, Vec<(Piece, u64)>>> {
    let sql = format!(
        "SELECT a.purchase_group_id, a.sats, a.fees_sats, a.purchase_id, p.purchase_date, p.price_usd_per_btc, a.acquired_date, a.basis_usd_total
           FROM allocations a LEFT JOIN purchases p ON p.id = a.purchase_id
          WHERE a.deleted_utc IS NULL AND {cond} ORDER BY a.purchase_group_id, a.position, a.id"
    );
    let mut st = tx.prepare_cached(&sql)?;
    let mut rows = st.query(params_from_iter(args))?;
    let mut out: HashMap<String, Vec<(Piece, u64)>> = HashMap::new();
    while let Some(r) = rows.next()? {
        let (sats, purchase): (u64, Option<String>) = (r.get(1)?, r.get(3)?);
        let piece = match purchase {
            Some(id) => Piece::bought(&id, &r.get::<_, Option<String>>(4)?.unwrap_or_default(), sats, &exact(r.get(5)?)),
            None => Piece { purchase_id: None, acquired: r.get(6)?, sats, basis_usd: exact(r.get(7)?) },
        };
        out.entry(r.get(0)?).or_default().push((piece, r.get(2)?));
    }
    Ok(out)
}

/// A coin's record as the arithmetic takes it, with its lots.
fn coin(rec: &Record, pieces: Vec<Piece>) -> Coin {
    let text = |k: &str| rec.str(k).map(str::to_owned);
    Coin {
        sats: sats_of(&rec.fields, "amount_sats"),
        fees_sats: sats_of(&rec.fields, "fees_sats"),
        wallet_id: text("wallet_id"),
        fund_id: text("fund_id"),
        received: text("received_date"),
        stored_usd_per_btc: rec.str("cost_basis_usd_per_btc").and_then(Exact::parse),
        pieces: pieces
            .into_iter()
            // A manual-basis lot without its own date is as old as the coin.
            .map(|p| Piece { acquired: p.acquired.clone().or_else(|| text("received_date").filter(|_| p.purchase_id.is_none())), ..p })
            .collect(),
    }
}

/// One coin and each lot's part of the network fee.
pub fn read(tx: &Transaction<'_>, rec: &Record) -> rusqlite::Result<(Coin, Vec<u64>)> {
    let (pieces, fees) = match rec.str("purchase_group_id") {
        Some(g) => pieces_where(tx, "a.purchase_group_id = ?", vec![SqlValue::Text(g.into())])?.remove(g).unwrap_or_default().into_iter().unzip(),
        None => (vec![], vec![]),
    };
    Ok((coin(rec, pieces), fees))
}

/// Many coins of one household at once.
pub fn read_all(tx: &Transaction<'_>, household_id: &str, recs: &[Record]) -> rusqlite::Result<Vec<Coin>> {
    let mut all = pieces_where(tx, "a.household_id = ?", vec![SqlValue::Text(household_id.into())])?;
    let mut take = |r: &Record| r.str("purchase_group_id").and_then(|g| all.remove(g)).unwrap_or_default().into_iter().map(|(p, _)| p).collect();
    Ok(recs.iter().map(|r| coin(r, take(r))).collect())
}

/// What a coin's answer adds: its lots and what they cost. A sold or moved coin has none of its own
/// any more; its sale or transfer keeps what they were.
pub fn describe(tx: &Transaction<'_>, rec: &Record, out: &mut Map<String, Value>) -> rusqlite::Result<()> {
    if rec.str("status") != Some("held") {
        for k in ["lots", "basis_usd", "basis_usd_per_btc"] {
            out.insert(k.into(), Value::Null);
        }
        return Ok(());
    }
    let (coin, _) = read(tx, rec)?;
    let cost = basis(&coin);
    let list: Vec<Value> = lots(&coin)
        .iter()
        .map(|l| json!({"purchase_id": l.purchase_id, "acquired_date": l.acquired, "sats": l.sats, "basis_usd": l.basis_usd.rounded(2)}))
        .collect();
    out.insert("lots".into(), json!(list));
    out.insert("basis_usd".into(), json!(cost.rounded(2)));
    let per_btc = (coin.sats > 0).then(|| (cost * SATS_PER_BTC / coin.sats).rounded(2));
    out.insert("basis_usd_per_btc".into(), json!(per_btc));
    Ok(())
}

fn exists(tx: &Transaction<'_>, sql: &str, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached(sql)?.exists([id])
}

/// Whether a coin, sale or purchase is tied to lots that are shared or private with it.
pub fn has_lots(tx: &Transaction<'_>, rec: &Record) -> rusqlite::Result<bool> {
    match rec.rtype {
        "utxo" => Ok(rec.str("purchase_group_id").is_some()),
        "spend" => exists(tx, "SELECT 1 FROM spend_inputs WHERE spend_id = ?1 AND disposed_group_id IS NOT NULL", &rec.id),
        "purchase" => exists(tx, "SELECT 1 FROM allocations WHERE purchase_id = ?1", &rec.id),
        _ => Ok(false),
    }
}

/// Refuses a second held coin at one outpoint. Only a coin the caller can see counts: the unique
/// index keeps an owner's shared and private coins apart, so nobody learns of a hidden one.
pub fn no_visible_twin(tx: &Transaction<'_>, caller: &Caller, rec: &Record) -> ApiResult<()> {
    let (Some(txid), Some("held")) = (rec.str("txid"), rec.str("status")) else { return Ok(()) };
    let vout = rec.fields.get("vout").and_then(Value::as_i64);
    let (vis, vp) = records::visible_clause(caller);
    let mut args = vec![
        SqlValue::Text(rec.household_id.clone()),
        SqlValue::Text(rec.owner_user_id.clone()),
        SqlValue::Text(txid.into()),
        vout.map_or(SqlValue::Null, SqlValue::Integer),
        SqlValue::Text(rec.id.clone()),
    ];
    args.extend(vp);
    let sql = format!(
        "SELECT 1 FROM utxos r WHERE r.household_id = ? AND r.owner_user_id = ? AND r.txid = ? AND r.vout IS ? AND r.id <> ?
            AND r.status = 'held' AND r.deleted_utc IS NULL AND {vis}"
    );
    if tx.prepare(&sql)?.exists(params_from_iter(args))? {
        return Err(ApiError::Conflict);
    }
    Ok(())
}

/// Coins read differently once a purchase's price or date does, so each takes a change number.
pub fn touch_coins_of(tx: &Transaction<'_>, st: &State, purchase_id: &str) -> rusqlite::Result<()> {
    let ids: Vec<String> = tx
        .prepare(
            "SELECT DISTINCT u.id FROM allocations a JOIN utxos u ON u.purchase_group_id = a.purchase_group_id
              WHERE a.purchase_id = ?1 AND a.deleted_utc IS NULL AND u.status = 'held' AND u.deleted_utc IS NULL ORDER BY u.id",
        )?
        .query_map([purchase_id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let rt = st.app.record("utxo").expect("utxo");
    for id in ids {
        records::touch(tx, rt, &id)?;
    }
    Ok(())
}

pub fn wallet_name(tx: &Transaction<'_>, id: Option<&str>) -> rusqlite::Result<Option<String>> {
    let Some(id) = id else { return Ok(None) };
    tx.query_row("SELECT name FROM wallets WHERE id = ?1", params![id], |r| r.get(0)).optional()
}

/// The wallet's name at the time and the snapshot of a history row, as everyone who sees the row may
/// see them. A coin can have left a private wallet before it was shared, so a shared row says
/// nothing of a wallet, fund or purchase that isn't shared now.
pub fn history(tx: &Transaction<'_>, rec: &Record) -> rusqlite::Result<(Option<String>, Value)> {
    let table = format!("{}s", rec.rtype);
    let text: Option<String> = tx.prepare_cached(&format!("SELECT snapshot_json FROM {table} WHERE id = ?1"))?.query_row([&rec.id], |r| r.get(0)).optional()?;
    let mut snap: Value = text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({}));
    // What the importer kept of the old entry, only there to rebuild it from.
    if let Some(m) = snap.as_object_mut() {
        m.remove("was");
    }
    let mut name = rec.str("wallet_name").or_else(|| snap["wallet_name"].as_str()).map(str::to_owned);
    if rec.visibility != "household" {
        return Ok((name, snap));
    }
    let shared = |table: &str, id: &Value| -> rusqlite::Result<bool> {
        match id.as_str() {
            Some(id) => tx.prepare_cached(&format!("SELECT 1 FROM {table} WHERE id = ?1 AND visibility = 'household'"))?.exists([id]),
            None => Ok(true),
        }
    };
    if !shared("wallets", &snap["utxo"]["wallet_id"])? {
        name = None;
        snap["wallet_name"] = Value::Null;
        snap["utxo"]["wallet_id"] = Value::Null;
    }
    if !shared("funds", &snap["utxo"]["fund_id"])? {
        snap["utxo"]["fund_id"] = Value::Null;
    }
    for lot in snap.get_mut("lots").and_then(Value::as_array_mut).into_iter().flatten() {
        if !shared("purchases", &lot["purchase_id"])? {
            for k in ["purchase_id", "acquired_date", "basis_usd"] {
                lot[k] = Value::Null;
            }
        }
    }
    Ok((name, snap))
}
