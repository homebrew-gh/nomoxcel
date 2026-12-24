//! Catching up after moves (SCHEMA §6.3, §6.4): keeping a wallet's public setup sealed, following the
//! chain back from it on the household's own Mempool, and recording a move the person approved.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Path, State as AxState};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use rusqlite::{params, params_from_iter, Transaction};
use serde_json::{json, Map, Value};
use tokio::task::JoinSet;

use homebrew_server::accounts::{household_tx, Household};
use homebrew_server::auth::{step_up, Caller};
use homebrew_server::records::{self, Record};
use homebrew_server::routes::{json_object, Access, Ctx, RouteTable};
use homebrew_server::secrets::{open_user_credential, store_user_credential};
use homebrew_server::{ApiError, ApiResult, State};

use crate::chain::{tidy_address, Chain, Miss, Tx};
use crate::coins;
use crate::ops::{only, Done, Op};
use crate::setup::{self, Setup};
use crate::trace::{self, Addresses, Held, Records};
use crate::types::{invalid, sats_of, visible_rows};

const KIND: &str = "wallet_setup";
/// A branch ends after this many addresses that were never used, as wallets themselves have it.
const GAP: u32 = 20;
const FURTHEST: u32 = 2_000;
/// Moves followed back before the wallet.
const STEPS: usize = 3;
/// A payment to many isn't a person moving their own coins, so what is before it says nothing.
const MOST_OUTPUTS: usize = 3;
const AT_ONCE: usize = 8;
/// One look asks no more than this. What it learned is kept, so the next look goes on from there.
const MOST_ASKED: usize = 1_500;
const LONGEST: Duration = Duration::from_secs(40);

pub fn register(t: &mut RouteTable, chain: &Chain) {
    // A setup shows a whole wallet, so only a person comes near it, never a token.
    let me = Access::Session;
    t.add(Method::GET, "/households/{slug}/wallet-setups", me, list_route);
    t.add(Method::POST, "/households/{slug}/wallets/{id}/setup/preview", me, preview_route);
    t.add(Method::PUT, "/households/{slug}/wallets/{id}/setup", me, put_route);
    t.add(Method::DELETE, "/households/{slug}/wallets/{id}/setup", me, delete_route);
    let c = chain.clone();
    t.add(Method::POST, "/households/{slug}/catch-up", me, move |s, x, p, b| look_route(s, x, p, b, c.clone()));
    let c = chain.clone();
    t.add(Method::POST, "/households/{slug}/catch-up/{txid}", me, move |s, x, p, b| approve_route(s, x, p, b, c.clone()));
}

// ---- Setups ----

/// The wallet in the path, for someone who may change it.
fn my_wallet(tx: &Transaction<'_>, st: &State, caller: &Caller, slug: &str, id: &str) -> ApiResult<(Household, Record)> {
    let h = household_tx(tx, caller, slug)?;
    let w = records::visible_in(tx, caller, &h, st.app.record("wallet").expect("registered type"), id)?;
    if !h.role.writes() || (w.owner_user_id != caller.user_id && w.visibility != "household") {
        return Err(ApiError::Forbidden);
    }
    Ok((h, w))
}

fn read_setup(m: &Map<String, Value>) -> Result<Setup, Miss> {
    setup::read(m.get("text").and_then(Value::as_str).unwrap_or(""), m.get("address_type").and_then(Value::as_str))
}

/// `{status, kind, receive, change}`: the first addresses, to compare with the wallet's own. This is
/// before anything is kept, and the only time they are shown.
async fn preview_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, id)): Path<(String, String)>, b: Bytes) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    only(&m, &["text", "address_type"])?;
    let st = s.clone();
    s.db.read(move |tx| my_wallet(tx, &st, &caller, &slug, &id).map(|_| ())).await?;
    let v = match read_setup(&m) {
        Err(why) => json!({"status": why}),
        Ok(s) => {
            let first = |b: usize, n: u32| (0..n).filter_map(|i| s.address(b, i)).collect::<Vec<_>>();
            json!({"status": "ok", "kind": s.describe(), "receive": first(0, 3), "change": first(1, 1)})
        }
    };
    Ok(Json(v).into_response())
}

async fn put_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, id)): Path<(String, String)>, b: Bytes) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    only(&m, &["text", "address_type", "current_password"])?;
    let (st, who, at) = (s.clone(), caller.clone(), (slug.clone(), id.clone()));
    s.db.read(move |tx| my_wallet(tx, &st, &who, &at.0, &at.1).map(|_| ())).await?;
    let new = read_setup(&m).map_err(|_| invalid("text"))?;
    step_up(&s, &ctx, &m, &caller.user_id).await?;
    let st = s.clone();
    let v = s
        .db
        .write(move |tx| -> ApiResult<Value> {
            let (h, w) = my_wallet(tx, &st, &caller, &slug, &id)?;
            // One set of addresses can't be two wallets.
            for (other, old) in open_setups(tx, &st, &caller, &h)? {
                if other != w.id && old.is_some_and(|o| o.address(0, 0) == new.address(0, 0)) {
                    return Err(ApiError::Conflict);
                }
            }
            forget(tx, &w.id, Some(&caller.user_id))?;
            store_user_credential(tx, &st, &caller.user_id, &h.id, KIND, &w.id, &new.to_stored())?;
            Ok(json!({"wallet_id": w.id, "kind": new.describe(), "created_utc": st.now(), "readable": true}))
        })
        .await?;
    Ok(Json(v).into_response())
}

async fn delete_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, id)): Path<(String, String)>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let st = s.clone();
    s.db.write(move |tx| -> ApiResult<()> {
        let (_, w) = my_wallet(tx, &st, &caller, &slug, &id)?;
        match forget(tx, &w.id, Some(&caller.user_id))? {
            0 => Err(ApiError::NotFound),
            _ => Ok(()),
        }
    })
    .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// The caller's own setups in this household: (wallet, credential, since). Each is a sealed
/// credential of the crate's, labelled with its wallet's id.
fn setup_rows(tx: &Transaction<'_>, caller: &Caller, h: &Household) -> ApiResult<Vec<(String, String, String)>> {
    let (vis, vp) = records::visible_clause(caller);
    let mut args = [&h.id, &caller.user_id, KIND].map(|v: &str| rusqlite::types::Value::Text(v.into())).to_vec();
    args.extend(vp);
    let sql = format!(
        "SELECT r.id, c.id, c.created_utc FROM credentials c JOIN wallets r ON r.id = c.label AND r.household_id = c.household_id
         WHERE c.household_id = ? AND c.owner_user_id = ? AND c.kind = ? AND r.deleted_utc IS NULL AND {vis} ORDER BY c.created_utc, r.id"
    );
    let mut q = tx.prepare(&sql)?;
    let rows = q.query_map(params_from_iter(args), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
    Ok(rows)
}

/// Forgets a wallet's setup: one person's, or everyone's once the wallet is gone for good.
pub fn forget(tx: &Transaction<'_>, wallet: &str, user: Option<&str>) -> rusqlite::Result<usize> {
    tx.execute("DELETE FROM credentials WHERE kind = ?1 AND label = ?2 AND owner_user_id = COALESCE(?3, owner_user_id)", params![KIND, wallet, user])
}

pub(crate) fn open_setups(tx: &Transaction<'_>, st: &State, caller: &Caller, h: &Household) -> ApiResult<Vec<(String, Option<Setup>)>> {
    setup_rows(tx, caller, h)?
        .into_iter()
        .map(|(wallet, cred, _)| Ok((wallet, open_user_credential(tx, st, &cred, &caller.user_id, &h.id, KIND)?.and_then(|t| Setup::stored(&t)))))
        .collect()
}

/// Which wallets have a setup, never what it says.
async fn list_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let st = s.clone();
    let list = s
        .db
        .write(move |tx| -> ApiResult<Vec<Value>> {
            let h = household_tx(tx, &caller, &slug)?;
            let open = open_setups(tx, &st, &caller, &h)?.into_iter();
            Ok(open
                .zip(setup_rows(tx, &caller, &h)?)
                .map(|((w, s), (_, _, since))| json!({"wallet_id": w, "kind": s.as_ref().map(Setup::describe), "created_utc": since, "readable": s.is_some()}))
                .collect())
        })
        .await?;
    Ok(Json(json!({"wallet_setups": list})).into_response())
}

// ---- Looking ----

/// The coins this person may move, as they are now.
pub(crate) fn my_records(tx: &Transaction<'_>, st: &State, caller: &Caller, h: &Household) -> ApiResult<Records> {
    let mut out = Records::default();
    for rec in visible_rows(tx, st, caller, &h.id, "utxo", "1", vec![], "r.created_utc, r.id")? {
        let at = rec.str("txid").map(|t| (t.to_string(), rec.fields["vout"].as_u64().unwrap_or(0) as u32));
        if rec.str("status") != Some("held") {
            out.gone.extend(at);
            continue;
        }
        if rec.owner_user_id != caller.user_id && rec.visibility != "household" {
            continue;
        }
        let (coin, _) = coins::read(tx, &rec)?;
        let covered = coin.pieces.iter().map(|p| p.sats).sum::<u64>() >= coin.sats && coin.pieces.iter().all(|p| p.acquired.is_some());
        out.held.push(Held {
            sats: coin.sats,
            address: rec.str("address").and_then(tidy_address),
            at,
            fund_id: rec.str("fund_id").map(str::to_string),
            dated: coin.received.is_some() || covered,
            owner_user_id: rec.owner_user_id,
            visibility: rec.visibility,
            id: rec.id,
        });
    }
    Ok(out)
}

/// What a look may still ask for.
struct Budget {
    until: Instant,
    left: usize,
    complete: bool,
}
impl Budget {
    /// How many of these to ask for; short of all of them, the look isn't complete.
    fn take(&mut self, want: usize) -> usize {
        let n = if Instant::now() > self.until { 0 } else { want.min(self.left) };
        self.left -= n;
        self.complete &= n == want;
        n
    }
}

type Txs = HashMap<String, Arc<Tx>>;

async fn fetch(chain: &Chain, st: &State, ids: Vec<String>, budget: &mut Budget) -> Result<Vec<Arc<Tx>>, Miss> {
    let mut out: Vec<Arc<Tx>> = vec![];
    let (have, ask): (Vec<_>, Vec<_>) = ids.into_iter().map(|id| (chain.known(&id), id)).partition(|(t, _)| t.is_some());
    out.extend(have.into_iter().filter_map(|(t, _)| t));
    for some in ask.chunks(AT_ONCE) {
        let n = budget.take(some.len());
        let mut set = JoinSet::new();
        for (_, id) in &some[..n] {
            let (c, s, id) = (chain.clone(), st.clone(), id.clone());
            set.spawn(async move { c.tx(&s, &id).await });
        }
        while let Some(r) = set.join_next().await {
            match r.map_err(|_| "unreachable")? {
                Ok(t) => out.push(t),
                // One transaction Mempool can't give doesn't spoil the rest.
                Err("not_found") => budget.complete = false,
                Err(e) => return Err(e),
            }
        }
    }
    Ok(out)
}

/// Every transaction of these wallets, and the addresses they were found at.
async fn wallets(chain: &Chain, st: &State, setups: &[(String, Setup)], budget: &mut Budget) -> Result<(Txs, Addresses), Miss> {
    let (mut txs, mut addresses) = (Txs::new(), Addresses::new());
    for (wallet, setup) in setups {
        for branch in 0..setup.branches() {
            let (mut next, mut unused) = (0, 0);
            while unused < GAP {
                let list: Vec<(u32, String)> = (next..next + (AT_ONCE as u32).min(GAP - unused)).filter_map(|i| Some((i, setup.address(branch, i)?))).collect();
                next += list.len() as u32;
                let asks = list.iter().filter(|(_, a)| !chain.is_fresh(a)).count();
                if list.is_empty() || next > FURTHEST || budget.take(asks) < asks {
                    budget.complete = false;
                    break;
                }
                let mut set = JoinSet::new();
                for (i, a) in list {
                    let (c, s) = (chain.clone(), st.clone());
                    set.spawn(async move { (i, c.history(&s, &a).await, a) });
                }
                let mut got = vec![];
                while let Some(r) = set.join_next().await {
                    let (i, found, a) = r.map_err(|_| "unreachable")?;
                    got.push((i, found, a));
                }
                got.sort_by_key(|g| g.0);
                for (_, found, a) in got {
                    let (list, all) = match found {
                        Err("too_many") => (vec![], false),
                        other => other?,
                    };
                    budget.complete &= all;
                    unused = if list.is_empty() && all { unused + 1 } else { 0 };
                    addresses.insert(a, wallet.clone());
                    txs.extend(list.into_iter().map(|t| (t.txid.clone(), t)));
                }
            }
        }
    }
    let part: Vec<String> = txs.values().filter(|t| !t.whole()).map(|t| t.txid.clone()).collect();
    for t in fetch(chain, st, part, budget).await? {
        txs.insert(t.txid.clone(), t);
    }
    Ok((txs, addresses))
}

/// The transactions before these, as far back as a move could be, up to where the records explain
/// where the sats came from.
async fn before(chain: &Chain, st: &State, txs: &mut Txs, records: &Records, budget: &mut Budget) -> Result<(), Miss> {
    let mut edge: Vec<Arc<Tx>> = txs.values().cloned().collect();
    for _ in 0..STEPS {
        let mut ids: Vec<String> = edge
            .iter()
            .filter(|t| t.outputs.len() <= MOST_OUTPUTS && !records.has_result_of(t))
            .flat_map(|t| &t.inputs)
            .filter(|i| !txs.contains_key(&i.txid) && !records.explains(&(i.txid.clone(), i.vout), i.address.as_deref()))
            .map(|i| i.txid.clone())
            .collect();
        ids.sort();
        ids.dedup();
        if ids.is_empty() {
            break;
        }
        edge = fetch(chain, st, ids, budget).await?;
        txs.extend(edge.iter().map(|t| (t.txid.clone(), t.clone())));
    }
    Ok(())
}

/// `{status, complete, wallets, moves, unexplained}`. Saves nothing. `{"again": true}` asks Mempool
/// anew also for what it said a moment ago.
async fn look_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>, b: Bytes, chain: Chain) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    only(&m, &["again"])?;
    let st = s.clone();
    let (setups, records) = s
        .db
        .write(move |tx| -> ApiResult<_> {
            let h = household_tx(tx, &caller, &slug)?;
            if !h.role.writes() {
                return Err(ApiError::Forbidden);
            }
            Ok((open_setups(tx, &st, &caller, &h)?, my_records(tx, &st, &caller, &h)?))
        })
        .await?;
    let none = |why: &str| json!({"status": why, "complete": false, "wallets": [], "moves": [], "unexplained": []});
    if setups.is_empty() {
        return Ok(Json(none("no_setup")).into_response());
    }
    if setups.iter().any(|(_, s)| s.is_none()) {
        return Ok(Json(none("unreadable_setup")).into_response());
    }
    let setups: Vec<(String, Setup)> = setups.into_iter().filter_map(|(w, s)| Some((w, s?))).collect();
    if m.get("again") == Some(&json!(true)) {
        chain.look_again();
    }
    let mut budget = Budget { until: Instant::now() + LONGEST, left: MOST_ASKED, complete: true };
    let looked = async {
        let (mut txs, addresses) = wallets(&chain, &s, &setups, &mut budget).await?;
        before(&chain, &s, &mut txs, &records, &mut budget).await?;
        Ok::<_, Miss>((txs, addresses))
    };
    let (txs, addresses) = match looked.await {
        Ok(v) => v,
        Err(why) => return Ok(Json(none(why)).into_response()),
    };
    let moves = trace::moves(&txs, &addresses, &records);
    let (sums, unexplained) = trace::on_chain(&txs, &addresses, &records, &moves);
    let wallets: Vec<Value> = setups
        .iter()
        .map(|(w, _)| {
            let (sats, coins) = sums.get(w).copied().unwrap_or_default();
            json!({"wallet_id": w, "sats": sats, "coins": coins})
        })
        .collect();
    Ok(Json(json!({"status": "ok", "complete": budget.complete, "wallets": wallets, "moves": moves, "unexplained": unexplained})).into_response())
}

// ---- Recording ----

/// `{inputs: [{utxo_id, expected_version}], destination: {vout, wallet_id, fund_id, label}, change}`,
/// the inputs in the transaction's own order. Amounts, fee, date and addresses come from the
/// transaction itself, never from the request.
async fn approve_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, txid)): Path<(String, String)>, b: Bytes, chain: Chain) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    only(&m, &["inputs", "destination", "change"])?;
    if !crate::types::is_txid(&txid) {
        return Err(ApiError::NotFound);
    }
    let (who, at) = (caller.clone(), slug.clone());
    // Nothing is asked for someone who may not record it.
    s.db.read(move |tx| -> ApiResult<()> {
        let h = household_tx(tx, &who, &at)?;
        if h.role.writes() { Ok(()) } else { Err(ApiError::Forbidden) }
    })
    .await?;
    let tx_found = match chain.tx(&s, &txid).await {
        Ok(t) => t,
        Err(why) => return Ok((StatusCode::OK, Json(json!({"status": why}))).into_response()),
    };
    let st = s.clone();
    let done = s.db.write(move |tx| Op::start(tx, &st, &caller, &slug)?.record_move(&tx_found, &m)).await?;
    let status = if done.new { StatusCode::CREATED } else { StatusCode::OK };
    Ok((status, Json(json!({"status": "ok", "transfer": done.answer}))).into_response())
}

impl Op<'_> {
    /// Records a transaction as a transfer and gives every coin in it its real place on the chain,
    /// all in one database transaction.
    fn record_move(&self, tx: &Tx, m: &Map<String, Value>) -> ApiResult<Done> {
        let name = format!("catch-up:{}", tx.txid);
        // Recorded before, and not undone since: the same answer. Undone, it may be recorded again.
        let (live, undone): (Option<String>, i64) = self.tx.query_row(
            "SELECT max(CASE WHEN deleted_utc IS NULL THEN external_id END), count(*) FROM transfers
             WHERE household_id = ?1 AND creator_user_id = ?2 AND (external_id = ?3 OR external_id LIKE ?3 || ':%')",
            params![self.h.id, self.caller.user_id, name],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if let Some(live) = live {
            return self.transfer(json!({"external_id": live}).as_object().expect("object"));
        }
        let name = if undone > 0 { format!("{name}:{undone}") } else { name };
        let date = tx.date().filter(|_| tx.confirmed).ok_or_else(|| invalid("transfer_date"))?;

        let list = m.get("inputs").and_then(Value::as_array).ok_or_else(|| invalid("inputs"))?;
        if list.len() != tx.inputs.len() || list.is_empty() {
            return Err(invalid("inputs"));
        }
        let mut inputs = vec![];
        let mut funds: HashSet<Option<String>> = HashSet::new();
        for (row, spent) in list.iter().zip(&tx.inputs) {
            let row = row.as_object().ok_or_else(|| invalid("inputs"))?;
            only(row, &["utxo_id", "expected_version"])?;
            let id = row.get("utxo_id").and_then(Value::as_str).ok_or_else(|| invalid("inputs"))?;
            let coin = self.at("utxo", id).map_err(|e| if matches!(e, ApiError::NotFound) { crate::types::unknown_ref() } else { e })?;
            let version = row.get("expected_version").and_then(Value::as_i64).ok_or_else(|| invalid("expected_version"))?;
            if coin.str("status") != Some("held") || coin.version != version {
                return Err(ApiError::Conflict);
            }
            if Some(sats_of(&coin.fields, "amount_sats")) != spent.sats {
                return Err(invalid("amount_sats"));
            }
            funds.insert(coin.str("fund_id").map(str::to_string));
            let mut version = version;
            match coin.str("txid") {
                Some(t) if (t, coin.fields["vout"].as_u64()) == (spent.txid.as_str(), Some(spent.vout.into())) => {}
                Some(_) => return Err(invalid("txid")),
                None => {
                    let at = json!({"txid": spent.txid, "vout": spent.vout, "expected_version": version});
                    version = self.link(&coin.id, at.as_object().expect("object"))?["version"].as_i64().ok_or_else(|| ApiError::internal("no version"))?;
                }
            }
            inputs.push(json!({"utxo_id": coin.id, "expected_version": version}));
        }

        let real: HashMap<u64, (&Option<String>, u64)> = tx.outputs.iter().enumerate().filter(|(_, o)| o.1 > 0).map(|(n, (a, v))| (n as u64, (a, *v))).collect();
        let mut used = HashSet::new();
        let mut side = |k: &str| -> ApiResult<Option<Map<String, Value>>> {
            let Some(row) = m.get(k).filter(|v| !v.is_null()) else { return Ok(None) };
            let mut row = row.as_object().ok_or_else(|| invalid(k))?.clone();
            only(&row, &["vout", "wallet_id", "fund_id", "label"])?;
            let vout = row.get("vout").and_then(Value::as_u64).filter(|n| used.insert(*n)).ok_or_else(|| invalid("vout"))?;
            let (address, sats) = real.get(&vout).ok_or_else(|| invalid("vout"))?;
            // One coin has one fund: when the coins had different ones, the person says which.
            if !row.contains_key("fund_id") {
                if funds.len() > 1 {
                    return Err(invalid("fund_id"));
                }
                row.insert("fund_id".into(), json!(funds.iter().next().cloned().flatten()));
            }
            row.extend([("txid".to_string(), json!(tx.txid)), ("address".into(), json!(address)), ("amount_sats".into(), json!(sats))]);
            if let Some(h) = tx.height {
                row.insert("block_height".into(), json!(h));
            }
            Ok(Some(row))
        };
        let destination = side("destination")?.ok_or_else(|| invalid("destination"))?;
        let mut change = side("change")?;
        if used.len() != real.len() {
            // An output nobody spoke for left the person's wallets, or went where they haven't said.
            return Err(invalid("change"));
        }
        if let Some(c) = &mut change {
            c.remove("amount_sats");
        }
        let took: u64 = tx.inputs.iter().filter_map(|i| i.sats).sum();
        let gave: u64 = tx.outputs.iter().map(|o| o.1).sum();
        let fees = took.checked_sub(gave).ok_or_else(|| invalid("amount_sats"))?;
        let body = json!({"inputs": inputs, "destination": destination, "change": change, "network_fees_sats": fees, "transfer_date": date, "external_id": name});
        self.transfer(body.as_object().expect("object"))
    }

    /// Puts right a coin whose recorded amount is a little off, by changing the fee its purchases
    /// paid to become it. Only before it was in a sale or a move: later, that history rests on it.
    pub fn correct_amount(&self, id: &str, m: &Map<String, Value>) -> ApiResult<Value> {
        only(m, &["amount_sats", "expected_version"])?;
        let coin = self.for_edit(id)?;
        let sats = m.get("amount_sats").and_then(Value::as_u64).filter(|n| *n > 0).ok_or_else(|| invalid("amount_sats"))?;
        let version = m.get("expected_version").and_then(Value::as_i64).ok_or_else(|| invalid("expected_version"))?;
        if coin.version != version || coin.str("status") != Some("held") || self.coin_in_history(&coin.id, false)? {
            return Err(ApiError::Conflict);
        }
        self.reassign(&coin, sats)
    }
}
