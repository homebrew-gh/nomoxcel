//! Finding and checking transaction ids on the household's own Mempool (SCHEMA §6.1).
//!
//! These requests name an address or a transaction, which shows whose coins they are. So they go only
//! to the Mempool the admin set, only when it is at a local address, and only because a person asked.
//! There is no fallback, no redirect is followed, and nothing here is saved or logged.

use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path, State as AxState};
use axum::http::Method;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use reqwest::Url;
use rusqlite::params_from_iter;
use rusqlite::types::Value as SqlValue;
use serde_json::{json, Value};

use homebrew_server::accounts::household_tx;
use homebrew_server::auth::Caller;
use homebrew_server::outbound::{ip_allowed, Allow, Outbound};
use homebrew_server::records::{self, Record};
use homebrew_server::routes::{Access, Ctx, RouteTable};
use homebrew_server::{ApiError, ApiResult, State};

use crate::import::map::utc;
use crate::types::{is_txid, sats_of};

/// Ten transactions, each with up to thousands of inputs.
const MAX_BODY: usize = 32 * 1024 * 1024;
/// Mempool answers ten transactions at a time on an Electrum server, more on others.
const PAGE: usize = 10;
const MOST_PAGES: usize = 20;
/// No further page is asked for after this long.
const LONG_ENOUGH: Duration = Duration::from_secs(45);

/// Why there is no answer, in the word the app gets.
pub type Miss = &'static str;
/// The status and body of an answer.
pub type Answer = Pin<Box<dyn Future<Output = Result<(u16, Vec<u8>), Miss>> + Send>>;
/// How Mempool is asked. Tests put a pretend one here.
pub type Fetch = Arc<dyn Fn(&State, Url) -> Answer + Send + Sync>;

#[derive(Clone)]
pub struct Chain {
    base: Option<String>,
    /// Where a browser can open the same Mempool.
    web: Vec<String>,
    fetch: Fetch,
    seen: Arc<Mutex<Seen>>,
}

/// What Mempool said lately, in memory only: a look at a whole wallet asks a lot, and asks it again
/// after each move that is recorded.
#[derive(Default)]
struct Seen {
    txs: HashMap<String, Arc<Tx>>,
    order: VecDeque<String>,
    addresses: HashMap<String, (Instant, Vec<Arc<Tx>>, bool)>,
    /// For watching: what Mempool counted at an address when its transactions were last read.
    watched: HashMap<String, (Instant, Value, Vec<Arc<Tx>>)>,
}
const KEPT_TXS: usize = 20_000;
/// An address's payments are asked for anew after this long.
const FRESH: Duration = Duration::from_secs(600);

/// A watched address that looks the same is read in full anyway after this long.
const READ_ANYWAY: Duration = Duration::from_secs(86_400);

/// An output that a transaction spends. Mempool may leave out where it was and what it held.
#[derive(Clone, Debug, PartialEq)]
pub struct Spent {
    pub txid: String,
    pub vout: u32,
    pub address: Option<String>,
    pub sats: Option<u64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tx {
    pub txid: String,
    pub confirmed: bool,
    pub height: Option<u64>,
    pub time: Option<u64>,
    pub inputs: Vec<Spent>,
    pub outputs: Vec<(Option<String>, u64)>,
}

impl Tx {
    fn read(v: &Value) -> Option<Tx> {
        let address = |o: &Value| o["scriptpubkey_address"].as_str().map(str::to_string);
        let inputs = v["vin"].as_array()?.iter().map(|i| {
            // A miner's reward spends nothing.
            let txid = i["txid"].as_str().filter(|t| is_txid(t))?.to_string();
            Some(Spent { txid, vout: u32::try_from(i["vout"].as_u64()?).ok()?, address: address(&i["prevout"]), sats: i["prevout"]["value"].as_u64() })
        });
        Some(Tx {
            txid: txid_of(v)?,
            confirmed: v["status"]["confirmed"] == true,
            height: v["status"]["block_height"].as_u64(),
            time: v["status"]["block_time"].as_u64().filter(|t| *t < 1 << 40),
            inputs: if v["vin"].as_array()?.iter().any(|i| i["is_coinbase"] == true) { vec![] } else { inputs.collect::<Option<_>>()? },
            outputs: v["vout"].as_array()?.iter().map(|o| Some((address(o), o["value"].as_u64()?))).collect::<Option<_>>()?,
        })
    }

    pub fn date(&self) -> Option<String> {
        self.time.map(|t| utc(t)[..10].to_string())
    }

    /// Every input says what it held.
    pub fn whole(&self) -> bool {
        self.inputs.iter().all(|i| i.sats.is_some())
    }
}

impl Chain {
    /// The Mempool at `url`, which a browser opens at one of `web` (or at `url`, when none is given).
    pub fn new(url: Option<&str>, web: &[String]) -> Self {
        let tidy = |u: &str| Url::parse(u.trim()).ok().filter(|p| matches!(p.scheme(), "http" | "https")).map(|_| u.trim().trim_end_matches('/').to_string());
        let base = url.and_then(tidy);
        let given = if web.is_empty() { base.iter().cloned().collect() } else { web.to_vec() };
        let web = given.iter().filter_map(|u| tidy(u)).filter(|u| opens_own(u)).collect();
        Chain { base, web, fetch: Arc::new(ask), seen: Arc::default() }
    }

    /// As `<APP>_MEMPOOL_URL` and `<APP>_MEMPOOL_WEB_URLS` (separated by commas) say.
    pub fn from_env(prefix: &str) -> Self {
        let get = |k: &str| std::env::var(format!("{prefix}_{k}")).unwrap_or_default();
        let web: Vec<String> = get("MEMPOOL_WEB_URLS").split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect();
        Self::new(Some(&get("MEMPOOL_URL")), &web)
    }

    pub fn with_fetch(mut self, fetch: Fetch) -> Self {
        self.fetch = fetch;
        self
    }

    /// The JSON at `tail`. Which of the two paths a Mempool answers at depends on how it is set up.
    async fn get(&self, st: &State, tail: &str) -> Result<Value, Miss> {
        let base = self.base.as_deref().ok_or("no_mempool")?;
        for api in ["/api/v1", "/api"] {
            let url = Url::parse(&format!("{base}{api}{tail}")).map_err(|_| "no_mempool")?;
            return match (self.fetch)(st, url).await? {
                (200, body) => serde_json::from_slice(&body).map_err(|_| "unreachable"),
                (404, _) => continue,
                (405, _) => Err("unsupported"),
                (400, _) => Err("not_an_address"),
                (413, _) => Err("too_many"),
                _ => Err("unreachable"),
            };
        }
        Err("not_found")
    }

    fn keep(&self, tx: Tx) -> Arc<Tx> {
        let tx = Arc::new(tx);
        // One in no block yet can still change, or go.
        if tx.confirmed && tx.whole() {
            let mut s = self.seen.lock().unwrap();
            if s.txs.insert(tx.txid.clone(), tx.clone()).is_none() {
                s.order.push_back(tx.txid.clone());
                if s.order.len() > KEPT_TXS {
                    if let Some(old) = s.order.pop_front() {
                        s.txs.remove(&old);
                    }
                }
            }
        }
        tx
    }

    pub fn known(&self, txid: &str) -> Option<Arc<Tx>> {
        self.seen.lock().unwrap().txs.get(txid).cloned()
    }

    /// One transaction, with what each input held: a list of an address's transactions leaves that
    /// out after the first dozen inputs.
    pub async fn tx(&self, st: &State, txid: &str) -> Result<Arc<Tx>, Miss> {
        if let Some(t) = self.known(txid) {
            return Ok(t);
        }
        let v = self.get(st, &format!("/tx/{txid}")).await.map_err(|e| if e == "not_an_address" { "unreachable" } else { e })?;
        Ok(self.keep(Tx::read(&v).filter(|t| t.txid == txid).ok_or("unreachable")?))
    }

    /// Whether an address was asked about lately, so asking again costs nothing.
    pub fn is_fresh(&self, address: &str) -> bool {
        self.seen.lock().unwrap().addresses.get(address).is_some_and(|(at, _, _)| at.elapsed() < FRESH)
    }

    /// Forgets what addresses were paid, for a person who asks to look again.
    pub fn look_again(&self) {
        self.seen.lock().unwrap().addresses.clear();
    }

    /// An address's transactions, and whether that is all of them.
    pub async fn history(&self, st: &State, address: &str) -> Result<(Vec<Arc<Tx>>, bool), Miss> {
        if self.is_fresh(address) {
            if let Some((_, txs, all)) = self.seen.lock().unwrap().addresses.get(address) {
                return Ok((txs.clone(), *all));
            }
        }
        let (raw, all) = self.transactions(st, address).await?;
        let read: Vec<Option<Tx>> = raw.iter().map(Tx::read).collect();
        let all = all && read.iter().all(Option::is_some);
        let txs: Vec<Arc<Tx>> = read.into_iter().flatten().map(|t| self.keep(t)).collect();
        let mut s = self.seen.lock().unwrap();
        if s.addresses.len() > KEPT_TXS {
            s.addresses.clear();
        }
        s.addresses.insert(address.to_string(), (Instant::now(), txs.clone(), all));
        Ok((txs, all))
    }

    /// When the newest block Mempool knows was made, in seconds since 1970.
    pub async fn newest_block(&self, st: &State) -> Result<u64, Miss> {
        let v = self.get(st, "/blocks").await.map_err(|e| if e == "not_found" { "unsupported" } else { e })?;
        v.as_array().into_iter().flatten().filter_map(|b| b["timestamp"].as_u64()).max().ok_or("unreachable")
    }

    /// A transaction as Mempool knows it now, whatever it said before. None: it doesn't.
    pub async fn tx_now(&self, st: &State, txid: &str) -> Result<Option<Tx>, Miss> {
        match self.get(st, &format!("/tx/{txid}")).await {
            Ok(v) => Tx::read(&v).filter(|t| t.txid == txid).map(Some).ok_or("unreachable"),
            Err("not_found") => Ok(None),
            Err("not_an_address") => Err("unreachable"),
            Err(e) => Err(e),
        }
    }

    /// An address's transactions as they are now, and whether that is all of them. Its counts are
    /// asked for first: when nothing waits and they are as before, so are its transactions.
    pub async fn watch(&self, st: &State, address: &str) -> Result<(Vec<Arc<Tx>>, bool), Miss> {
        let v = self.get(st, &format!("/address/{address}")).await.map_err(|e| if e == "not_found" { "unsupported" } else { e })?;
        let counts = json!([v["chain_stats"], v["mempool_stats"]]);
        let settled = v["chain_stats"]["tx_count"].is_u64() && v["mempool_stats"]["tx_count"] == 0;
        if settled {
            if let Some((at, before, txs)) = self.seen.lock().unwrap().watched.get(address) {
                if *before == counts && at.elapsed() < READ_ANYWAY {
                    return Ok((txs.clone(), true));
                }
            }
        }
        let (raw, all) = self.transactions(st, address).await?;
        let read: Vec<Option<Tx>> = raw.iter().map(Tx::read).collect();
        let all = all && read.iter().all(Option::is_some);
        let txs: Vec<Arc<Tx>> = read.into_iter().flatten().map(|t| self.keep(t)).collect();
        let mut s = self.seen.lock().unwrap();
        if settled && all && txs.iter().all(|t| t.confirmed) && v["chain_stats"]["tx_count"] == txs.len() {
            if s.watched.len() > KEPT_TXS {
                s.watched.clear();
            }
            s.watched.insert(address.to_string(), (Instant::now(), counts, txs.clone()));
        } else {
            s.watched.remove(address);
        }
        Ok((txs, all))
    }

    /// Every transaction of an address, newest first, and whether that is all of them.
    async fn transactions(&self, st: &State, address: &str) -> Result<(Vec<Value>, bool), Miss> {
        let (mut all, mut seen, started) = (vec![], HashSet::new(), Instant::now());
        let mut after = String::new();
        for _ in 0..MOST_PAGES {
            if started.elapsed() > LONG_ENOUGH {
                break;
            }
            let page = self.get(st, &format!("/address/{address}/txs{after}")).await.map_err(|e| if e == "not_found" { "unsupported" } else { e })?;
            let Value::Array(page) = page else { return Err("unreachable") };
            let (len, last) = (page.len(), page.last().and_then(txid_of));
            let before = all.len();
            all.extend(page.into_iter().filter(|t| txid_of(t).is_some_and(|id| seen.insert(id))));
            if len < PAGE {
                return Ok((all, true));
            }
            match last {
                Some(id) if all.len() > before => after = format!("?after_txid={id}"),
                _ => break,
            }
        }
        Ok((all, false))
    }
}

/// Whether a browser would open the person's own Mempool there: not the public one, and not a name
/// that only StartOS packages have for each other.
fn opens_own(url: &str) -> bool {
    let host = Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase)).unwrap_or_default();
    !(host.is_empty() || host == "mempool.space" || host.ends_with(".mempool.space") || host.ends_with(".startos"))
}

/// One request, to a local address the admin allowed, without following where it points.
fn ask(st: &State, url: Url) -> Answer {
    let allow = Allow::parse(&st.cfg.outbound_allow);
    Box::pin(async move {
        let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']).to_ascii_lowercase();
        let port = url.port_or_known_default().unwrap_or(80);
        let found: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port)).await.map_err(|_| "unreachable")?.collect();
        let local = |ip: IpAddr| !ip_allowed(ip) && (allow.hosts.contains(&host) || allow.nets.iter().any(|n| n.contains(&ip.to_canonical())));
        let at: Vec<SocketAddr> = found.into_iter().filter(|a| local(a.ip())).collect();
        if at.is_empty() {
            tracing::warn!(target: "outbound", "no lookup: the Mempool set isn't at a local address the outbound allowlist names");
            return Err("not_local");
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(&host, &at)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "unreachable")?;
        // The error is not logged as it is: it names the address looked up.
        let r = client.get(url).send().await.map_err(|e| {
            tracing::warn!(target: "outbound", "lookup failed: {}", e.without_url());
            "unreachable"
        })?;
        let status = r.status().as_u16();
        if status != 200 {
            tracing::warn!(target: "outbound", "lookup answered {status}");
            return Ok((status, vec![]));
        }
        Ok((status, Outbound::body_capped(r, MAX_BODY).await.map_err(|_| "unreachable")?))
    })
}

fn txid_of(tx: &Value) -> Option<String> {
    tx["txid"].as_str().filter(|t| is_txid(t)).map(str::to_string)
}
fn day_of(tx: &Value) -> Option<String> {
    tx["status"]["block_time"].as_u64().filter(|t| *t < 1 << 40).map(|t| utc(t)[..10].to_string())
}
/// The address as Mempool writes it, when it could be one. Nothing else is put in a request.
pub fn tidy_address(a: &str) -> Option<String> {
    let a = a.trim();
    let ok = (14..=100).contains(&a.len()) && a.bytes().all(|b| b.is_ascii_alphanumeric());
    ok.then(|| if a.to_ascii_lowercase().starts_with("bc1") { a.to_ascii_lowercase() } else { a.to_string() })
}

/// The payments to `address`, the likeliest first. One is `exact` when it is the only one of the
/// coin's amount that no other coin has, and every payment was read.
fn matches(txs: &[Value], complete: bool, address: &str, sats: u64, in_use: &HashSet<(String, u64)>) -> Vec<Value> {
    let mut found = vec![];
    for tx in txs {
        let Some(id) = txid_of(tx) else { continue };
        for (vout, o) in tx["vout"].as_array().into_iter().flatten().enumerate() {
            if let (Some(address_paid), Some(v)) = (o["scriptpubkey_address"].as_str(), o["value"].as_u64()) {
                if address_paid == address {
                    found.push((id.clone(), vout as u64, v, day_of(tx), in_use.contains(&(id.clone(), vout as u64))));
                }
            }
        }
    }
    let fits = |v: u64, used: bool| v == sats && !used;
    let only_one = complete && found.iter().filter(|f| fits(f.2, f.4)).count() == 1;
    found.sort_by_key(|f| (f.4, f.2.abs_diff(sats)));
    found
        .into_iter()
        .map(|(txid, vout, v, date, used)| json!({"txid": txid, "vout": vout, "amount_sats": v, "date": date, "exact": only_one && fits(v, used), "in_use": used}))
        .collect()
}

pub fn register(t: &mut RouteTable, chain: &Chain) {
    let c = chain.clone();
    t.add(Method::GET, "/households/{slug}/utxos/{id}/txid-suggestions", Access::Session, move |s, x, p| suggestions_route(s, x, p, c.clone()));
    let c = chain.clone();
    t.add(Method::GET, "/households/{slug}/utxos/{id}/txid-check", Access::Session, move |s, x, p| check_route(s, x, p, c.clone()));
    let about = json!({"lookups": chain.base.is_some(), "web_urls": chain.web});
    t.add(Method::GET, "/btc/mempool", Access::Session, move || {
        let about = about.clone();
        async move { Json(about) }
    });
}

/// The coin, for someone who may edit it, and the outputs the other coins they can see are at.
async fn coin_for(s: &State, caller: Caller, slug: String, id: String) -> ApiResult<(Record, HashSet<(String, u64)>)> {
    let st = s.clone();
    s.db.read(move |tx| -> ApiResult<_> {
        let h = household_tx(tx, &caller, &slug)?;
        let coin = records::visible_in(tx, &caller, &h, st.app.record("utxo").expect("registered type"), &id)?;
        if !h.role.writes() || (coin.owner_user_id != caller.user_id && coin.visibility != "household") {
            return Err(ApiError::Forbidden);
        }
        let (vis, vp) = records::visible_clause(&caller);
        let mut args = vec![SqlValue::Text(h.id.clone()), SqlValue::Text(coin.id.clone())];
        args.extend(vp);
        let mut q = tx.prepare(&format!("SELECT r.txid, r.vout FROM utxos r WHERE r.household_id = ? AND r.id <> ? AND r.txid IS NOT NULL AND r.vout IS NOT NULL AND r.deleted_utc IS NULL AND {vis}"))?;
        let others = q.query_map(params_from_iter(args), |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as u64)))?.collect::<Result<_, _>>()?;
        Ok((coin, others))
    })
    .await
}

type At = Path<HashMap<String, String>>;
fn slug_and_id(p: &HashMap<String, String>) -> (String, String) {
    let get = |k: &str| p.get(k).cloned().unwrap_or_default();
    (get("slug"), get("id"))
}

/// `{status, complete, matches: [{txid, vout, amount_sats, date, exact, in_use}]}`. Saves nothing.
async fn suggestions_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(p): At, chain: Chain) -> ApiResult<Response> {
    let (slug, id) = slug_and_id(&p);
    let (coin, in_use) = coin_for(&s, ctx.caller()?.clone(), slug, id).await?;
    let found = async {
        let saved = coin.str("address").filter(|a| !a.trim().is_empty()).ok_or("no_address")?;
        let address = tidy_address(saved).ok_or("not_an_address")?;
        let (txs, complete) = chain.transactions(&s, &address).await?;
        Ok::<_, Miss>((matches(&txs, complete, &address, sats_of(&coin.fields, "amount_sats"), &in_use), complete))
    };
    let v = match found.await {
        Ok((m, complete)) => json!({"status": "ok", "complete": complete, "matches": m}),
        Err(why) => json!({"status": why, "complete": false, "matches": []}),
    };
    Ok(Json(v).into_response())
}

/// `{status, confirmed, date, amount_sats, same_amount, same_address}` for the coin's saved txid.
async fn check_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(p): At, chain: Chain) -> ApiResult<Response> {
    let (slug, id) = slug_and_id(&p);
    let (coin, _) = coin_for(&s, ctx.caller()?.clone(), slug, id).await?;
    let looked = async {
        let txid = coin.str("txid").ok_or("no_txid")?;
        let tx = chain.get(&s, &format!("/tx/{txid}")).await.map_err(|e| if e == "not_an_address" { "unreachable" } else { e })?;
        if txid_of(&tx).as_deref() != Some(txid) {
            return Err("unreachable");
        }
        let out = &tx["vout"][coin.fields["vout"].as_u64().unwrap_or(u64::MAX) as usize];
        let v = out["value"].as_u64().ok_or("no_output")?;
        let address = coin.str("address").and_then(tidy_address);
        Ok::<_, Miss>(json!({
            "status": "ok",
            "date": day_of(&tx),
            "confirmed": tx["status"]["confirmed"] == true,
            "amount_sats": v,
            "same_amount": v == sats_of(&coin.fields, "amount_sats"),
            "same_address": address.map(|a| out["scriptpubkey_address"] == json!(a)),
        }))
    };
    Ok(Json(looked.await.unwrap_or_else(|why| json!({"status": why}))).into_response())
}
