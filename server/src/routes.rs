//! NoMoXcel's own routes (SCHEMA §3.2, §3.3). Each answers only from records the caller can see
//! (B §16 rule 2).

use std::collections::{BTreeMap, HashMap};

use axum::body::Bytes;
use axum::extract::{Path, Query, State as AxState};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Transaction};
use serde_json::{json, Map, Value};

use homebrew_server::accounts::{household_tx, Household};
use homebrew_server::auth::{Caller, CallerKind};
use homebrew_server::records::{self, Created, Record};
use homebrew_server::routes::{json_object, Access, Ctx, RouteTable, Scope};
use homebrew_server::{ApiError, ApiResult, State};

use crate::coins;
use crate::exact::Exact;
use crate::lots::Coin;
use crate::ops::{only, Done, Op, MOST};
use crate::summary::{totals, totals_for_year, Totals};
use crate::types::{invalid, sats_of, visible_record, visible_rows, year, Operating, Owner};

type Q = Query<HashMap<String, String>>;

/// Types with their own delete and restore, which first check that nothing uses the record.
const GUARDED: &[(&str, &str)] = &[("wallet", "wallets"), ("fund", "funds"), ("purchase", "purchases"), ("utxo", "utxos")];

pub fn register(t: &mut RouteTable) {
    let write = Access::Token(Scope::Write);
    t.add(Method::POST, "/households/{slug}/utxos/assign", write, |s, c, p, b| make_route(s, c, p, b, |op, m| op.assign(m)));
    t.add(Method::POST, "/households/{slug}/spends", write, |s, c, p, b| make_route(s, c, p, b, |op, m| op.spend(m)));
    t.add(Method::POST, "/households/{slug}/transfers", write, |s, c, p, b| make_route(s, c, p, b, |op, m| op.transfer(m)));
    t.add(Method::POST, "/households/{slug}/purchases/batch", write, |s, c, p, b| make_route(s, c, p, b, batch));
    t.add(Method::POST, "/households/{slug}/tax-profiles", write, |s, c, p, b| make_route(s, c, p, b, tax_profile));
    t.add(Method::POST, "/households/{slug}/utxos/{id}/link", write, |s, c, p, b| change_route(s, c, p, b, |op, id, m| op.link(id, m)));
    t.add(Method::POST, "/households/{slug}/utxos/{id}/split", write, |s, c, p, b| change_route(s, c, p, b, |op, id, m| op.split(id, m)));
    t.add(Method::POST, "/households/{slug}/utxos/{id}/correct-amount", write, |s, c, p, b| change_route(s, c, p, b, |op, id, m| op.correct_amount(id, m)));
    t.add(Method::POST, "/households/{slug}/spends/{id}/undo", write, |s, c, p, b| change_route(s, c, p, b, |op, id, m| op.undo_spend(id, m)));
    t.add(Method::POST, "/households/{slug}/transfers/{id}/undo", write, |s, c, p, b| change_route(s, c, p, b, |op, id, m| op.undo_transfer(id, m)));
    for (name, plural) in GUARDED {
        t.add(Method::DELETE, &format!("/households/{{slug}}/{plural}/{{id}}"), write, move |s, c, p, q| delete_route(s, c, p, q, name));
        t.add(Method::POST, &format!("/households/{{slug}}/{plural}/{{id}}/restore"), write, move |s, c, p| restore_route(s, c, p, name));
    }
    t.add(Method::GET, "/households/{slug}/portfolio", Access::Token(Scope::Read), portfolio_route);
    t.add(Method::GET, "/wallet-totals", Access::Token(Scope::Peer), wallet_totals_route);
    t.add(Method::POST, "/households/{slug}/share", Access::Session, share_route);
}

/// An operation that makes something: `201`, or `200` with the same answer when it was made before.
async fn make_route(
    AxState(s): AxState<State>,
    Extension(ctx): Extension<Ctx>,
    Path(slug): Path<String>,
    b: Bytes,
    run: fn(&Op<'_>, &Map<String, Value>) -> ApiResult<Done>,
) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    let st = s.clone();
    let done = s.db.write(move |tx| run(&Op::start(tx, &st, &caller, &slug)?, &m)).await?;
    let status = if done.new { StatusCode::CREATED } else { StatusCode::OK };
    Ok((status, Json(done.answer)).into_response())
}

/// An operation on one record.
async fn change_route(
    AxState(s): AxState<State>,
    Extension(ctx): Extension<Ctx>,
    Path((slug, id)): Path<(String, String)>,
    b: Bytes,
    run: fn(&Op<'_>, &str, &Map<String, Value>) -> ApiResult<Value>,
) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    let st = s.clone();
    let v = s.db.write(move |tx| run(&Op::start(tx, &st, &caller, &slug)?, &id, &m)).await?;
    Ok(Json(v).into_response())
}

/// `{purchases: [<a purchase as POST /purchases takes it>, …]}`: all of them or none.
fn batch(op: &Op<'_>, m: &Map<String, Value>) -> ApiResult<Done> {
    only(m, &["purchases"])?;
    let rows = m.get("purchases").and_then(Value::as_array).filter(|a| !a.is_empty() && a.len() <= MOST).ok_or_else(|| invalid("purchases"))?;
    let mut created = 0;
    let mut list = vec![];
    for row in rows {
        let row = row.as_object().ok_or_else(|| invalid("purchases"))?.clone();
        let rec = match records::create(op.tx, op.st, op.caller, &op.h, op.rt("purchase"), row)? {
            Created::New(r) => {
                created += 1;
                r
            }
            Created::Existing(r) => r,
        };
        list.push(op.json(&rec)?);
    }
    Ok(Done { new: created > 0, answer: json!({"created": created, "existing": list.len() - created, "purchases": list}) })
}

/// A tax profile is private, also when nothing is said (SCHEMA §2.10).
fn tax_profile(op: &Op<'_>, m: &Map<String, Value>) -> ApiResult<Done> {
    let mut body = m.clone();
    if body.get("visibility").is_none_or(Value::is_null) {
        body.insert("visibility".into(), json!("private"));
    }
    let (new, rec) = match records::create(op.tx, op.st, op.caller, &op.h, op.rt("tax_profile"), body)? {
        Created::New(r) => (true, r),
        Created::Existing(r) => (false, r),
    };
    Ok(Done { new, answer: op.json(&rec)? })
}

/// Where a record of each guarded type is named.
fn named_in(t: &str) -> &'static [(&'static str, &'static str)] {
    match t {
        "wallet" => &[("utxos", "wallet_id"), ("savings_goals", "wallet_id")],
        "fund" => &[("utxos", "fund_id"), ("savings_goals", "fund_id")],
        "purchase" => &[("allocations", "purchase_id"), ("spend_lots", "purchase_id")],
        _ => &[],
    }
}

/// Refuses while something names the record. To put it in the trash, what the caller can see counts:
/// a hidden record that names it says nothing, and keeps naming it. A hard delete can't leave names
/// behind, so there everything counts, the trash included.
fn unused(tx: &Transaction<'_>, caller: &Caller, rec: &Record, hard: bool) -> ApiResult<()> {
    let (vis, vp) = records::visible_clause(caller);
    for (table, column) in named_in(rec.rtype) {
        let mut args = vec![SqlValue::Text(rec.id.clone())];
        let mut sql = format!("SELECT 1 FROM {table} r WHERE r.{column} = ?");
        if !hard {
            sql.push_str(&format!(" AND r.deleted_utc IS NULL AND {vis}"));
            args.extend(vp.clone());
        }
        if tx.prepare(&sql)?.exists(params_from_iter(args))? {
            return Err(ApiError::Conflict);
        }
    }
    // Its sats paid a fee of a transfer that no lot shows any more.
    if rec.rtype == "purchase" && crate::types::sats_of(&rec.fields, "used_elsewhere_sats") > 0 {
        return Err(ApiError::Conflict);
    }
    Ok(())
}

async fn delete_route(
    AxState(s): AxState<State>,
    Extension(ctx): Extension<Ctx>,
    Path((slug, id)): Path<(String, String)>,
    Query(q): Q,
    name: &'static str,
) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let hard = match q.get("hard").map(String::as_str) {
        None | Some("false") => false,
        Some("true") => true,
        _ => return Err(invalid("hard")),
    };
    if hard && (caller.is_agent() || caller.kind == CallerKind::Mcp) {
        return Err(ApiError::Forbidden);
    }
    let st = s.clone();
    s.db.write(move |tx| -> ApiResult<()> {
        let h = household_tx(tx, &caller, &slug)?;
        let rec = reachable(tx, &st, &caller, &h, name, &id, hard)?;
        if !may_delete(&caller, &h, &rec, hard) {
            return Err(ApiError::Forbidden);
        }
        let op = Op::start(tx, &st, &caller, &slug)?;
        if name == "utxo" {
            return op.delete_coin(&rec, hard);
        }
        unused(tx, &caller, &rec, hard)?;
        if hard {
            records::hard_delete(tx, &st, &caller, &h, op.rt(name), &rec)
        } else {
            records::soft_delete(tx, &st, &caller, &h, op.rt(name), &rec)
        }
    })
    .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// The record in the path; one the caller can't see is missing, and so is a deleted one unless
/// `trash` counts.
fn reachable(tx: &Transaction<'_>, st: &State, caller: &Caller, h: &Household, t: &str, id: &str, trash: bool) -> ApiResult<Record> {
    let rec = uuid::Uuid::parse_str(id).ok().map(|_| records::load(tx, st.app.record(t).expect("registered type"), &id.to_ascii_lowercase())).transpose()?.flatten();
    let rec = rec.filter(|r| r.household_id == h.id && (trash || r.deleted_utc.is_none())).ok_or(ApiError::NotFound)?;
    if !records::can_see_ignoring_delete(tx, caller, &rec)? {
        return Err(ApiError::NotFound);
    }
    // A deleted record is in the trash only of those who may restore it.
    if rec.deleted_utc.is_some() && !may_delete(caller, h, &rec, false) {
        return Err(ApiError::NotFound);
    }
    Ok(rec)
}

/// The record's owner, or a household owner when it is shared; for good, only its owner (SCHEMA §1.4).
fn may_delete(caller: &Caller, h: &Household, rec: &Record, hard: bool) -> bool {
    let mine = rec.owner_user_id == caller.user_id;
    h.role.writes() && (mine || (!hard && rec.visibility == "household" && h.role == homebrew_server::accounts::Role::Owner))
}

async fn restore_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, id)): Path<(String, String)>, name: &'static str) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let st = s.clone();
    let v = s
        .db
        .write(move |tx| -> ApiResult<Value> {
            let h = household_tx(tx, &caller, &slug)?;
            let rec = reachable(tx, &st, &caller, &h, name, &id, true)?;
            if !may_delete(&caller, &h, &rec, false) {
                return Err(ApiError::Forbidden);
            }
            let op = Op::start(tx, &st, &caller, &slug)?;
            let back = if name == "utxo" { op.restore_coin(&rec)? } else { records::restore(tx, &st, &caller, &h, op.rt(name), &rec)? };
            op.json(&back)
        })
        .await?;
    Ok(Json(v).into_response())
}

fn figures(t: &Totals, without_txid: usize) -> Map<String, Value> {
    let v = json!({
        "held_sats": t.held_sats,
        "network_fee_sats": t.network_fee_sats,
        "spendable_sats": t.spendable_sats,
        "utxo_count": t.utxo_count,
        "without_txid_count": without_txid,
        "purchase_count": t.purchase_count,
        "invested_usd": t.invested_usd.rounded(2),
        "basis_usd_per_btc": t.basis_usd_per_btc.as_ref().map(|b| b.rounded(2)),
    });
    v.as_object().cloned().unwrap_or_default()
}

/// The Summary totals over the held coins the caller can see. `wallet_id`, `fund_id` (`none` for
/// coins without one), `year` and `owner` narrow it.
async fn portfolio_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>, Query(q): Q) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let owner = q.get("owner").map_or(Ok(Owner::All), |v| Owner::parse(v, &caller))?;
    let year = q.get("year").map(|y| year(y)).transpose()?;
    let st = s.clone();
    let v = s
        .db
        .read(move |tx| -> ApiResult<Value> {
            let h = household_tx(tx, &caller, &slug)?;
            let (mut cond, mut args) = owner.sql();
            for k in ["wallet_id", "fund_id"] {
                match q.get(k).map(String::as_str) {
                    None => {}
                    Some("none") => cond.push_str(&format!(" AND r.{k} IS NULL")),
                    Some(id) => {
                        cond.push_str(&format!(" AND r.{k} = ?"));
                        args.push(SqlValue::Text(id.to_ascii_lowercase()));
                    }
                }
            }
            let recs = visible_rows(tx, &st, &caller, &h.id, "utxo", &format!("{cond} AND r.status = 'held'"), args.clone(), "r.id")?;
            let coins = coins::read_all(tx, &h.id, &recs)?;
            let all: Vec<(&Record, &Coin)> = recs.iter().zip(&coins).collect();
            let count = |some: &[(&Record, &Coin)]| {
                let of = some.iter().map(|(_, c)| *c);
                year.as_ref().map_or_else(|| totals(of.clone()), |y| totals_for_year(of.clone(), y))
            };
            let sum = |some: &[(&Record, &Coin)]| figures(&count(some), some.iter().filter(|(r, _)| r.str("txid").is_none()).count());
            // Sold and moved coins without a txid, whose proof is just as incomplete.
            let (vis, vp) = records::visible_clause(&caller);
            let mut p = vec![SqlValue::Text(h.id.clone())];
            p.extend(args);
            p.extend(vp);
            let gone: i64 = tx.query_row(
                &format!("SELECT count(*) FROM utxos r WHERE r.household_id = ? AND {cond} AND r.status <> 'held' AND r.txid IS NULL AND r.deleted_utc IS NULL AND {vis}"),
                params_from_iter(p),
                |r| r.get(0),
            )?;
            let by = |t: &str, k: &str| -> ApiResult<Value> {
                let mut parts: BTreeMap<Option<&str>, Vec<(&Record, &Coin)>> = BTreeMap::new();
                for pair in &all {
                    parts.entry(pair.0.str(k)).or_default().push(*pair);
                }
                let mut out = vec![];
                for (id, some) in &parts {
                    // One deleted or hidden since leaves its coins counted, without a name.
                    let name = id.map(|id| visible_record(tx, &st, &caller, t, id)).transpose()?.flatten().and_then(|r| r.str("name").map(str::to_owned));
                    let mut m = Map::from_iter([(k.to_string(), json!(id)), ("name".to_string(), json!(name))]);
                    m.extend(sum(some));
                    out.push(Value::Object(m));
                }
                out.sort_by_key(|v| (v[k].is_null(), v["name"].as_str().unwrap_or("").to_lowercase()));
                Ok(Value::Array(out))
            };
            let mut people: BTreeMap<&str, Vec<(&Record, &Coin)>> = BTreeMap::new();
            for pair in &all {
                people.entry(&pair.0.owner_user_id).or_default().push(*pair);
            }
            let mut m = sum(&all);
            m.insert("gone_without_txid_count".into(), json!(gone));
            let price = crate::prices::now(tx)?;
            let t = count(&all);
            let value = price.as_ref().map(|(_, usd)| usd.share(t.held_sats, crate::lots::SATS_PER_BTC));
            m.insert("price".into(), json!(price.as_ref().map(|(p, _)| p)));
            m.insert("value_usd".into(), json!(value.as_ref().map(|v| v.rounded(2))));
            m.insert("unrealized_usd".into(), json!(value.map(|v| (v - t.invested_usd).rounded(2))));
            m.insert("by_wallet".into(), by("wallet", "wallet_id")?);
            m.insert("by_fund".into(), by("fund", "fund_id")?);
            m.insert("by_person".into(), Value::Object(people.iter().map(|(k, v)| (k.to_string(), Value::Object(sum(v)))).collect()));
            Ok(Value::Object(m))
        })
        .await?;
    Ok(Json(v).into_response())
}

/// For another app of the suite, asked with a person's own key: the sats held in each wallet they can
/// see, in every household the key was given (SCHEMA §3.5).
async fn wallet_totals_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let st = s.clone();
    let wallets = s
        .db
        .read(move |tx| -> ApiResult<Vec<Value>> {
            let homes: Vec<String> = tx
                .prepare("SELECT h.slug FROM households h JOIN household_members m ON m.household_id = h.id WHERE m.user_id = ?1 ORDER BY h.slug")?
                .query_map([&caller.user_id], |r| r.get(0))?
                .collect::<Result<_, _>>()?;
            let mut out = vec![];
            for slug in homes {
                // A household the key wasn't given for reads as none.
                let Ok(h) = household_tx(tx, &caller, &slug) else { continue };
                let mut held: HashMap<String, (u64, u64)> = HashMap::new();
                for c in visible_rows(tx, &st, &caller, &h.id, "utxo", "r.status = 'held'", vec![], "r.id")? {
                    if let Some(w) = c.str("wallet_id") {
                        let (all, shared) = held.entry(w.to_string()).or_default();
                        let sats = sats_of(&c.fields, "amount_sats");
                        *all += sats;
                        *shared += if c.visibility == "household" { sats } else { 0 };
                    }
                }
                for w in visible_rows(tx, &st, &caller, &h.id, "wallet", "1 = 1", vec![], "lower(r.name), r.id")? {
                    let (all, shared) = held.get(&w.id).copied().unwrap_or_default();
                    out.push(json!({
                        "ref": format!("{}:wallet:{}", st.app.name, w.id),
                        "name": w.str("name"),
                        "visibility": w.visibility,
                        "archived": w.fields.get("is_archived").and_then(Value::as_bool).unwrap_or(false),
                        "held_sats": all,
                        "shared_sats": shared,
                        "url": format!("{}/app/home", st.cfg.public_url),
                    }));
                }
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({"wallets": wallets})).into_response())
}

/// The order in which types can be shared: what a record names comes before it.
const SHARED_IN_ORDER: &[&str] = &["wallet", "fund", "savings_goal", "purchase", "purchase_group", "utxo", "spend", "transfer"];

/// `{visibility, types?, ids?}`: many of the caller's own records at once, all or none. Lots follow
/// their coins and sales by themselves. A purchase, its lots and the coins holding them must end up
/// alike, or nothing changes. The tax profile is left out: it is always private.
async fn share_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>, b: Bytes) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let m = json_object(&b)?;
    only(&m, &["visibility", "types", "ids"])?;
    let vis = m.get("visibility").and_then(Value::as_str).filter(|v| ["private", "household"].contains(v)).ok_or_else(|| invalid("visibility"))?.to_string();
    let strings = |k: &str| -> ApiResult<Vec<String>> {
        match m.get(k) {
            None | Some(Value::Null) => Ok(vec![]),
            Some(Value::Array(a)) if a.len() <= 10_000 => a.iter().map(|x| x.as_str().map(str::to_string).ok_or_else(|| invalid(k))).collect(),
            _ => Err(invalid(k)),
        }
    };
    let (types, ids) = (strings("types")?, strings("ids")?);
    if types.is_empty() && ids.is_empty() {
        return Err(invalid("ids"));
    }
    let st = s.clone();
    let changed = s.db.write(move |tx| share(tx, &st, &caller, &slug, &vis, &types, &ids)).await?;
    Ok(Json(json!({"changed": changed})).into_response())
}

fn share(tx: &Transaction<'_>, st: &State, caller: &Caller, slug: &str, vis: &str, types: &[String], ids: &[String]) -> ApiResult<usize> {
    let h = household_tx(tx, caller, slug)?;
    let mut todo: BTreeMap<usize, std::collections::BTreeSet<String>> = BTreeMap::new();
    let place = |t: &str| SHARED_IN_ORDER.iter().position(|x| *x == t);
    let mut chosen = vec![];
    for t in types.iter().filter(|t| *t != "tax_profile") {
        if place(t).is_none() || t == "purchase_group" {
            return Err(invalid("types"));
        }
        let mine = Owner::Person(caller.user_id.clone()).sql();
        chosen.extend(visible_rows(tx, st, caller, &h.id, t, &mine.0, mine.1, "r.id")?);
    }
    for id in ids {
        let (rt, r) = records::find_any(tx, st, &id.to_ascii_lowercase())?.ok_or(ApiError::NotFound)?;
        if r.household_id != h.id || !records::can_see(tx, caller, &r)? {
            return Err(ApiError::NotFound);
        }
        if r.owner_user_id != caller.user_id {
            return Err(ApiError::Forbidden);
        }
        if rt.name == "tax_profile" {
            continue;
        }
        if place(rt.name).is_none() || rt.name == "purchase_group" {
            return Err(invalid("ids"));
        }
        chosen.push(r);
    }
    for r in &chosen {
        todo.entry(place(r.rtype).expect("checked")).or_default().insert(r.id.clone());
        // The groups that go with it, also those an undo would bring back.
        let groups = match r.rtype {
            "utxo" => "SELECT purchase_group_id FROM utxos WHERE id = ?1 AND purchase_group_id IS NOT NULL
                       UNION SELECT json_extract(snapshot_json, '$.utxo.purchase_group_id') FROM spend_inputs
                         WHERE utxo_id = ?1 AND json_extract(snapshot_json, '$.utxo.purchase_group_id') IS NOT NULL",
            "spend" => "SELECT disposed_group_id FROM spend_inputs WHERE spend_id = ?1 AND disposed_group_id IS NOT NULL",
            _ => continue,
        };
        let found = tx.prepare_cached(groups)?.query_map([&r.id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        todo.entry(place("purchase_group").expect("listed")).or_default().extend(found);
    }
    let mut steps: Vec<(usize, String)> = todo.into_iter().flat_map(|(t, ids)| ids.into_iter().map(move |id| (t, id))).collect();
    if vis == "private" {
        steps.reverse();
    }
    let _operating = Operating::start();
    let mut n = 0;
    for (t, id) in steps {
        let rt = st.app.record(SHARED_IN_ORDER[t]).expect("registered type");
        // Read again: changing one record can touch another in the list.
        let r = records::load(tx, rt, &id)?.ok_or(ApiError::NotFound)?;
        if r.visibility == vis {
            continue;
        }
        let v = r.version;
        records::edit(tx, st, caller, &h, rt, &r, Map::from_iter([("visibility".to_string(), json!(vis))]), v)?;
        n += usize::from(rt.name != "purchase_group");
    }
    if !crate::check::split_audiences(tx, Some(&h.id))?.is_empty() {
        return Err(ApiError::Conflict);
    }
    Ok(n)
}

/// `$1,234.50`, for cards.
pub fn show_usd(v: &Exact) -> String {
    let text = v.rounded(2);
    let (whole, cents) = text.split_once('.').unwrap_or((&text, "00"));
    let (sign, digits) = whole.strip_prefix('-').map_or(("", whole), |d| ("-", d));
    format!("{sign}${}.{cents}", grouped(digits))
}

/// `1234567` as `1,234,567`.
pub fn grouped(digits: &str) -> String {
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}
