//! The operations (SCHEMA §3.2): each reads, checks and writes in one transaction, all or nothing.
//!
//! A group of lots never changes once made. An operation retires the groups it uses up and makes new
//! ones, and an undo retires those and brings the old ones back, so what comes back is what was there
//! (INVARIANTS N4). A coin points at its present group, so an undo can tell whether anything happened
//! to the coin since.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};

use homebrew_server::accounts::{household_tx, Household, Role};
use homebrew_server::auth::Caller;
use homebrew_server::db::next_change_seq;
use homebrew_server::records::{self, Created, Record, RecordType};
use homebrew_server::{ApiError, ApiResult, State};

use crate::coins;
use crate::exact::Exact;
use crate::lots::{share_out, Coin};
use crate::moves::{self, Alloc};
use crate::types::{invalid, is_txid, sats_of, unknown_ref, wallet_open, Operating, MAX_SATS};

/// How many coins or purchases one operation takes.
pub const MOST: usize = 1000;

/// One operation under way.
pub struct Op<'a> {
    pub tx: &'a Transaction<'a>,
    pub st: &'a State,
    pub caller: &'a Caller,
    pub h: Household,
    _operating: Operating,
}

/// Whose the results are, and who sees them.
#[derive(Clone, PartialEq)]
pub struct Audience {
    owner: String,
    visibility: String,
}

/// What an operation answers, and whether it did anything now.
pub struct Done {
    pub new: bool,
    pub answer: Value,
}

fn object(v: Value) -> Map<String, Value> {
    match v {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// Only these keys: an operation's body isn't a record, so a mistyped key is refused, not kept.
pub fn only(m: &Map<String, Value>, allowed: &[&str]) -> ApiResult<()> {
    match m.keys().find(|k| !allowed.contains(&k.as_str())) {
        Some(_) => Err(ApiError::BadRequest(homebrew_server::error::bad::BODY)),
        None => Ok(()),
    }
}

fn whole(m: &Map<String, Value>, k: &str, default: Option<u64>) -> ApiResult<u64> {
    match m.get(k) {
        None | Some(Value::Null) => default.ok_or_else(|| invalid(k)),
        Some(v) => v.as_u64().filter(|n| *n <= MAX_SATS as u64).ok_or_else(|| invalid(k)),
    }
}

fn version(m: &Map<String, Value>) -> ApiResult<i64> {
    m.get("expected_version").and_then(Value::as_i64).ok_or_else(|| invalid("expected_version"))
}

fn rows<'m>(m: &'m Map<String, Value>, k: &str, allowed: &[&str]) -> ApiResult<Vec<&'m Map<String, Value>>> {
    let list = m.get(k).and_then(Value::as_array).filter(|a| !a.is_empty() && a.len() <= MOST).ok_or_else(|| invalid(k))?;
    list.iter()
        .map(|v| {
            let row = v.as_object().ok_or_else(|| invalid(k))?;
            only(row, allowed)?;
            Ok(row)
        })
        .collect()
}

/// Copies the given keys, leaving out what wasn't sent.
fn pick(m: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    keys.iter().filter_map(|k| m.get(*k).filter(|v| !v.is_null()).map(|v| (k.to_string(), v.clone()))).collect()
}

/// `txid` and `vout` as sent: both, or neither.
fn outpoint(m: &Map<String, Value>) -> ApiResult<Option<(String, u32)>> {
    let (txid, vout) = (m.get("txid").filter(|v| !v.is_null()), m.get("vout").filter(|v| !v.is_null()));
    match (txid, vout) {
        (None, None) => Ok(None),
        (None, Some(_)) => Err(invalid("txid")),
        (Some(t), v) => {
            let t = t.as_str().map(str::to_ascii_lowercase).filter(|t| is_txid(t)).ok_or_else(|| invalid("txid"))?;
            let v = v.and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()).ok_or_else(|| invalid("vout"))?;
            Ok(Some((t, v)))
        }
    }
}

const COIN_KEYS: &[&str] = &["wallet_id", "fund_id", "label", "address", "derivation_hint", "block_height"];

impl<'a> Op<'a> {
    pub fn start(tx: &'a Transaction<'a>, st: &'a State, caller: &'a Caller, slug: &str) -> ApiResult<Op<'a>> {
        let h = household_tx(tx, caller, slug)?;
        if !h.role.writes() {
            return Err(ApiError::Forbidden);
        }
        Ok(Op { tx, st, caller, h, _operating: Operating::start() })
    }

    pub fn rt(&self, t: &str) -> &'a RecordType {
        self.st.app.record(t).expect("registered type")
    }

    pub fn json(&self, rec: &Record) -> ApiResult<Value> {
        Ok(records::to_json(self.tx, self.st, self.caller, self.rt(rec.rtype), rec, &self.h.slug)?)
    }

    fn load(&self, t: &str, id: &str) -> ApiResult<Option<Record>> {
        Ok(records::load(self.tx, self.rt(t), id)?)
    }

    /// The record in the route's path; hidden is the same as missing.
    pub fn at(&self, t: &str, id: &str) -> ApiResult<Record> {
        records::visible_in(self.tx, self.caller, &self.h, self.rt(t), id)
    }

    /// A record the body names, that this person may change.
    fn named(&self, t: &str, id: Option<&Value>) -> ApiResult<Record> {
        let id = id.and_then(Value::as_str).ok_or_else(unknown_ref)?;
        let rec = self.at(t, id).map_err(|e| if matches!(e, ApiError::NotFound) { unknown_ref() } else { e })?;
        self.may_edit(&rec)?;
        Ok(rec)
    }

    fn may_edit(&self, rec: &Record) -> ApiResult<()> {
        if rec.owner_user_id == self.caller.user_id || rec.visibility == "household" {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }

    /// Undoing is like deleting: for the record's owner or a household owner (SCHEMA §1.4).
    fn may_undo(&self, rec: &Record) -> ApiResult<()> {
        if rec.owner_user_id == self.caller.user_id || (rec.visibility == "household" && self.h.role == Role::Owner) {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }

    /// The one owner and visibility of what an operation takes.
    fn audience<'r>(recs: impl IntoIterator<Item = &'r Record>, field: &str) -> ApiResult<Audience> {
        let mut all = recs.into_iter().map(|r| Audience { owner: r.owner_user_id.clone(), visibility: r.visibility.clone() });
        let first = all.next().ok_or_else(|| invalid(field))?;
        if all.all(|a| a == first) {
            Ok(first)
        } else {
            Err(invalid(field))
        }
    }

    /// The record an earlier try of this same request made. One that was undone or deleted since
    /// isn't made again.
    fn earlier(&self, t: &str, body: &Map<String, Value>) -> ApiResult<Option<Record>> {
        let Some(e) = body.get("external_id").and_then(Value::as_str) else { return Ok(None) };
        let sql = format!(
            "SELECT id FROM {} WHERE household_id = ?1 AND creator_user_id = ?2 AND external_id = ?3 ORDER BY deleted_utc IS NOT NULL LIMIT 1",
            self.rt(t).table
        );
        let id: Option<String> = self.tx.query_row(&sql, params![self.h.id, self.caller.user_id, e], |r| r.get(0)).optional()?;
        let Some(rec) = id.map(|id| self.load(t, &id)).transpose()?.flatten() else { return Ok(None) };
        if records::can_see(self.tx, self.caller, &rec)? {
            Ok(Some(rec))
        } else {
            Err(ApiError::Conflict)
        }
    }

    /// A new record for the operation's audience, which may be another member's.
    fn make(&self, t: &str, mut body: Map<String, Value>, to: &Audience) -> ApiResult<Record> {
        let rt = self.rt(t);
        body.insert("visibility".into(), json!(to.visibility));
        let Created::New(rec) = records::create(self.tx, self.st, self.caller, &self.h, rt, body)? else {
            return Err(ApiError::Conflict);
        };
        if rec.owner_user_id == to.owner {
            return Ok(rec);
        }
        self.tx
            .execute(&format!("UPDATE {} SET owner_user_id = ?2 WHERE id = ?1", rt.table), params![rec.id, to.owner])
            .map_err(|e| match e {
                rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation => ApiError::Conflict,
                e => e.into(),
            })?;
        let rec = self.load(t, &rec.id)?.ok_or(ApiError::NotFound)?;
        if t == "utxo" {
            coins::no_visible_twin(self.tx, self.caller, &rec)?;
        }
        Ok(rec)
    }

    /// A child, which takes its parent's owner and visibility.
    fn child(&self, t: &str, body: Value) -> ApiResult<Record> {
        match records::create(self.tx, self.st, self.caller, &self.h, self.rt(t), object(body))? {
            Created::New(r) => Ok(r),
            Created::Existing(_) => Err(ApiError::Conflict),
        }
    }

    pub fn change(&self, rec: &Record, fields: Value) -> ApiResult<Record> {
        records::edit(self.tx, self.st, self.caller, &self.h, self.rt(rec.rtype), rec, object(fields), rec.version)
    }

    /// Put rows away, or bring them back, as part of an operation on what they belong to. The
    /// operation has checked the person's right to do that.
    fn shelve(&self, t: &str, column: &str, id: &str, away: bool) -> ApiResult<()> {
        let table = self.rt(t).table;
        let ids: Vec<String> = self
            .tx
            .prepare_cached(&format!("SELECT id FROM {table} WHERE {column} = ?1 AND (deleted_utc IS NULL) = ?2 ORDER BY id"))?
            .query_map(params![id, away], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        let when = away.then(|| self.st.now());
        for id in ids {
            let seq = next_change_seq(self.tx)?;
            self.tx
                .prepare_cached(&format!("UPDATE {table} SET deleted_utc = ?2, change_seq = ?3, updated_by = ?4 WHERE id = ?1"))?
                .execute(params![id, when, seq, self.caller.provenance()])?;
        }
        Ok(())
    }

    fn retire_group(&self, id: &str) -> ApiResult<()> {
        self.shelve("purchase_group", "id", id, true)?;
        self.shelve("allocation", "purchase_group_id", id, true)
    }

    fn revive_group(&self, id: &str) -> ApiResult<()> {
        self.shelve("purchase_group", "id", id, false)?;
        self.shelve("allocation", "purchase_group_id", id, false)
    }

    fn new_group(&self, name: &str, role: &str, lots: &[Alloc], to: &Audience) -> ApiResult<Record> {
        let group = self.make("purchase_group", object(json!({"name": name, "role": role})), to)?;
        for (position, a) in lots.iter().filter(|a| a.sats > 0).enumerate() {
            let mut row = alloc_json(a);
            row["purchase_group_id"] = json!(group.id);
            row["position"] = json!(position);
            self.child("allocation", row)?;
        }
        Ok(group)
    }

    /// Purchases answer with what is assigned, so they read differently now.
    fn touch_purchases<'i>(&self, ids: impl IntoIterator<Item = &'i str>) -> ApiResult<()> {
        let once: std::collections::BTreeSet<&str> = ids.into_iter().collect();
        for id in once {
            records::touch(self.tx, self.rt("purchase"), id)?;
        }
        Ok(())
    }

    fn keep_snapshot(&self, rec: &Record, snapshot: Value) -> ApiResult<()> {
        self.tx.execute(&format!("UPDATE {} SET snapshot_json = ?2 WHERE id = ?1", self.rt(rec.rtype).table), params![rec.id, snapshot.to_string()])?;
        Ok(())
    }

    fn snapshot_of(&self, rec: &Record) -> ApiResult<Value> {
        let text: String = self.tx.query_row(&format!("SELECT snapshot_json FROM {} WHERE id = ?1", self.rt(rec.rtype).table), [&rec.id], |r| r.get(0))?;
        serde_json::from_str(&text).map_err(ApiError::internal)
    }

    fn children(&self, t: &str, parent: &Record) -> ApiResult<Vec<Record>> {
        let rt = self.rt(t);
        let column = rt.parent.as_ref().expect("child").field;
        let order = if t == "transfer_output" { "role DESC" } else { "position" };
        let sql = format!("SELECT {} FROM {} WHERE {column} = ?1 AND deleted_utc IS NULL ORDER BY {order}, id", rt.select_cols(), rt.table);
        let mut st = self.tx.prepare_cached(&sql)?;
        let v = st.query_map([&parent.id], |r| records::row_to_record(rt, r))?.collect::<Result<_, _>>()?;
        Ok(v)
    }

    // ---- Assigning purchases ----

    pub fn assign(&self, m: &Map<String, Value>) -> ApiResult<Done> {
        only(m, &["purchases", "fees_sats", "wallet_id", "fund_id", "label", "address", "received_date", "derivation_hint", "block_height", "txid", "vout", "external_id"])?;
        if let Some(rec) = self.earlier("utxo", m)? {
            return Ok(Done { new: false, answer: self.json(&rec)? });
        }
        let mut take = vec![];
        let mut left = vec![];
        let mut from = vec![];
        for row in rows(m, "purchases", &["purchase_id", "gross_sats"])? {
            let p = self.named("purchase", row.get("purchase_id"))?;
            let gross = whole(row, "gross_sats", None)?;
            if gross == 0 {
                return Err(invalid("gross_sats"));
            }
            let used = coins::assigned_sats(self.tx, &p.id)? + sats_of(&p.fields, "used_elsewhere_sats");
            take.push((p.id.clone(), gross));
            left.push(sats_of(&p.fields, "amount_sats").saturating_sub(used));
            from.push(p);
        }
        let to = Self::audience(&from, "purchases")?;
        let fees = whole(m, "fees_sats", Some(0))?;
        if fees >= take.iter().map(|(_, sats)| sats).sum() {
            return Err(invalid("fees_sats"));
        }
        let shares = moves::assign(&take, &left, fees).ok_or_else(|| invalid("purchases"))?;
        // A purchase whose sats all go to the fee puts nothing in the coin, so it has no lot to be.
        if shares.iter().any(|s| s.sats == 0) {
            return Err(invalid("fees_sats"));
        }
        self.open_wallet(m)?;
        let lots: Vec<Alloc> = shares
            .into_iter()
            .map(|s| Alloc { purchase_id: Some(s.purchase_id), acquired: None, sats: s.sats, fees_sats: s.fees_sats, basis_usd: None })
            .collect();
        let amount: u64 = lots.iter().map(|a| a.sats).sum();
        let group = self.new_group("Assigned", "coin", &lots, &to)?;
        let mut body = pick(m, COIN_KEYS);
        body.extend(pick(m, &["received_date", "external_id"]));
        let coin = self.new_coin(body, outpoint(m)?, amount, fees, &group, &to)?;
        self.touch_purchases(from.iter().map(|p| p.id.as_str()))?;
        Ok(Done { new: true, answer: self.json(&coin)? })
    }

    fn open_wallet(&self, m: &Map<String, Value>) -> ApiResult<()> {
        let id = m.get("wallet_id").and_then(Value::as_str).ok_or_else(|| invalid("wallet_id"))?;
        let w = self.at("wallet", id).map_err(|_| unknown_ref())?;
        wallet_open(self.tx, &w.id)
    }

    fn new_coin(&self, mut body: Map<String, Value>, at: Option<(String, u32)>, sats: u64, fees: u64, group: &Record, to: &Audience) -> ApiResult<Record> {
        if let Some((txid, vout)) = at {
            body.extend(object(json!({"txid": txid, "vout": vout})));
        }
        body.extend(object(json!({"status": "held", "amount_sats": sats, "fees_sats": fees, "purchase_group_id": group.id})));
        self.make("utxo", body, to)
    }

    /// Sets, corrects or clears where a coin is on the chain. Nothing else about it changes.
    pub fn link(&self, id: &str, m: &Map<String, Value>) -> ApiResult<Value> {
        only(m, &["txid", "vout", "expected_version"])?;
        let coin = self.at("utxo", id)?;
        self.may_edit(&coin)?;
        if !m.contains_key("txid") {
            return Err(invalid("txid"));
        }
        let (txid, vout) = outpoint(m)?.unzip();
        if version(m)? != coin.version {
            return Err(ApiError::Conflict);
        }
        self.json(&self.change(&coin, json!({"txid": txid, "vout": vout}))?)
    }

    /// The coin in the route's path, for someone who may change it.
    pub(crate) fn for_edit(&self, id: &str) -> ApiResult<Record> {
        let coin = self.at("utxo", id)?;
        self.may_edit(&coin)?;
        Ok(coin)
    }

    /// The same purchases, and as much fee as makes the coin `sats`.
    pub(crate) fn reassign(&self, coin: &Record, sats: u64) -> ApiResult<Value> {
        let old = coin.str("purchase_group_id").ok_or(ApiError::Conflict)?;
        let (now, fees) = coins::read(self.tx, coin)?;
        let take: Option<Vec<(String, u64)>> = now.pieces.iter().zip(&fees).map(|(p, fee)| Some((p.purchase_id.clone()?, p.sats + fee))).collect();
        // A lot without a purchase has a basis someone typed, which no fee explains.
        let take = take.ok_or(ApiError::Conflict)?;
        let gross: Vec<u64> = take.iter().map(|(_, sats)| *sats).collect();
        let fee = gross.iter().sum::<u64>().checked_sub(sats).ok_or_else(|| invalid("amount_sats"))?;
        let shares = moves::assign(&take, &gross, fee).filter(|s| s.iter().all(|s| s.sats > 0)).ok_or_else(|| invalid("amount_sats"))?;
        let lots: Vec<Alloc> = shares
            .into_iter()
            .map(|s| Alloc { purchase_id: Some(s.purchase_id), acquired: None, sats: s.sats, fees_sats: s.fees_sats, basis_usd: None })
            .collect();
        let name = self.load("purchase_group", old)?.and_then(|g| g.str("name").map(str::to_owned)).unwrap_or_else(|| "Assigned".into());
        let to = Audience { owner: coin.owner_user_id.clone(), visibility: coin.visibility.clone() };
        self.retire_group(old)?;
        let group = self.new_group(&name, "coin", &lots, &to)?;
        let after = self.change(coin, json!({"amount_sats": sats, "fees_sats": fee, "purchase_group_id": group.id}))?;
        self.touch_purchases(take.iter().map(|(id, _)| id.as_str()))?;
        self.json(&after)
    }

    /// Replaces a coin that is really several with those: `{parts: [{amount_sats, address?,
    /// received_date?, label?}], expected_version}`. Each takes its share of every purchase; what the
    /// parts leave of the sats taken is network fee.
    pub fn split(&self, id: &str, m: &Map<String, Value>) -> ApiResult<Value> {
        only(m, &["parts", "expected_version"])?;
        let coin = self.at("utxo", id)?;
        self.may_edit(&coin)?;
        // One that is on the chain is one coin, and later history rests on the coin it was.
        if version(m)? != coin.version || coin.str("status") != Some("held") || coin.str("txid").is_some() || self.coin_in_history(id, false)? {
            return Err(ApiError::Conflict);
        }
        let parts = rows(m, "parts", &["amount_sats", "address", "received_date", "label"])?;
        if !(2..=50).contains(&parts.len()) {
            return Err(invalid("parts"));
        }
        let sats = parts.iter().map(|p| whole(p, "amount_sats", None)).collect::<ApiResult<Vec<u64>>>()?;
        let mut seen = std::collections::HashSet::new();
        if parts.iter().filter_map(|p| p.get("address").and_then(Value::as_str)).any(|a| !seen.insert(a.trim())) {
            return Err(invalid("address"));
        }

        let (now, fees) = coins::read(self.tx, &coin)?;
        // A lot without a purchase has a basis someone typed, which isn't ours to share out.
        let taken: Option<Vec<(String, u64)>> = now.pieces.iter().zip(&fees).map(|(p, fee)| Some((p.purchase_id.clone()?, p.sats + fee))).collect();
        let (ids, mut left): (Vec<String>, Vec<u64>) = taken.filter(|t| !t.is_empty()).ok_or(ApiError::Conflict)?.into_iter().unzip();
        let keys: Vec<&str> = ids.iter().map(String::as_str).collect();
        let total = sats.iter().try_fold(0u64, |n, s| n.checked_add(*s).filter(|_| *s > 0)).ok_or_else(|| invalid("amount_sats"))?;
        let extra = left.iter().sum::<u64>().checked_sub(total).ok_or_else(|| invalid("amount_sats"))?;
        let names: Vec<String> = (0..sats.len()).map(|n| format!("{n:02}")).collect();
        let fee = share_out(&sats, extra, &names.iter().map(String::as_str).collect::<Vec<_>>()).ok_or_else(|| invalid("amount_sats"))?;

        let to = Audience { owner: coin.owner_user_id.clone(), visibility: coin.visibility.clone() };
        // The sats are free before they are taken again.
        self.delete_coin(&coin, false)?;
        let mut made = vec![];
        for ((part, sats), fee) in parts.iter().zip(&sats).zip(&fee) {
            let take = share_out(&left, sats + fee, &keys).ok_or_else(|| ApiError::internal("a split that doesn't add up"))?;
            let gross: Vec<(String, u64)> = ids.iter().cloned().zip(take.iter().copied()).filter(|(_, n)| *n > 0).collect();
            let shares = moves::assign(&gross, &gross.iter().map(|g| g.1).collect::<Vec<_>>(), *fee).filter(|s| s.iter().all(|s| s.sats > 0)).ok_or_else(|| invalid("amount_sats"))?;
            left.iter_mut().zip(take).for_each(|(l, t)| *l -= t);
            let lots: Vec<Alloc> = shares
                .into_iter()
                .map(|s| Alloc { purchase_id: Some(s.purchase_id), acquired: None, sats: s.sats, fees_sats: s.fees_sats, basis_usd: None })
                .collect();
            let group = self.new_group("Assigned", "coin", &lots, &to)?;
            let mut body = pick(&coin.fields, &["wallet_id", "fund_id", "label", "received_date"]);
            body.extend(pick(part, &["address", "received_date", "label"]).into_iter().filter(|(_, v)| !v.is_null()));
            made.push(self.new_coin(body, None, *sats, *fee, &group, &to)?);
        }
        self.touch_purchases(keys)?;
        let utxos = made.iter().map(|c| self.json(c)).collect::<ApiResult<Vec<_>>>()?;
        Ok(json!({"utxos": utxos}))
    }

    // ---- Deleting a coin made by assigning ----

    pub(crate) fn coin_in_history(&self, id: &str, also_undone: bool) -> ApiResult<bool> {
        let live = if also_undone { "" } else { "AND deleted_utc IS NULL" };
        for t in ["spend_inputs", "transfer_inputs", "transfer_outputs"] {
            if self.tx.prepare_cached(&format!("SELECT 1 FROM {t} WHERE utxo_id = ?1 {live}"))?.exists([id])? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn purchases_in(&self, group: &str) -> ApiResult<Vec<String>> {
        let mut st = self.tx.prepare_cached("SELECT DISTINCT purchase_id FROM allocations WHERE purchase_group_id = ?1 AND purchase_id IS NOT NULL")?;
        let v = st.query_map([group], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(v)
    }

    pub fn delete_coin(&self, coin: &Record, hard: bool) -> ApiResult<()> {
        if self.coin_in_history(&coin.id, hard)? {
            return Err(ApiError::Conflict);
        }
        let group = coin.str("purchase_group_id");
        let purchases = group.map(|g| self.purchases_in(g)).transpose()?.unwrap_or_default();
        if hard {
            records::hard_delete(self.tx, self.st, self.caller, &self.h, self.rt("utxo"), coin)?;
            if let Some(g) = group.map(|g| self.load("purchase_group", g)).transpose()?.flatten() {
                records::hard_delete(self.tx, self.st, self.caller, &self.h, self.rt("purchase_group"), &g)?;
            }
        } else {
            records::soft_delete(self.tx, self.st, self.caller, &self.h, self.rt("utxo"), coin)?;
            if let Some(g) = group {
                self.retire_group(g)?;
            }
        }
        self.touch_purchases(purchases.iter().map(String::as_str))
    }

    /// Refused when the coin's sats have been assigned again since, or its purchases are gone.
    pub fn restore_coin(&self, coin: &Record) -> ApiResult<Record> {
        if coin.deleted_utc.is_none() {
            return Ok(coin.clone());
        }
        if self.coin_in_history(&coin.id, true)? && self.made_by_transfer(&coin.id)? {
            return Err(ApiError::Conflict);
        }
        if let Some(g) = coin.str("purchase_group_id") {
            self.revive_group(g)?;
            let group = self.load("purchase_group", g)?.ok_or(ApiError::Conflict)?;
            if group.visibility != coin.visibility {
                return Err(ApiError::Conflict);
            }
            let purchases = self.purchases_in(g)?;
            for id in &purchases {
                let p = self.load("purchase", id)?.filter(|p| p.deleted_utc.is_none() && p.visibility == coin.visibility).ok_or(ApiError::Conflict)?;
                if coins::assigned_sats(self.tx, id)? + sats_of(&p.fields, "used_elsewhere_sats") > sats_of(&p.fields, "amount_sats") {
                    return Err(ApiError::Conflict);
                }
            }
            self.touch_purchases(purchases.iter().map(String::as_str))?;
        }
        records::restore(self.tx, self.st, self.caller, &self.h, self.rt("utxo"), coin)
    }

    /// Such a coin was deleted by undoing the transfer, and its sats are back where they came from.
    fn made_by_transfer(&self, id: &str) -> ApiResult<bool> {
        Ok(self.tx.prepare_cached("SELECT 1 FROM transfer_outputs WHERE utxo_id = ?1")?.exists([id])?)
    }

    // ---- What sales and transfers have in common ----

    /// The coins an operation takes, checked: held, at the version the person saw, each once.
    fn inputs(&self, rows: &[&Map<String, Value>]) -> ApiResult<Vec<Record>> {
        let mut seen = HashSet::new();
        let mut out = vec![];
        for row in rows {
            let coin = self.named("utxo", row.get("utxo_id"))?;
            let v = version(row)?;
            if !seen.insert(coin.id.clone()) {
                return Err(invalid("utxo_ids"));
            }
            if coin.str("status") != Some("held") || coin.version != v {
                return Err(ApiError::Conflict);
            }
            out.push(coin);
        }
        Ok(out)
    }

    /// A coin as it is now, for history and for undo.
    fn portrait(&self, rec: &Record, coin: &Coin, fees: &[u64]) -> ApiResult<Map<String, Value>> {
        let mut utxo = rec.fields.clone();
        utxo.insert("id".into(), json!(rec.id));
        let lots: Vec<Value> = coin
            .pieces
            .iter()
            .zip(fees)
            .map(|(p, fee)| {
                json!({"purchase_id": p.purchase_id, "acquired_date": p.acquired, "sats": p.sats, "fees_sats": fee, "basis_usd": p.basis_usd.stored()})
            })
            .collect();
        let name = coins::wallet_name(self.tx, rec.str("wallet_id"))?;
        Ok(object(json!({"utxo": utxo, "wallet_name": name, "lots": lots})))
    }

    /// What of a coin an operation decides, to tell later whether another one came after.
    fn state_of(rec: &Record) -> Value {
        let get = |k: &str| rec.fields.get(k).cloned().unwrap_or(Value::Null);
        json!({"status": get("status"), "amount_sats": get("amount_sats"), "purchase_group_id": get("purchase_group_id")})
    }

    /// The coin of a sale's or transfer's row, if it is still as that operation left it.
    fn untouched(&self, row: &Record, snapshot: &Value) -> ApiResult<Record> {
        let coin = row.str("utxo_id").map(|id| self.load("utxo", id)).transpose()?.flatten();
        // A row from the old app says less of the coin afterwards, or nothing: then it can't be undone.
        let as_left = |c: &Record| {
            let now = Self::state_of(c);
            snapshot["after"].as_object().is_some_and(|after| !after.is_empty() && after.iter().all(|(k, v)| now[k] == *v))
        };
        let coin = coin.filter(|c| c.deleted_utc.is_none() && as_left(c));
        let coin = coin.ok_or(ApiError::Conflict)?;
        self.may_edit(&coin)?;
        Ok(coin)
    }

    /// Puts an input back as it was: its old lots, and the coin's part an operation changed.
    fn put_back(&self, coin: &Record, snapshot: &Value) -> ApiResult<Record> {
        let was = &snapshot["utxo"];
        let mut group = was["purchase_group_id"].clone();
        if group.is_null() && snapshot["lots"].as_array().is_some_and(|l| !l.is_empty()) {
            // Sold or moved in the old app: its lots were never records here, only written down.
            group = json!(self.lots_from_history(coin, snapshot)?);
        } else if let Some(g) = was["purchase_group_id"].as_str() {
            self.revive_group(g)?;
            if self.load("purchase_group", g)?.is_none_or(|g| g.visibility != coin.visibility) {
                return Err(ApiError::Conflict);
            }
        }
        self.change(coin, json!({"status": was["status"], "amount_sats": was["amount_sats"], "purchase_group_id": group}))
    }

    /// A new group of the lots a snapshot from the old app names, if its purchases still have the sats.
    fn lots_from_history(&self, coin: &Record, snapshot: &Value) -> ApiResult<String> {
        let mut lots = vec![];
        for l in snapshot["lots"].as_array().into_iter().flatten() {
            let text = |k: &str| l[k].as_str().map(str::to_owned);
            lots.push(Alloc {
                acquired: text("acquired_date").filter(|_| l["purchase_id"].is_null()),
                sats: l["sats"].as_u64().ok_or(ApiError::Conflict)?,
                fees_sats: l["fees_sats"].as_u64().unwrap_or(0),
                basis_usd: l["basis_usd"].as_str().and_then(Exact::parse).filter(|_| l["purchase_id"].is_null()),
                purchase_id: text("purchase_id"),
            });
        }
        let to = Audience { owner: coin.owner_user_id.clone(), visibility: coin.visibility.clone() };
        let name = snapshot["group"]["name"].as_str().filter(|n| !n.trim().is_empty()).unwrap_or("Assigned");
        let group = self.new_group(name, "coin", &lots, &to)?;
        for id in lots.iter().filter_map(|l| l.purchase_id.as_deref()) {
            let p = self.load("purchase", id)?.filter(|p| p.deleted_utc.is_none() && p.visibility == to.visibility).ok_or(ApiError::Conflict)?;
            if coins::assigned_sats(self.tx, id)? + sats_of(&p.fields, "used_elsewhere_sats") > sats_of(&p.fields, "amount_sats") {
                return Err(ApiError::Conflict);
            }
        }
        Ok(group.id)
    }

    fn finish_undo(&self, rec: &Record, coins: Vec<Record>) -> ApiResult<Value> {
        records::soft_delete(self.tx, self.st, self.caller, &self.h, self.rt(rec.rtype), rec)?;
        let list = coins.iter().map(|c| self.json(c)).collect::<ApiResult<Vec<_>>>()?;
        Ok(json!({"utxos": list}))
    }

    /// The operation being undone, if the person may, and saw its latest version when they say which.
    fn to_undo(&self, t: &str, id: &str, m: &Map<String, Value>) -> ApiResult<Record> {
        only(m, &["expected_version"])?;
        let rec = self.at(t, id)?;
        self.may_undo(&rec)?;
        if m.contains_key("expected_version") && version(m)? != rec.version {
            return Err(ApiError::Conflict);
        }
        Ok(rec)
    }

    // ---- Sales ----

    pub fn spend(&self, m: &Map<String, Value>) -> ApiResult<Done> {
        const FIELDS: &[&str] = &["sell_price_usd_per_btc", "exchange_vendor", "reference_number", "spend_date", "sale_fees_usd", "memo", "external_id"];
        only(m, &[FIELDS, &["inputs"]].concat())?;
        if let Some(rec) = self.earlier("spend", m)? {
            return Ok(Done { new: false, answer: self.spend_answer(&rec)? });
        }
        let rows = rows(m, "inputs", &["utxo_id", "sats", "expected_version"])?;
        let inputs = self.inputs(&rows)?;
        let to = Self::audience(&inputs, "utxo_ids")?;
        let mut sales = vec![];
        let mut total = 0;
        for (rec, row) in inputs.iter().zip(&rows) {
            let sats = whole(row, "sats", None)?;
            let (coin, fees) = coins::read(self.tx, rec)?;
            let sale = moves::sell(&coin, &fees, sats).ok_or_else(|| invalid("sats"))?;
            total += sats;
            sales.push((rec, coin, fees, sats, sale));
        }
        let mut body = pick(m, FIELDS);
        body.insert("total_sats".into(), json!(total));
        let spend = self.make("spend", body, &to)?;
        let mut position = 0;
        for (n, (rec, coin, fees, sats, sale)) in sales.into_iter().enumerate() {
            let mut snapshot = self.portrait(rec, &coin, &fees)?;
            let mut now = Map::new();
            let mut disposed = None;
            if let Some(old) = rec.str("purchase_group_id") {
                self.retire_group(old)?;
                disposed = Some(self.new_group("Disposed", "disposed", &sale.disposed, &to)?.id);
                if sats < coin.sats {
                    let name = self.load("purchase_group", old)?.and_then(|g| g.str("name").map(str::to_owned)).unwrap_or_else(|| "Assigned".into());
                    now.insert("purchase_group_id".into(), json!(self.new_group(&name, "coin", &sale.remaining, &to)?.id));
                }
            }
            if sats < coin.sats {
                now.insert("amount_sats".into(), json!(coin.sats - sats));
            } else {
                now.insert("status".into(), json!("spent"));
            }
            let after = self.change(rec, Value::Object(now))?;
            snapshot.insert("after".into(), Self::state_of(&after));
            let basis: Exact = sale.lots.iter().map(|l| l.basis_usd.clone()).sum();
            let input = self.child(
                "spend_input",
                json!({"spend_id": spend.id, "position": n, "utxo_id": rec.id, "sats_disposed": sats, "basis_usd": basis.stored(), "disposed_group_id": disposed}),
            )?;
            self.keep_snapshot(&input, Value::Object(snapshot))?;
            for lot in sale.lots {
                self.child(
                    "spend_lot",
                    json!({
                        "spend_id": spend.id, "spend_input_id": input.id, "position": position, "purchase_id": lot.purchase_id,
                        "acquired_date": lot.acquired, "sats": lot.sats, "basis_usd": lot.basis_usd.stored(), "is_fallback": lot.purchase_id.is_none(),
                    }),
                )?;
                position += 1;
            }
        }
        Ok(Done { new: true, answer: self.spend_answer(&spend)? })
    }

    /// The sale, and the coins in it whose proof is incomplete (SCHEMA Q5).
    fn spend_answer(&self, spend: &Record) -> ApiResult<Value> {
        let mut v = self.json(spend)?;
        let mut without = vec![];
        for input in self.children("spend_input", spend)? {
            if self.snapshot_of(&input)?["utxo"]["txid"].is_null() {
                without.push(input.str("utxo_id").map(str::to_owned));
            }
        }
        v["without_txid"] = json!(without);
        Ok(v)
    }

    pub fn undo_spend(&self, id: &str, m: &Map<String, Value>) -> ApiResult<Value> {
        let spend = self.to_undo("spend", id, m)?;
        let mut back = vec![];
        for input in self.children("spend_input", &spend)? {
            let snapshot = self.snapshot_of(&input)?;
            let coin = self.untouched(&input, &snapshot)?;
            for g in [input.str("disposed_group_id"), coin.str("purchase_group_id")].into_iter().flatten() {
                self.retire_group(g)?;
            }
            back.push(self.put_back(&coin, &snapshot)?);
        }
        if back.is_empty() {
            return Err(ApiError::Conflict);
        }
        self.finish_undo(&spend, back)
    }

    // ---- Transfers ----

    pub fn transfer(&self, m: &Map<String, Value>) -> ApiResult<Done> {
        only(m, &["inputs", "destination", "change", "network_fees_sats", "transfer_date", "label", "external_id"])?;
        if let Some(rec) = self.earlier("transfer", m)? {
            return Ok(Done { new: false, answer: self.transfer_answer(&rec)? });
        }
        let side = |k: &str, extra: &[&str]| -> ApiResult<Map<String, Value>> {
            let v = match m.get(k) {
                None | Some(Value::Null) => return Ok(Map::new()),
                Some(v) => v.as_object().ok_or_else(|| invalid(k))?.clone(),
            };
            only(&v, &[COIN_KEYS, &["txid", "vout"], extra].concat())?;
            Ok(v)
        };
        let (destination, change) = (side("destination", &["amount_sats"])?, side("change", &[])?);
        let inputs = self.inputs(&rows(m, "inputs", &["utxo_id", "expected_version"])?)?;
        let to = Self::audience(&inputs, "utxo_ids")?;
        let read = inputs.iter().map(|r| coins::read(self.tx, r)).collect::<Result<Vec<_>, _>>()?;
        let all: Vec<Coin> = read.iter().map(|(c, _)| c.clone()).collect();
        // A lot without a purchase needs a date of its own, or a later sale couldn't tell its age.
        let undated = |c: &Coin| c.received.is_none() && (c.pieces.iter().map(|p| p.sats).sum::<u64>() < c.sats || c.pieces.iter().any(|p| p.acquired.is_none()));
        if all.iter().any(undated) {
            return Err(invalid("received_date"));
        }

        let total: u64 = all.iter().map(|c| c.sats).sum();
        let fees = whole(m, "network_fees_sats", None)?;
        let most = total.checked_sub(fees).filter(|n| *n > 0).ok_or_else(|| invalid("network_fees_sats"))?;
        let send = whole(&destination, "amount_sats", Some(most))?;
        if send == 0 || send > most {
            return Err(invalid("amount_sats"));
        }
        if send == most && !change.is_empty() {
            // Nothing is left for it, so the person has a wrong number somewhere.
            return Err(invalid("change"));
        }
        let same = |k: &str| destination.get(k).is_some_and(|v| !v.is_null() && Some(v) == change.get(k));
        if same("address") {
            return Err(invalid("address"));
        }
        let moved = moves::transfer(&all, fees, send).ok_or_else(|| invalid("amount_sats"))?;

        let mut before: BTreeMap<&str, u64> = BTreeMap::new();
        for (coin, fees) in &read {
            for (p, fee) in coin.pieces.iter().zip(fees) {
                if let Some(id) = &p.purchase_id {
                    *before.entry(id).or_default() += p.sats + fee;
                }
            }
        }
        let mut body = pick(m, &["transfer_date", "label", "external_id"]);
        body.insert("network_fees_sats".into(), json!(fees));
        let transfer = self.make("transfer", body, &to)?;
        for (n, (rec, (coin, fees))) in inputs.iter().zip(&read).enumerate() {
            let mut snapshot = self.portrait(rec, coin, fees)?;
            if let Some(g) = rec.str("purchase_group_id") {
                self.retire_group(g)?;
            }
            let after = self.change(rec, json!({"status": "moved"}))?;
            snapshot.insert("after".into(), Self::state_of(&after));
            let name = snapshot["wallet_name"].clone();
            let row = self.child("transfer_input", json!({"transfer_id": transfer.id, "position": n, "utxo_id": rec.id, "amount_sats": coin.sats, "wallet_name": name}))?;
            self.keep_snapshot(&row, Value::Object(snapshot))?;
        }

        // The new lots know only this transfer's fee. Sats a purchase lost to earlier fees, or to a
        // lot this fee took whole, are still gone: the purchase itself remembers them from here on.
        for a in moved.destination.iter().chain(&moved.change).filter(|a| a.sats > 0) {
            if let Some(n) = a.purchase_id.as_deref().and_then(|id| before.get_mut(id)) {
                *n -= a.sats + a.fees_sats;
            }
        }
        let gone: BTreeMap<&str, u64> = before.into_iter().filter(|(_, n)| *n > 0).collect();

        self.open_wallet(&destination)?;
        let first = &inputs[0];
        let date = transfer.fields["transfer_date"].clone();
        let mut there = pick(&destination, COIN_KEYS);
        there.insert("received_date".into(), date.clone());
        if !there.contains_key("label") {
            there.extend(pick(m, &["label"]));
        }
        self.output(&transfer, "destination", there, outpoint(&destination)?, send, &moved.destination, &to, &gone)?;
        if send < most {
            let mut back = pick(&first.fields, &["wallet_id", "fund_id", "received_date"]);
            back.entry("received_date").or_insert(date);
            back.insert("label".into(), json!("Change"));
            if change.get("wallet_id").is_some_and(|v| !v.is_null()) {
                self.open_wallet(&change)?;
                // Another wallet's change isn't in the first wallet's fund unless the person says so.
                back.remove("fund_id");
            }
            back.extend(pick(&change, COIN_KEYS));
            self.output(&transfer, "change", back, outpoint(&change)?, most - send, &moved.change, &to, &BTreeMap::new())?;
        }
        // After the new lots exist, so that no moment shows these sats as free.
        for (id, sats) in &gone {
            self.keep_used(id, *sats as i64)?;
        }
        Ok(Done { new: true, answer: self.transfer_answer(&transfer)? })
    }

    fn keep_used(&self, purchase: &str, by: i64) -> ApiResult<()> {
        let p = self.load("purchase", purchase)?.filter(|p| p.deleted_utc.is_none()).ok_or(ApiError::Conflict)?;
        let now = sats_of(&p.fields, "used_elsewhere_sats") as i64 + by;
        if now < 0 {
            return Err(ApiError::Conflict);
        }
        self.change(&p, json!({"used_elsewhere_sats": now}))?;
        Ok(())
    }

    fn output(
        &self,
        transfer: &Record,
        role: &str,
        body: Map<String, Value>,
        at: Option<(String, u32)>,
        sats: u64,
        lots: &[Alloc],
        to: &Audience,
        fees_kept: &BTreeMap<&str, u64>,
    ) -> ApiResult<()> {
        let fees = lots.iter().map(|a| a.fees_sats).sum();
        let group = self.new_group("Transferred", "coin", lots, to)?;
        let rec = self.new_coin(body, at, sats, fees, &group, to)?;
        let (coin, its) = coins::read(self.tx, &rec)?;
        let mut snapshot = self.portrait(&rec, &coin, &its)?;
        snapshot.insert("after".into(), Self::state_of(&rec));
        snapshot.insert("fees_kept".into(), json!(fees_kept));
        let name = snapshot["wallet_name"].clone();
        let row = self.child("transfer_output", json!({"transfer_id": transfer.id, "role": role, "utxo_id": rec.id, "amount_sats": sats, "wallet_name": name}))?;
        self.keep_snapshot(&row, Value::Object(snapshot))
    }

    fn transfer_answer(&self, transfer: &Record) -> ApiResult<Value> {
        let mut v = self.json(transfer)?;
        v["destination"] = Value::Null;
        v["change"] = Value::Null;
        for out in self.children("transfer_output", transfer)? {
            let coin = out.str("utxo_id").map(|id| self.load("utxo", id)).transpose()?.flatten();
            if let (Some(role), Some(coin)) = (out.str("role"), coin) {
                v[role] = self.json(&coin)?;
            }
        }
        Ok(v)
    }

    pub fn undo_transfer(&self, id: &str, m: &Map<String, Value>) -> ApiResult<Value> {
        let transfer = self.to_undo("transfer", id, m)?;
        let outputs = self.children("transfer_output", &transfer)?;
        let inputs = self.children("transfer_input", &transfer)?;
        if outputs.is_empty() || inputs.is_empty() {
            return Err(ApiError::Conflict);
        }
        for out in &outputs {
            let snapshot = self.snapshot_of(out)?;
            let coin = self.untouched(out, &snapshot)?;
            self.shelve("utxo", "id", &coin.id, true)?;
            if let Some(g) = coin.str("purchase_group_id") {
                self.retire_group(g)?;
            }
            for (id, sats) in snapshot["fees_kept"].as_object().into_iter().flatten() {
                self.keep_used(id, -sats.as_i64().ok_or(ApiError::Conflict)?)?;
            }
        }
        let mut back = vec![];
        for input in &inputs {
            let snapshot = self.snapshot_of(input)?;
            back.push(self.put_back(&self.untouched(input, &snapshot)?, &snapshot)?);
        }
        self.finish_undo(&transfer, back)
    }
}

fn alloc_json(a: &Alloc) -> Value {
    json!({
        "purchase_id": a.purchase_id, "sats": a.sats, "fees_sats": a.fees_sats, "acquired_date": a.acquired,
        "basis_usd_total": a.basis_usd.as_ref().map(Exact::stored), "is_fallback": a.purchase_id.is_none(),
    })
}
