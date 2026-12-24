//! Bitcoin prices (SCHEMA §6): the crate's hourly price, and one price for each past day. The
//! requests are the same for everyone and say nothing about what anyone holds.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Query, State as AxState};
use axum::http::Method;
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::{params, Connection, Transaction};
use serde_json::{json, Value};

pub use homebrew_server::bitcoin::Prices;
use homebrew_server::bitcoin::{current, dollars, job, producer, JOB};
use homebrew_server::jobs::{commit, enqueue, exists, handler, JobCtx, JobError, JobHandler};
use homebrew_server::routes::{Access, RouteTable, Scope};
use homebrew_server::server::SchedulerProducer;
use homebrew_server::{ApiError, ApiResult, App, State};

use crate::exact::Exact;
use crate::import::map::{is_day, utc};
use crate::types::invalid;

const DAILY: &str = "btc_daily";
const HISTORY: &str = "/api/v1/historical-price?currency=USD";
/// All of Mempool's history was 1.2 MB at the end of 2026, and grows by an hour at a time.
const MAX_HISTORY_BODY: usize = 16 * 1024 * 1024;
/// A price every fourth day up to 8 April 2026, from the current app.
const BUNDLED: &str = include_str!("../assets/btc_usd_history_baseline.json");
const DAY: u64 = 86_400;

/// Switches both jobs on.
pub fn add(a: &mut App, prices: Prices) {
    a.jobs.push((JOB, job(prices.clone(), None)));
    a.jobs.push((DAILY, daily(prices.clone())));
    a.scheduler.push(producer(&prices, Arc::new(wanted)));
    a.scheduler.push(daily_producer(prices.off));
}

pub fn register(t: &mut RouteTable) {
    t.add(Method::GET, "/btc/price", Access::Token(Scope::Read), price_route);
    t.add(Method::GET, "/btc/history", Access::Token(Scope::Read), history_route);
}

/// Nobody is asked before there is something to value.
fn wanted(tx: &Transaction<'_>) -> rusqlite::Result<bool> {
    tx.query_row("SELECT EXISTS (SELECT 1 FROM purchases) OR EXISTS (SELECT 1 FROM utxos)", [], |r| r.get(0))
}

fn date(day: u64) -> String {
    utc(day * DAY)[..10].to_string()
}

/// (day number since 1970, price) for each row that ships with the app.
fn bundled() -> Vec<(u64, String)> {
    let rows: Vec<(u64, Value)> = serde_json::from_str(BUNDLED).expect("the bundled price history is JSON");
    rows.into_iter().filter_map(|(ms, usd)| Some((ms / 1000 / DAY, dollars(&usd)?))).collect()
}

/// The price each day closed at: its last one, and only once the source has a later day's too, so a
/// source that fell behind doesn't pass off a morning's price as the close.
fn closes(body: &[u8]) -> BTreeMap<u64, String> {
    let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let mut last: BTreeMap<u64, (u64, String)> = BTreeMap::new();
    for p in v["prices"].as_array().into_iter().flatten() {
        let (Some(at), Some(usd)) = (p["time"].as_u64().filter(|t| *t < 1 << 40), dollars(&p["USD"])) else { continue };
        let day = last.entry(at / DAY).or_insert((at, usd.clone()));
        if at >= day.0 {
            *day = (at, usd);
        }
    }
    last.pop_last();
    last.into_iter().map(|(day, (_, usd))| (day, usd)).collect()
}

/// Days up to yesterday, after the bundled ones, that have no price yet.
fn missing(conn: &Connection, today: u64) -> rusqlite::Result<Vec<u64>> {
    let from = bundled().last().map_or(today, |(d, _)| d + 1);
    let mut have = conn.prepare("SELECT 1 FROM btc_daily_prices WHERE date = ?1")?;
    (from..today).filter_map(|d| have.exists([date(d)]).map(|h| (!h).then_some(d)).transpose()).collect()
}

fn keep(tx: &Transaction<'_>, days: &BTreeMap<u64, String>, before: u64, source: &str) -> rusqlite::Result<()> {
    let mut put = tx.prepare("INSERT OR IGNORE INTO btc_daily_prices (date, usd, source) VALUES (?1, ?2, ?3)")?;
    for (d, usd) in days.range(..before) {
        put.execute(params![date(*d), usd, source])?;
    }
    Ok(())
}

fn daily(prices: Prices) -> JobHandler {
    handler(move |ctx: JobCtx| {
        let prices = prices.clone();
        async move {
            let failed = |e: homebrew_server::db::DbError| JobError::Transient(e.to_string());
            let today = ctx.state.clock.unix().max(0) as u64 / DAY;
            let mut left = ctx.state.db.read(move |tx| Ok::<_, homebrew_server::db::DbError>(missing(tx, today)?)).await.map_err(failed)?;
            let mut got = vec![];
            for s in prices.mempools(HISTORY) {
                if left.is_empty() {
                    break;
                }
                let days = prices.ask(&ctx.state, &s, MAX_HISTORY_BODY).await.map(|b| closes(&b)).unwrap_or_default();
                if days.is_empty() {
                    tracing::warn!("no past bitcoin prices from {}", s.name);
                    continue;
                }
                left.retain(|d| !days.contains_key(d));
                got.push((days, s.name));
            }
            if got.is_empty() && !left.is_empty() {
                return Err(JobError::Transient("no past bitcoin prices from anyone".into()));
            }
            // Days nobody had are asked for again tomorrow.
            commit(&ctx, move |tx| got.iter().try_for_each(|(days, source)| keep(tx, days, today, source)).map_err(|e| JobError::Transient(e.to_string()))).await
        }
    })
}

/// Loads the bundled prices once, then queues the job once a UTC day, from two in the morning so
/// that the day before is complete everywhere.
fn daily_producer(off: bool) -> SchedulerProducer {
    Arc::new(move |_: &State, tx: &Transaction<'_>, now| {
        if !tx.prepare("SELECT 1 FROM btc_daily_prices LIMIT 1")?.exists([])? {
            keep(tx, &bundled().into_iter().collect(), u64::MAX, "bundled")?;
        }
        if off || !wanted(tx)? || now.hour() < 2 {
            return Ok(());
        }
        let now = homebrew_server::clock::fmt_utc(now);
        let key = format!("{DAILY}:{}", &now[..10]);
        if !exists(tx, &key)? {
            enqueue(tx, &now, DAILY, Some(&key), &json!({}), None)?;
        }
        Ok(())
    })
}

/// The last price, as shown and to count with.
pub fn now(conn: &Connection) -> rusqlite::Result<Option<(Value, Exact)>> {
    Ok(current(conn)?.and_then(|mut p| {
        let usd = p["usd"].as_str().and_then(Exact::parse)?;
        p["usd"] = json!(usd.rounded(2));
        Some((p, usd))
    }))
}

/// `404` until a first price has come in; after that the last one, with its time, however old.
async fn price_route(AxState(s): AxState<State>) -> ApiResult<Response> {
    let p = s.db.read(|tx| -> ApiResult<_> { Ok(now(tx)?) }).await?;
    Ok(Json(p.ok_or(ApiError::NotFound)?.0).into_response())
}

/// `{days: [{date, usd}]}`, oldest first, from the day `from` names (default: all).
async fn history_route(AxState(s): AxState<State>, Query(q): Query<BTreeMap<String, String>>) -> ApiResult<Response> {
    let from = q.get("from").cloned().unwrap_or_default();
    if q.contains_key("from") && !is_day(&from) {
        return Err(invalid("from"));
    }
    let days = s
        .db
        .read(move |tx| -> ApiResult<Vec<Value>> {
            let mut st = tx.prepare("SELECT date, usd FROM btc_daily_prices WHERE date >= ?1 ORDER BY date")?;
            let rows = st.query_map([from], |r| Ok(json!({"date": r.get::<_, String>(0)?, "usd": r.get::<_, String>(1)?})))?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .await?;
    Ok(Json(json!({"days": days})).into_response())
}
