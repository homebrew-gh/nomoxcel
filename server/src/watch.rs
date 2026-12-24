//! Watching addresses (SCHEMA §6.2): every ten minutes, what the household's own Mempool says about
//! the addresses of a person's held coins, for each person who turned it on.
//!
//! It never writes a record (rule N14). What it finds is kept beside the records, only an answer in
//! full changes it, and a notice says that something happened, never what.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Path, State as AxState};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::{json, Value};
use tokio::task::JoinSet;

use homebrew_server::accounts::household_tx;
use homebrew_server::clock::{fmt_utc, parse_utc};
use homebrew_server::db::DbError;
use homebrew_server::jobs::{commit, enqueue, exists, handler, JobCtx, JobError};
use homebrew_server::notify::emit;
use homebrew_server::routes::{json_object, Access, Ctx, RouteTable};
use homebrew_server::server::App;
use homebrew_server::{ApiError, ApiResult, State};

use crate::catchup::{my_records, open_setups};
use crate::chain::{tidy_address, Chain, Miss};
use crate::judge::{judge, paid, Coin, Paid, Verdict};
use crate::ops::only;
use crate::trace::{self, Addresses, Point};
use crate::types::{invalid, is_txid, visible_rows};

const JOB: &str = "address_watch";
pub const MOVED: &str = "coin_moved";
pub const RECEIVED: &str = "coin_received";
const EVERY: i64 = 600;
/// Gentle on a small server: it has ten minutes for it.
const AT_ONCE: usize = 4;
/// One check stops here; the next one starts with the coins that were left.
const LONGEST: Duration = Duration::from_secs(240);
/// After this many addresses in a row without an answer, Mempool is down.
const GIVE_UP: usize = 8;
/// A Mempool whose newest block is older than this has fallen behind.
const BEHIND: i64 = 3 * 3600;
/// How far a wallet's addresses are worked out to recognize where a move went.
const KNOWN_ADDRESSES: u32 = 200;

/// Switches the job, its schedule and its notices on.
pub fn add(a: &mut App, chain: Chain) {
    a.jobs.push((JOB, handler(move |ctx: JobCtx| check(ctx, chain.clone()))));
    a.events.extend([MOVED, RECEIVED]);
    a.scheduler.push(std::sync::Arc::new(|_: &State, tx: &Transaction<'_>, now| {
        let mut q = tx.prepare("SELECT w.household_id, w.user_id FROM watchers w JOIN users u ON u.id = w.user_id WHERE u.status = 'active'")?;
        let on: Vec<(String, String)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        for (h, u) in on {
            let key = format!("{JOB}:{h}:{u}:{}", now.unix_timestamp() / EVERY);
            if !exists(tx, &key)? {
                enqueue(tx, &fmt_utc(now), JOB, Some(&key), &json!({"household_id": h, "user_id": u}), None)?;
            }
        }
        Ok(())
    }));
}

pub fn register(t: &mut RouteTable, chain: &Chain) {
    // What moved and what came in is a person's own business: no token sees it.
    let me = Access::Session;
    t.add(Method::GET, "/households/{slug}/watch", me, get_route);
    t.add(Method::PUT, "/households/{slug}/watch", me, put_route);
    t.add(Method::POST, "/households/{slug}/watch/check", me, check_route);
    t.add(Method::POST, "/households/{slug}/watch/reviewed", me, reviewed_route);
    t.add(Method::DELETE, "/households/{slug}/watch/payments/{txid}/{vout}", me, dismiss_route);
    let c = chain.clone();
    t.add(Method::GET, "/households/{slug}/watch/moves/{txid}", me, move |s, x, p| move_route(s, x, p, c.clone()));
}

// ---- What there is to check ----

/// A person's held coin that has an address Mempool can be asked about.
struct Watched {
    coin: Coin,
    address: String,
    /// What it was checked as: a finding about something else than the coin is now says nothing.
    checked_as: String,
    /// What was found before: its state and the transaction seen.
    before: Option<(String, Option<String>)>,
}

struct Ground {
    on_utc: String,
    coins: Vec<Watched>,
    /// Held coins without an address.
    unwatched: Vec<String>,
    taken: HashSet<Point>,
    /// Addresses with a listed payment, watched until the person has dealt with it.
    listed: HashSet<String>,
}

fn point(r: &rusqlite::Row<'_>, at: usize) -> rusqlite::Result<Option<Point>> {
    Ok(r.get::<_, Option<String>>(at)?.zip(r.get::<_, Option<u32>>(at + 1)?))
}

/// None: this person doesn't have watching on.
fn ground(tx: &Transaction<'_>, h: &str, u: &str) -> rusqlite::Result<Option<Ground>> {
    let on: Option<String> = tx.query_row("SELECT on_utc FROM watchers WHERE household_id = ?1 AND user_id = ?2", [h, u], |r| r.get(0)).optional()?;
    let Some(on_utc) = on else { return Ok(None) };
    let mut g = Ground { on_utc, coins: vec![], unwatched: vec![], taken: HashSet::new(), listed: HashSet::new() };
    // The longest unchecked first, so that a check cut short is made up for.
    let mut q = tx.prepare(
        "SELECT c.id, c.amount_sats, c.address, w.state, w.seen_txid, w.checked_as, c.txid, c.vout FROM utxos c LEFT JOIN coin_watch w ON w.utxo_id = c.id
         WHERE c.household_id = ?1 AND c.owner_user_id = ?2 AND c.status = 'held' AND c.deleted_utc IS NULL ORDER BY coalesce(w.checked_utc, ''), c.id",
    )?;
    let mut rows = q.query([h, u])?;
    while let Some(r) = rows.next()? {
        let (id, sats, at): (String, i64, _) = (r.get(0)?, r.get(1)?, point(r, 6)?);
        let Some(address) = r.get::<_, Option<String>>(2)?.as_deref().and_then(tidy_address) else {
            g.unwatched.push(id);
            continue;
        };
        let checked_as = format!("{address} {sats} {}", at.as_ref().map(|(t, n)| format!("{t}:{n}")).unwrap_or_default());
        let before = r.get::<_, Option<String>>(3)?.zip(Some(r.get(4)?)).filter(|_| r.get::<_, String>(5).is_ok_and(|a| a == checked_as));
        g.coins.push(Watched { coin: Coin { id, sats: sats as u64, at }, address, checked_as, before });
    }
    let mut q = tx.prepare("SELECT txid, vout FROM utxos WHERE household_id = ?1 AND (owner_user_id = ?2 OR visibility = 'household') AND txid IS NOT NULL AND vout IS NOT NULL AND deleted_utc IS NULL")?;
    g.taken = q.query_map([h, u], |r| point(r, 0))?.filter_map(Result::transpose).collect::<Result<_, _>>()?;
    let mut q = tx.prepare("SELECT DISTINCT address FROM watch_payments WHERE household_id = ?1 AND user_id = ?2 AND dismissed_utc IS NULL")?;
    g.listed = q.query_map([h, u], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(Some(g))
}

// ---- The check ----

struct Finding {
    id: String,
    checked_as: String,
    state: &'static str,
    confirmed: bool,
    seen_txid: Option<String>,
    seen_sats: Option<u64>,
    /// When it moved, if it did and that is in a block.
    time: Option<u64>,
}

#[derive(Default)]
struct Found {
    coins: Vec<Finding>,
    /// Every address that was answered in full, with its new payments.
    addresses: Vec<(String, Vec<Paid>)>,
    trouble: Option<Miss>,
}

async fn check(ctx: JobCtx, chain: Chain) -> Result<(), JobError> {
    let failed = |e: DbError| JobError::Transient(e.to_string());
    let who = |k: &str| ctx.payload[k].as_str().unwrap_or("").to_string();
    let (h, u) = (who("household_id"), who("user_id"));
    let (h2, u2) = (h.clone(), u.clone());
    let g = ctx.state.db.read(move |tx| Ok::<_, DbError>(ground(tx, &h2, &u2)?)).await.map_err(failed)?;
    let Some(g) = g else { return Ok(()) };
    let now = ctx.state.now();
    let mut found = Found::default();
    match chain.newest_block(&ctx.state).await {
        Err(why) => found.trouble = Some(why),
        Ok(t) if (t as i64) < ctx.state.clock.unix() - BEHIND => found.trouble = Some("behind"),
        Ok(_) => look(&ctx.state, &chain, &g, &h, &u, &mut found).await.map_err(failed)?,
    }
    let st = ctx.state.clone();
    // A failed check isn't tried again before the next one is due: that is soon enough.
    commit(&ctx, move |tx| keep(tx, &st, &h, &u, &g.on_utc, &now, &found).map_err(|e| JobError::Transient(e.to_string()))).await
}

/// Asks about every address, a few at a time, while the person still wants it.
async fn look(st: &State, chain: &Chain, g: &Ground, h: &str, u: &str, found: &mut Found) -> Result<(), DbError> {
    let mut by_address: HashMap<&str, Vec<&Watched>> = HashMap::new();
    let mut order: Vec<&str> = vec![];
    for (a, c) in g.coins.iter().map(|c| (c.address.as_str(), Some(c))).chain(g.listed.iter().map(|a| (a.as_str(), None))) {
        let list = by_address.entry(a).or_insert_with(|| {
            order.push(a);
            vec![]
        });
        list.extend(c);
    }
    let (started, mut unanswered) = (Instant::now(), 0);
    for some in order.chunks(AT_ONCE) {
        if started.elapsed() > LONGEST {
            found.trouble.get_or_insert("too_slow");
            break;
        }
        let (h2, u2, on) = (h.to_string(), u.to_string(), g.on_utc.clone());
        if !st.db.read(move |tx| Ok::<_, DbError>(still_on(tx, &h2, &u2, &on)?)).await? {
            break;
        }
        let mut set = JoinSet::new();
        for a in some {
            let (c, s, a) = (chain.clone(), st.clone(), a.to_string());
            set.spawn(async move { (c.watch(&s, &a).await, a) });
        }
        while let Some(r) = set.join_next().await {
            let Ok((answer, a)) = r else {
                found.trouble.get_or_insert("unreachable");
                continue;
            };
            let coins = &by_address[a.as_str()];
            let done = match answer {
                Ok((txs, all)) => {
                    unanswered = 0;
                    settle(st, chain, coins, paid(&a, &txs), all, &g.taken, found).await.map(|new| (new, all))
                }
                Err(why) => {
                    unanswered += usize::from(why == "unreachable");
                    Err(why)
                }
            };
            match done {
                Ok((new, true)) => found.addresses.push((a, new)),
                // One address it can't answer for doesn't spoil the check; its coins have no mark.
                Ok((_, false)) | Err("too_many" | "not_an_address") => {}
                Err(why) => found.trouble = found.trouble.or(Some(why)),
            }
        }
        if unanswered >= GIVE_UP {
            break;
        }
    }
    Ok(())
}

/// Turns what an address was paid into findings about its coins, and answers its new payments. What
/// Mempool may only be late with is no finding.
async fn settle(st: &State, chain: &Chain, coins: &[&Watched], paid: Vec<Paid>, all: bool, taken: &HashSet<Point>, found: &mut Found) -> Result<Vec<Paid>, Miss> {
    let list: Vec<Coin> = coins.iter().map(|c| c.coin.clone()).collect();
    let (verdicts, new) = judge(&list, &paid, taken);
    let mut trouble = None;
    for (id, v) in verdicts {
        let w = coins.iter().find(|c| c.coin.id == id).expect("one of these");
        // Without all of its payments, only a coin's own output says something.
        if !all && (w.coin.at.is_none() || v == Verdict::Elsewhere) {
            continue;
        }
        let was = w.before.as_ref().filter(|b| b.0 == "moved").and_then(|b| b.1.clone());
        let checked = match (&v, &was, &w.coin.at) {
            (Verdict::Moved(..), _, _) => Ok(false),
            // The mark goes only when the transaction that spent it is gone, not when it isn't listed yet.
            (_, Some(spender), _) => chain.tx_now(st, spender).await.map(|t| t.is_some()),
            (Verdict::Elsewhere, None, Some((txid, vout))) => {
                chain.tx_now(st, txid).await.map(|t| t.is_some_and(|t| t.outputs.get(*vout as usize).is_some_and(|o| o.0.as_deref() == Some(&w.address))))
            }
            _ => Ok(false),
        };
        match checked {
            Ok(false) => {}
            Ok(true) => {
                trouble = Some("behind");
                continue;
            }
            Err(e) => {
                trouble = Some(e);
                continue;
            }
        }
        let (state, seen, by) = match v {
            Verdict::Ok(p) => ("ok", Some(p), None),
            Verdict::Differs(p) => ("differs", Some(p), None),
            Verdict::Moved(p, s) => ("moved", Some(p), Some(s)),
            Verdict::NotFound | Verdict::Elsewhere => ("not_found", None, None),
            Verdict::Ambiguous => ("ambiguous", None, None),
        };
        found.coins.push(Finding {
            id,
            checked_as: w.checked_as.clone(),
            state,
            confirmed: by.as_ref().map_or(seen.as_ref().is_some_and(|p| p.confirmed), |s| s.confirmed),
            time: by.as_ref().and_then(|s| s.time),
            seen_txid: by.map(|s| s.txid).or(seen.as_ref().map(|p| p.at.0.clone())),
            seen_sats: seen.map(|p| p.sats),
        });
    }
    trouble.map_or(Ok(new), Err)
}

fn still_on(tx: &Transaction<'_>, h: &str, u: &str, on_utc: &str) -> rusqlite::Result<bool> {
    tx.query_row("SELECT EXISTS (SELECT 1 FROM watchers WHERE household_id = ?1 AND user_id = ?2 AND on_utc = ?3)", [h, u, on_utc], |r| r.get(0))
}

/// Keeps what was found, and tells the person what is new since they went through the first check.
fn keep(tx: &Transaction<'_>, st: &State, h: &str, u: &str, on_utc: &str, now: &str, found: &Found) -> rusqlite::Result<()> {
    // Turned off meanwhile, or off and on again: these findings are nobody's.
    if !still_on(tx, h, u, on_utc)? {
        return Ok(());
    }
    tx.execute(
        "UPDATE watchers SET tried_utc = ?3, trouble = ?4, checked_utc = CASE WHEN ?4 IS NULL THEN ?3 ELSE checked_utc END WHERE household_id = ?1 AND user_id = ?2",
        params![h, u, now, found.trouble],
    )?;
    let reviewed: bool = tx.query_row("SELECT reviewed_utc IS NOT NULL FROM watchers WHERE household_id = ?1 AND user_id = ?2", [h, u], |r| r.get(0))?;
    let since = parse_utc(on_utc).map_or(i64::MAX, |t| t.unix_timestamp());
    // Something from before the watching began, on a coin added later, isn't news.
    let news = |time: Option<u64>| reviewed && time.is_none_or(|t| t as i64 >= since);
    // The coins as they are now: one may have been sold, changed or deleted while this was looking.
    let current: HashMap<String, String> = ground(tx, h, u)?.map(|g| g.coins.into_iter().map(|c| (c.coin.id, c.checked_as)).collect()).unwrap_or_default();
    tx.execute(
        "DELETE FROM coin_watch WHERE household_id = ?1 AND user_id = ?2 AND NOT EXISTS
         (SELECT 1 FROM utxos c WHERE c.id = utxo_id AND c.status = 'held' AND c.deleted_utc IS NULL AND c.owner_user_id = ?2)",
        [h, u],
    )?;
    let link = &st.cfg.public_url;
    for f in found.coins.iter().filter(|f| current.get(&f.id) == Some(&f.checked_as)) {
        // One event, however often its transaction is replaced: told as long as the mark stays.
        let told: Option<String> = tx.query_row("SELECT notified_utc FROM coin_watch WHERE utxo_id = ?1 AND state = 'moved'", [&f.id], |r| r.get(0)).optional()?.flatten();
        let tell = f.state == "moved" && told.is_none() && news(f.time);
        let told = if f.state != "moved" { None } else if tell { Some(now.to_string()) } else { told };
        tx.execute(
            "INSERT INTO coin_watch (utxo_id, household_id, user_id, checked_as, state, confirmed, seen_txid, seen_sats, checked_utc, notified_utc)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(utxo_id) DO UPDATE SET household_id = ?2, user_id = ?3, checked_as = ?4, state = ?5, confirmed = ?6, seen_txid = ?7, seen_sats = ?8, checked_utc = ?9, notified_utc = ?10",
            params![f.id, h, u, f.checked_as, f.state, f.confirmed, f.seen_txid, f.seen_sats.map(|s| s as i64), now, told],
        )?;
        if tell {
            // Many coins in one transaction are one event.
            emit(tx, st, u, MOVED, f.seen_txid.as_deref().unwrap_or(&f.id), &format!("A coin you are watching has moved. Open NoMoXcel to see which: {link}"))?;
        }
    }
    let taken = ground(tx, h, u)?.map(|g| g.taken).unwrap_or_default();
    for (address, new) in &found.addresses {
        let mut q = tx.prepare("SELECT txid, vout FROM watch_payments WHERE household_id = ?1 AND user_id = ?2 AND address = ?3")?;
        let listed: Vec<Point> = q.query_map([h, u, address], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        for (txid, vout) in listed.iter().filter(|at| !new.iter().any(|p| p.at == **at)) {
            tx.execute("DELETE FROM watch_payments WHERE household_id = ?1 AND user_id = ?2 AND txid = ?3 AND vout = ?4", params![h, u, txid, vout])?;
        }
        for p in new.iter().filter(|p| !taken.contains(&p.at)) {
            let tell = !listed.contains(&p.at) && news(p.time);
            tx.execute(
                "INSERT INTO watch_payments (household_id, user_id, txid, vout, address, amount_sats, confirmed, date, first_seen_utc, notified_utc)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(household_id, user_id, txid, vout) DO UPDATE SET confirmed = ?7, date = ?8",
                params![h, u, p.at.0, p.at.1, address, p.sats as i64, p.confirmed, p.time.map(|t| crate::import::map::utc(t)[..10].to_string()), now, tell.then_some(now)],
            )?;
            if tell {
                emit(tx, st, u, RECEIVED, &p.at.0, &format!("An address you are watching has received bitcoin. Open NoMoXcel to see it: {link}"))?;
            }
        }
    }
    Ok(())
}

// ---- Routes ----

/// `{on, reviewed, checking, tried_utc, checked_utc, trouble, coins, payments, unwatched, unchecked}`. The marks of
/// household coins are for everyone who sees the coin; the rest is the caller's own.
async fn get_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let st = s.clone();
    let v = s
        .db
        .read(move |tx| -> ApiResult<Value> {
            let h = household_tx(tx, &caller, &slug)?;
            let me = [h.id.as_str(), caller.user_id.as_str()];
            let mut v = tx
                .query_row("SELECT reviewed_utc IS NOT NULL, tried_utc, checked_utc, trouble FROM watchers WHERE household_id = ?1 AND user_id = ?2", me, |r| {
                    Ok(json!({"on": true, "reviewed": r.get::<_, bool>(0)?, "tried_utc": r.get::<_, Option<String>>(1)?, "checked_utc": r.get::<_, Option<String>>(2)?, "trouble": r.get::<_, Option<String>>(3)?}))
                })
                .optional()?
                .unwrap_or_else(|| json!({"on": false, "reviewed": false, "tried_utc": null, "checked_utc": null, "trouble": null}));
            v["checking"] = json!(tx.query_row("SELECT EXISTS (SELECT 1 FROM jobs WHERE status IN ('queued', 'running') AND dedupe_key LIKE ?1 || ':%')", [format!("{JOB}:{}:{}", me[0], me[1])], |r| r.get::<_, bool>(0))?);
            let mine = ground(tx, me[0], me[1])?;
            let mut marks: HashMap<String, (String, Value)> = HashMap::new();
            let mut q = tx.prepare("SELECT utxo_id, checked_as, state, confirmed, seen_txid, seen_sats, checked_utc FROM coin_watch WHERE household_id = ?1")?;
            let mut rows = q.query([me[0]])?;
            while let Some(r) = rows.next()? {
                let id: String = r.get(0)?;
                let mark = json!({"utxo_id": id, "state": r.get::<_, String>(2)?, "confirmed": r.get::<_, bool>(3)?, "seen_txid": r.get::<_, Option<String>>(4)?, "seen_sats": r.get::<_, Option<i64>>(5)?, "checked_utc": r.get::<_, String>(6)?});
                marks.insert(id, (r.get(1)?, mark));
            }
            let mut coins = vec![];
            for rec in visible_rows(tx, &st, &caller, me[0], "utxo", "r.status = 'held'", vec![], "r.created_utc, r.id")? {
                let as_now = format!(
                    "{} {} {}",
                    rec.str("address").and_then(tidy_address).unwrap_or_default(),
                    rec.fields["amount_sats"],
                    rec.str("txid").map(|t| format!("{t}:{}", rec.fields["vout"])).unwrap_or_default()
                );
                coins.extend(marks.remove(&rec.id).filter(|(a, _)| *a == as_now).map(|(_, m)| m));
            }
            let taken = mine.as_ref().map(|g| g.taken.clone()).unwrap_or_default();
            let mut q = tx.prepare(
                "SELECT txid, vout, address, amount_sats, confirmed, date FROM watch_payments
                 WHERE household_id = ?1 AND user_id = ?2 AND dismissed_utc IS NULL ORDER BY confirmed, date DESC, txid, vout",
            )?;
            let mut payments = vec![];
            let mut rows = q.query(me)?;
            while let Some(r) = rows.next()? {
                let at: Point = (r.get(0)?, r.get(1)?);
                if !taken.contains(&at) {
                    payments.push(json!({"txid": at.0, "vout": at.1, "address": r.get::<_, String>(2)?, "amount_sats": r.get::<_, i64>(3)?, "confirmed": r.get::<_, bool>(4)?, "date": r.get::<_, Option<String>>(5)?}));
                }
            }
            v["payments"] = json!(payments);
            let marked: HashSet<&str> = coins.iter().filter_map(|m| m["utxo_id"].as_str()).collect();
            // Those with an address Mempool gave no answer for yet, or can't.
            v["unchecked"] = mine.iter().flat_map(|g| &g.coins).filter(|c| !marked.contains(c.coin.id.as_str())).map(|c| json!(c.coin.id)).collect();
            v["unwatched"] = json!(mine.as_ref().map(|g| &g.unwatched).into_iter().flatten().collect::<Vec<_>>());
            v["coins"] = json!(coins);
            Ok(v)
        })
        .await?;
    Ok(Json(v).into_response())
}

/// `{on}`. Off forgets everything found, at once.
async fn put_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>, b: Bytes) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    only(&m, &["on"])?;
    let on = m.get("on").and_then(Value::as_bool).ok_or_else(|| invalid("on"))?;
    let now = s.now();
    s.db.write(move |tx| -> ApiResult<()> {
        let h = household_tx(tx, &caller, &slug)?;
        if !on {
            tx.execute("DELETE FROM watchers WHERE household_id = ?1 AND user_id = ?2", [&h.id, &caller.user_id])?;
            return Ok(());
        }
        let new = tx.execute("INSERT OR IGNORE INTO watchers (household_id, user_id, on_utc) VALUES (?1, ?2, ?3)", params![h.id, caller.user_id, now])? == 1;
        if new {
            check_now(tx, &now, &h.id, &caller.user_id)?;
        }
        Ok(())
    })
    .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn check_now(tx: &Transaction<'_>, now: &str, h: &str, u: &str) -> rusqlite::Result<()> {
    enqueue(tx, now, JOB, Some(&format!("{JOB}:{h}:{u}:now")), &json!({"household_id": h, "user_id": u}), None)?;
    Ok(())
}

async fn check_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let now = s.now();
    s.db.write(move |tx| -> ApiResult<()> {
        let h = household_tx(tx, &caller, &slug)?;
        watcher(tx, &h.id, &caller.user_id)?;
        Ok(check_now(tx, &now, &h.id, &caller.user_id)?)
    })
    .await?;
    Ok(StatusCode::ACCEPTED.into_response())
}

fn watcher(tx: &Transaction<'_>, h: &str, u: &str) -> ApiResult<()> {
    let on: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM watchers WHERE household_id = ?1 AND user_id = ?2)", [h, u], |r| r.get(0))?;
    on.then_some(()).ok_or(ApiError::NotFound)
}

/// The person has gone through the first check: from now on, what changes is news.
async fn reviewed_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let now = s.now();
    s.db.write(move |tx| -> ApiResult<()> {
        let h = household_tx(tx, &caller, &slug)?;
        watcher(tx, &h.id, &caller.user_id)?;
        // Not before there was one.
        let n = tx.execute(
            "UPDATE watchers SET reviewed_utc = coalesce(reviewed_utc, ?3) WHERE household_id = ?1 AND user_id = ?2 AND checked_utc IS NOT NULL",
            params![h.id, caller.user_id, now],
        )?;
        if n == 0 {
            return Err(ApiError::Conflict);
        }
        tx.execute("UPDATE coin_watch SET notified_utc = ?3 WHERE household_id = ?1 AND user_id = ?2 AND state = 'moved' AND notified_utc IS NULL", params![h.id, caller.user_id, now])?;
        Ok(())
    })
    .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Takes a payment off the list. It stays off for as long as it is unspent.
async fn dismiss_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, txid, vout)): Path<(String, String, u32)>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let now = s.now();
    let n = s
        .db
        .write(move |tx| -> ApiResult<usize> {
            let h = household_tx(tx, &caller, &slug)?;
            Ok(tx.execute(
                "UPDATE watch_payments SET dismissed_utc = ?5 WHERE household_id = ?1 AND user_id = ?2 AND txid = ?3 AND vout = ?4 AND dismissed_utc IS NULL",
                params![h.id, caller.user_id, txid, vout, now],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `{status, move}`: the transaction that spent one of the caller's coins, matched to their records as
/// catching up does, to record from. Saves nothing.
async fn move_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, txid)): Path<(String, String)>, chain: Chain) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    if !is_txid(&txid) {
        return Err(ApiError::NotFound);
    }
    let (st, id) = (s.clone(), txid.clone());
    let (records, setups, mut addresses) = s
        .db
        .write(move |tx| -> ApiResult<_> {
            let h = household_tx(tx, &caller, &slug)?;
            // Only what the watching found can be asked about.
            let mine: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM coin_watch WHERE household_id = ?1 AND user_id = ?2 AND state = 'moved' AND seen_txid = ?3)",
                [&h.id, &caller.user_id, &id],
                |r| r.get(0),
            )?;
            if !mine {
                return Err(ApiError::NotFound);
            }
            let mut known = Addresses::new();
            for rec in visible_rows(tx, &st, &caller, &h.id, "utxo", "r.wallet_id IS NOT NULL AND r.address IS NOT NULL", vec![], "r.created_utc, r.id")? {
                known.extend(rec.str("address").and_then(tidy_address).zip(rec.str("wallet_id").map(str::to_string)));
            }
            Ok((my_records(tx, &st, &caller, &h)?, open_setups(tx, &st, &caller, &h)?, known))
        })
        .await?;
    let t = match chain.tx(&s, &txid).await {
        Ok(t) => t,
        Err(why) => return Ok(Json(json!({"status": why, "move": null})).into_response()),
    };
    let went: HashSet<&String> = t.outputs.iter().filter_map(|o| o.0.as_ref()).collect();
    for (wallet, setup) in setups.iter().filter_map(|(w, s)| Some((w, s.as_ref()?))) {
        for a in (0..setup.branches()).flat_map(|b| (0..KNOWN_ADDRESSES).filter_map(move |i| setup.address(b, i))) {
            if went.contains(&a) {
                addresses.insert(a, wallet.clone());
            }
        }
    }
    let found = trace::moves(&HashMap::from([(txid, t)]), &addresses, &records);
    Ok(Json(json!({"status": "ok", "move": found.first()})).into_response())
}
