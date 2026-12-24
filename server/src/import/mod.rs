//! The importer: one **Export everything** zip into this server's records (SCHEMA §8). It reads the
//! zip alone, never a relay, checks all of it, then writes all of it in one transaction or nothing.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, Query, State as AxState};
use axum::http::Method;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};

use homebrew_server::accounts::{household_tx, Household, Role};
use homebrew_server::auth::Caller;
use homebrew_server::cli::AppCommand;
use homebrew_server::records::{self, import_rows, Created};
use homebrew_server::routes::{Access, Ctx, RouteOpts, RouteTable};
use homebrew_server::util::{new_id, sha256_hex};
use homebrew_server::{ApiError, ApiResult, State};

pub mod json;
pub mod map;
pub mod shown;
pub mod totals;
pub mod zip;

use json::J;
use map::{name, record_type, Fate, Looks, Mapper, Plan};
use zip::{Export, Rec, Status, LISTS};

/// Every bad zip answers this one text; the log says which check it was.
const BAD_ZIP: ApiError = ApiError::BadRequest("invalid export file");
/// A sound zip made with a key this person's account doesn't have.
const OTHER_KEY: ApiError = ApiError::BadRequest("this export belongs to a different Nostr key");
/// Signs every row an import writes, as `importer:nostr`.
const IMPORTER: &str = "nostr";

/// Why the write transaction ended without a commit.
enum Stop {
    /// A dry run, or something that needs a look first: the report, and nothing kept.
    Report(Value),
    Api(ApiError),
}
impl From<ApiError> for Stop {
    fn from(e: ApiError) -> Self {
        Stop::Api(e)
    }
}
impl From<rusqlite::Error> for Stop {
    fn from(e: rusqlite::Error) -> Self {
        Stop::Api(e.into())
    }
}
impl From<homebrew_server::db::DbError> for Stop {
    fn from(e: homebrew_server::db::DbError) -> Self {
        Stop::Api(e.into())
    }
}

/// What the person asks for beside the zip.
#[derive(Default, Clone)]
pub struct Options {
    pub dry_run: bool,
    /// d tags of parts known to be missing, to import without them.
    pub accept_missing: Vec<String>,
}

struct Job {
    id: String,
    caller: Caller,
    slug: String,
    opts: Options,
    started: String,
}

/// Import `bytes` as `caller`, who must own the household. The report says what happened: its
/// `status` is `ok`, `refused` when something needs a look first, or `totals_differ`.
pub async fn run(s: &State, caller: &Caller, slug: &str, bytes: Bytes, opts: Options) -> ApiResult<Value> {
    let (c, sl) = (caller.clone(), slug.to_string());
    let (household_id, keys) = s
        .db
        .read(move |tx| -> ApiResult<(String, Vec<String>)> {
            let h = owned(tx, &c, &sl)?;
            let mut st = tx.prepare("SELECT pubkey FROM user_nostr_keys WHERE user_id = ?1")?;
            let keys = st.query_map([&c.user_id], |r| r.get(0))?.collect::<Result<_, _>>()?;
            Ok((h.id, keys))
        })
        .await?;
    let read = tokio::task::spawn_blocking(move || zip::read(&bytes)).await.map_err(ApiError::internal)?;
    let export = Arc::new(read.map_err(|why| {
        eprintln!("import refused: {why}");
        BAD_ZIP
    })?);
    if !keys.contains(&export.pubkey) {
        eprintln!("import refused: not this person's key");
        return Err(OTHER_KEY);
    }

    let job = Arc::new(Job { id: new_id(), caller: caller.clone(), slug: slug.into(), opts, started: s.now() });
    let (st, j, e) = (s.clone(), job.clone(), export.clone());
    let done = s.db.write(move |tx| -> Result<Value, Stop> { write(tx, &st, &j, &e) }).await;
    let (report, out) = match done {
        Ok(v) => return Ok(v),
        Err(Stop::Report(v)) => (v.clone(), Ok(v)),
        Err(Stop::Api(err @ (ApiError::NotFound | ApiError::Forbidden))) => return Err(err),
        // Everything was checked before writing, so any other error is ours, not the file's.
        Err(Stop::Api(err)) => (json!({"run_id": job.id, "status": "failed"}), Err(ApiError::internal(format!("import: {err}")))),
    };
    let st = s.clone();
    s.db.write(move |tx| -> ApiResult<()> { Ok(save_run(tx, &st, &job, &household_id, &export, &report)?) }).await?;
    out
}

/// The caller's household, when they are its owner; anyone else gets the answer for a missing one.
fn owned(tx: &Transaction<'_>, caller: &Caller, slug: &str) -> ApiResult<Household> {
    let h = household_tx(tx, caller, slug)?;
    if h.role != Role::Owner || !caller.is_person() {
        return Err(ApiError::NotFound);
    }
    Ok(h)
}

fn save_run(tx: &Transaction<'_>, s: &State, job: &Job, household_id: &str, e: &Export, report: &Value) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO import_runs (id, household_id, user_id, started_utc, finished_utc, dry_run, zip_sha256, export_pubkey, exported_at, export_complete, status, report_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(id) DO UPDATE SET finished_utc = excluded.finished_utc, status = excluded.status, report_json = excluded.report_json",
        params![job.id, household_id, job.caller.user_id, job.started, s.now(), job.opts.dry_run, e.sha256, e.pubkey, e.exported_at, e.complete, report["status"].as_str(), report.to_string()],
    )?;
    Ok(())
}

/// What an earlier run did with an entry.
struct Prior {
    sha: String,
    outcome: String,
    target: Option<(String, String)>,
}

/// Everything decided about an export before anything is written.
struct Decided {
    /// By list; the records that aren't lists are under `singles`.
    fates: BTreeMap<&'static str, Vec<Fate>>,
    hidden: shown::Hidden,
    first: bool,
}

fn write(tx: &Transaction<'_>, s: &State, job: &Job, e: &Export) -> Result<Value, Stop> {
    let h = owned(tx, &job.caller, &job.slug)?;
    let user = &job.caller.user_id;

    let mut prior: HashMap<(String, String), Prior> = HashMap::new();
    {
        let mut st = tx.prepare("SELECT ef_type, item_key, entry_sha256, outcome, target_type, target_id FROM import_items WHERE household_id = ?1 AND user_id = ?2")?;
        let mut rows = st.query(params![h.id, user])?;
        while let Some(r) = rows.next()? {
            let target = r.get::<_, Option<String>>(4)?.zip(r.get(5)?);
            prior.insert((r.get(0)?, r.get(1)?), Prior { sha: r.get(2)?, outcome: r.get(3)?, target });
        }
    }

    // What becomes of each entry, and the row each old id leads to.
    let mut looks = Looks::new();
    let mut look = |list: &'static str, v: Value| looks.entry(list).or_default().push(v);
    let mut d = Decided { fates: BTreeMap::new(), hidden: shown::hidden(e), first: prior.is_empty() };
    let mut ids: BTreeMap<&'static str, HashMap<String, String>> = LISTS.iter().map(|t| (*t, HashMap::new())).collect();
    let mut gone: HashSet<String> = HashSet::new();
    for ((ty, key), p) in &prior {
        let (Some(ty), Some((rt, id))) = (LISTS.iter().find(|t| *t == ty), &p.target) else { continue };
        let live = s.app.record(rt).map(|rt| tx.prepare_cached(&format!("SELECT 1 FROM {} WHERE id = ?1 AND deleted_utc IS NULL", rt.table))?.exists([id])).transpose()?;
        if live == Some(true) {
            ids.entry(ty).or_default().insert(key.clone(), id.clone());
        } else if *ty == "utxos" {
            gone.insert(key.clone());
        }
    }
    for ty in LISTS.iter().copied() {
        let mut times: HashMap<String, usize> = HashMap::new();
        let mut fates = vec![];
        for (i, item) in e.lists[ty].items.iter().enumerate() {
            let old = shown::truthy(&item.data, "id");
            let key = old.map_or_else(|| format!("sha256-{}", sha256_hex(item.data.canonical().as_bytes())), str::to_string);
            let n = times.entry(key.clone()).or_default();
            *n += 1;
            let key = if *n > 1 { format!("{key}~{n}") } else { key };
            let hidden = d.hidden[ty][i];
            let new_row = || Some((record_type(ty), new_id()));
            let f = decide(prior.get(&(ty.to_string(), key.clone())), &item.data, key, if hidden.is_some() { "not_shown" } else { "written" }, new_row);
            if let (Some(reason), "not_shown") = (hidden, f.outcome) {
                look("not_shown", json!({"entry": name(ty, i), "reason": reason}));
            }
            if f.outcome == "changed_since_import" {
                look("changed_since_import", json!({"entry": name(ty, i)}));
            }
            if f.outcome != "already_present" && item.data.any_text(&crate::keys::looks_like_a_key) {
                look("problems", json!({"entry": name(ty, i), "reason": "looks_like_a_private_key"}));
            }
            if ["spends", "transfers"].contains(&ty) && f.outcome != "already_present" && map::unfinished(&item.data) {
                look("problems", json!({"entry": name(ty, i), "reason": "unfinished_operation"}));
            }
            if let (Some(old), Some((_, id)), "written") = (old, &f.row, f.outcome) {
                ids.entry(ty).or_default().entry(old.into()).or_insert_with(|| id.clone());
            }
            fates.push(f);
        }
        d.fates.insert(ty, fates);
    }
    let mut missing: Vec<&String> = e.lists.values().flat_map(|l| &l.missing).collect();
    let mut singles = vec![];
    for r in &e.singles {
        let (outcome, reason) = single(r);
        let new_row = || (outcome == "written").then(|| ("tax_profile", new_id()));
        let f = decide(prior.get(&(r.ty.clone(), r.d.clone())), &r.data, r.d.clone(), outcome, new_row);
        if let (Some(reason), "not_shown") = (reason, f.outcome) {
            look("not_shown", json!({"entry": single_name(r), "reason": reason}));
        }
        if r.ty == "tax_profile" && r.status == Status::Failed {
            missing.push(&r.d);
        }
        if f.outcome == "changed_since_import" {
            look("changed_since_import", json!({"entry": single_name(r)}));
        }
        if f.outcome != "already_present" && r.data.any_text(&crate::keys::looks_like_a_key) {
            look("problems", json!({"entry": single_name(r), "reason": "looks_like_a_private_key"}));
        }
        if f.outcome == "written" && tx.prepare("SELECT 1 FROM tax_profiles WHERE household_id = ?1 AND owner_user_id = ?2 AND deleted_utc IS NULL")?.exists(params![h.id, user])? {
            look("problems", json!({"entry": single_name(r), "reason": "already_exists"}));
        }
        singles.push(f);
    }
    d.fates.insert("singles", singles);
    for m in missing {
        if job.opts.accept_missing.contains(m) {
            look("accepted_missing", json!({"part": m}));
        } else {
            look("problems", json!({"part": m, "reason": "missing_part"}));
        }
    }

    let is_shown = |ty: &str, i: usize| d.hidden[ty][i].is_none();
    let mut plan = Mapper::new(e, &d.fates, &ids, &gone, &is_shown).run();
    for (list, found) in looks {
        plan.looks.entry(list).or_default().splice(0..0, found);
    }
    untouched(tx, s, e, &d, &mut plan)?;
    if !plan.looks["problems"].is_empty() {
        return Err(Stop::Report(refused(s, job, e, d, &plan, "refused", Value::Null)));
    }

    // Everything is known to be good; write it.
    save_run(tx, s, job, &h.id, e, &json!({"status": "ok"}))?;
    let _operating = crate::types::Operating::start();
    let rt = |t: &str| s.app.record(t).expect("registered type");
    for (id, status, _) in &plan.used_up {
        let coin = records::load(tx, rt("utxo"), id)?.ok_or(ApiError::Conflict)?;
        if let Some(g) = coin.str("purchase_group_id") {
            let lots = tx.prepare("SELECT id FROM allocations WHERE purchase_group_id = ?1 AND deleted_utc IS NULL")?.query_map([g], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
            for (t, id) in lots.iter().map(|id| ("allocation", id.as_str())).chain([("purchase_group", g)]) {
                if let Some(rec) = records::load(tx, rt(t), id)? {
                    records::soft_delete(tx, s, &job.caller, &h, rt(t), &rec)?;
                }
            }
        }
        let change = Map::from_iter([("status".to_string(), json!(status)), ("purchase_group_id".to_string(), Value::Null)]);
        records::edit(tx, s, &job.caller, &h, rt("utxo"), &coin, change, coin.version)?;
    }
    let rows = std::mem::take(&mut plan.rows);
    let mut counts = Rows::default();
    rows.iter().for_each(|r| counts.add(rt(&r.rtype).table, &r.body));
    let written = import_rows(tx, s, IMPORTER, &job.caller, &job.slug, rows)?;
    if written.iter().any(|c| matches!(c, Created::Existing(_))) {
        // `import_items` says these were never imported, yet a row carries their old id.
        return Err(ApiError::internal("an imported row without its bookkeeping").into());
    }
    for (table, id, snapshot) in &plan.snapshots {
        tx.prepare_cached(&format!("UPDATE {table} SET snapshot_json = ?2 WHERE id = ?1"))?.execute(params![id, snapshot.to_string()])?;
    }
    for id in &plan.deleted {
        tx.execute("UPDATE utxos SET deleted_utc = ?2 WHERE id = ?1", params![id, s.now()])?;
    }

    let mut over = false;
    for (t, id, entry) in plan.touches.iter().filter(|t| t.0 == "purchase") {
        let Some(p) = records::load(tx, rt(t), id)? else { continue };
        let sats = |k: &str| crate::types::sats_of(&p.fields, k);
        if crate::coins::assigned_sats(tx, id)? + sats("used_elsewhere_sats") > sats("amount_sats") {
            over = true;
            plan.looks.entry("problems").or_default().push(json!({"entry": entry, "reason": "purchase_over_assigned"}));
        }
    }
    let totals = totals::compare(tx, s, &job.caller, &h, e, &is_shown, &plan.still_listed, &ids, d.first)?;
    if over && !d.first {
        return Err(Stop::Report(refused(s, job, e, d, &plan, "refused", totals)));
    }
    if totals["status"] == "differ" {
        return Err(Stop::Report(refused(s, job, e, d, &plan, "totals_differ", totals)));
    }

    for (ty, fates) in &d.fates {
        for (i, f) in fates.iter().enumerate() {
            if !["written", "not_shown", "dropped", "refused_unknown_type"].contains(&f.outcome) {
                continue;
            }
            let (ef, data, event) = match *ty {
                "singles" => (e.singles[i].ty.as_str(), &e.singles[i].data, &e.singles[i].event_id),
                _ => (*ty, &e.lists[ty].items[i].data, &e.lists[ty].items[i].event_id),
            };
            let kept = f.row.is_none().then(|| data.text());
            let (tt, id) = f.row.as_ref().map_or((None, None), |(t, id)| (Some(t), Some(id)));
            tx.prepare_cached(
                "INSERT INTO import_items (household_id, user_id, ef_type, item_key, entry_sha256, event_id, outcome, target_type, target_id, kept_json, first_run_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(household_id, user_id, ef_type, item_key) DO UPDATE SET entry_sha256 = excluded.entry_sha256, event_id = excluded.event_id, outcome = excluded.outcome,
                   target_type = excluded.target_type, target_id = excluded.target_id, kept_json = excluded.kept_json, first_run_id = excluded.first_run_id
                   WHERE entry_sha256 <> excluded.entry_sha256 OR outcome <> excluded.outcome",
            )?
            .execute(params![h.id, user, ef, f.key, sha256_hex(data.canonical().as_bytes()), event, f.outcome, tt, id, kept, job.id])?;
        }
    }
    let rep = report(s, job, e, &d, &plan, "ok", &counts, totals);
    save_run(tx, s, job, &h.id, e, &rep)?;
    if job.opts.dry_run {
        return Err(Stop::Report(rep));
    }
    Ok(rep)
}

/// One entry's outcome, given what an earlier run did with it (SCHEMA §8.8).
fn decide(prior: Option<&Prior>, data: &J, key: String, new: &'static str, new_row: impl Fn() -> Option<(&'static str, String)>) -> Fate {
    if let Some(p) = prior.filter(|p| p.outcome == "written") {
        let same = p.sha == sha256_hex(data.canonical().as_bytes());
        let row = p.target.as_ref().map(|(t, id)| (homebrew_static(t), id.clone()));
        return Fate { outcome: if same { "already_present" } else { "changed_since_import" }, key, row };
    }
    // What stayed out is looked at again: a later export can have what it was missing.
    Fate { outcome: new, key, row: if new == "written" { new_row() } else { None } }
}

/// A record type's name for as long as the program runs.
fn homebrew_static(t: &str) -> &'static str {
    LISTS.iter().map(|ty| record_type(ty)).find(|n| *n == t).unwrap_or("tax_profile")
}

/// What a record that isn't a list becomes, and why the app doesn't show it if so.
fn single(r: &Rec) -> (&'static str, Option<&'static str>) {
    match (r.ty.as_str(), r.status) {
        ("settings", _) => ("dropped", None),
        ("tax_profile", Status::Live) if shown::tax_profile(&r.data) => ("written", None),
        ("tax_profile", Status::Tombstoned) => ("not_shown", Some("deleted")),
        ("tax_profile", _) => ("not_shown", Some("broken")),
        _ => ("refused_unknown_type", None),
    }
}

/// A known record by its type; one of an unknown type only as that, since its name could say anything.
fn single_name(r: &Rec) -> String {
    if zip::SINGLES.contains(&r.ty.as_str()) { r.ty.clone() } else { "unknown_type".into() }
}

/// New groups, coins, sales and transfers go in only when what they build on is as it was imported,
/// here and in the export (SCHEMA §8.8).
fn untouched(tx: &Transaction<'_>, s: &State, e: &Export, d: &Decided, plan: &mut Plan) -> rusqlite::Result<()> {
    let mut changed: HashSet<&str> = HashSet::new();
    let mut entries: HashMap<&str, &J> = HashMap::new();
    let mut fresh: HashSet<&str> = HashSet::new();
    for (ty, fates) in d.fates.iter().filter(|(ty, _)| **ty != "singles") {
        for (i, f) in fates.iter().enumerate() {
            let Some((_, id)) = &f.row else { continue };
            match f.outcome {
                "written" => _ = fresh.insert(id),
                // Making a coin from a purchase writes `group_id` into it, so a purchase counts as
                // changed by what matters here: compared with its row below.
                "changed_since_import" if *ty != "purchases" => _ = changed.insert(id),
                _ => {}
            }
            entries.insert(id, &e.lists[ty].items[i].data);
        }
    }
    let mut bad = BTreeSet::new();
    for (t, id, entry) in plan.touches.iter().filter(|t| !fresh.contains(t.1.as_str())) {
        let rec = s.app.record(t).map(|rt| records::load(tx, rt, id)).transpose()?.flatten();
        let as_imported = rec.is_some_and(|r| {
            let same = *t != "purchase" || entries.get(id.as_str()).is_some_and(|p| {
                let decimal = |v: Option<&str>| v.and_then(crate::exact::Exact::parse);
                let price = match p.get("btc_price_usd") {
                    Some(J::Num(n)) => Some(n.as_str()),
                    _ => None,
                };
                shown::sats(p, "btc_amount_sats") == Some(crate::types::sats_of(&r.fields, "amount_sats"))
                    && decimal(price) == decimal(r.str("price_usd_per_btc"))
                    && shown::text(p, "purchase_date").and_then(|d| d.get(..10)) == r.str("purchase_date")
            });
            r.version == 1 && r.deleted_utc.is_none() && same
        });
        let ours = "SELECT 1 FROM allocations WHERE purchase_id = ?1 AND deleted_utc IS NULL AND created_by NOT LIKE 'importer:%'";
        if !as_imported || changed.contains(id.as_str()) || (*t == "purchase" && tx.prepare_cached(ours)?.exists([id])?) {
            bad.insert(entry.clone());
        }
    }
    let problems = plan.looks.entry("problems").or_default();
    problems.extend(bad.into_iter().map(|entry| json!({"entry": entry, "reason": "changed_since_import"})));
    let mut seen = HashSet::new();
    problems.retain(|p| seen.insert(p.to_string()));
    Ok(())
}

// ---- The report ----

/// Rows written, by table, and how much of the proof came across (SCHEMA §8.6).
#[derive(Default)]
struct Rows {
    tables: BTreeMap<&'static str, usize>,
    more: BTreeMap<&'static str, usize>,
}

impl Rows {
    fn add(&mut self, table: &'static str, body: &Map<String, Value>) {
        *self.tables.entry(table).or_default() += 1;
        let has = |k: &str| body.get(k).is_some_and(|v| !v.is_null());
        let is = |k: &str, v: &str| body.get(k).and_then(Value::as_str) == Some(v);
        let kinds: &[(&'static str, bool)] = match table {
            "utxos" => &[
                ("utxos_held", is("status", "held")),
                ("utxos_spent", is("status", "spent")),
                ("utxos_moved", is("status", "moved")),
                ("utxos_with_txid", has("txid")),
                ("utxos_without_txid", !has("txid")),
            ],
            "purchases" => &[("purchases_with_reference", has("reference_number")), ("purchases_without_reference", !has("reference_number"))],
            _ => return,
        };
        for (k, yes) in kinds {
            *self.more.entry(k).or_default() += usize::from(*yes);
        }
    }
}

/// The report of a run that kept nothing: what would have been written was held back.
fn refused(s: &State, job: &Job, e: &Export, mut d: Decided, plan: &Plan, status: &str, totals: Value) -> Value {
    d.fates.values_mut().flatten().filter(|f| f.outcome == "written").for_each(|f| f.outcome = "held_back");
    report(s, job, e, &d, plan, status, &Rows::default(), totals)
}

fn report(s: &State, job: &Job, e: &Export, d: &Decided, plan: &Plan, status: &str, rows: &Rows, totals: Value) -> Value {
    let mut types = Map::new();
    for ty in LISTS {
        let mut outcomes: BTreeMap<&str, usize> = BTreeMap::new();
        d.fates[ty].iter().for_each(|f| *outcomes.entry(f.outcome).or_default() += 1);
        let shown = d.hidden[ty].iter().filter(|h| h.is_none()).count();
        let l = &e.lists[ty];
        types.insert((*ty).into(), json!({"in_export": l.items.len(), "expected_in_app": shown, "outcomes": outcomes, "older_copies_left_out": l.superseded}));
    }
    for (r, f) in e.singles.iter().zip(&d.fates["singles"]) {
        let t = types.entry(single_name(r)).or_insert_with(|| json!({"in_export": 0, "expected_in_app": 0, "outcomes": {}}));
        let n = |v: &Value| json!(v.as_u64().unwrap_or(0) + 1);
        t["in_export"] = n(&t["in_export"]);
        if single(r).0 == "written" {
            t["expected_in_app"] = n(&t["expected_in_app"]);
        }
        t["outcomes"][f.outcome] = n(&t["outcomes"][f.outcome]);
    }
    let mut tables: BTreeMap<&str, usize> = s.app.records.iter().map(|rt| (rt.table, 0)).collect();
    tables.extend(&rows.tables);
    json!({
        "run_id": job.id, "status": status, "dry_run": job.opts.dry_run, "first_import": d.first, "started_utc": job.started, "finished_utc": s.now(),
        "zip_sha256": e.sha256, "exported_at": e.exported_at, "export_complete": e.complete,
        "types": types, "rows": tables, "proof": rows.more, "totals": totals, "needs_look": plan.looks,
    })
}

// ---- Routes and the command ----

pub fn register(t: &mut RouteTable) {
    let upload = RouteOpts { access: Access::Session, max_body: homebrew_server::files::MAX_UPLOAD, binary_body: true };
    t.add_with(Method::POST, "/households/{slug}/import/export-zip", upload, import_route);
    t.add(Method::GET, "/households/{slug}/import/runs", Access::Session, runs_route);
    t.add(Method::GET, "/households/{slug}/import/runs/{id}", Access::Session, run_route);
}

/// `?dry_run=true`, and `accept_missing=<d tag>` once for each missing part to go on without.
async fn import_route(
    AxState(s): AxState<State>,
    Extension(ctx): Extension<Ctx>,
    Path(slug): Path<String>,
    Query(q): Query<Vec<(String, String)>>,
    b: Bytes,
) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let mut opts = Options::default();
    for (k, v) in q {
        match (k.as_str(), v.as_str()) {
            ("dry_run", "true" | "false") => opts.dry_run = v == "true",
            ("dry_run", _) => return Err(ApiError::Validation("dry_run".into())),
            ("accept_missing", _) => opts.accept_missing.push(v),
            _ => {}
        }
    }
    Ok(Json(run(&s, &caller, &slug, b, opts).await?).into_response())
}

const RUN_COLS: &str = "id, started_utc, finished_utc, dry_run, status, exported_at, export_complete, zip_sha256, report_json";

fn run_json(r: &rusqlite::Row<'_>, full: bool) -> rusqlite::Result<Value> {
    let mut v = json!({
        "id": r.get::<_, String>(0)?, "started_utc": r.get::<_, String>(1)?, "finished_utc": r.get::<_, Option<String>>(2)?, "dry_run": r.get::<_, bool>(3)?,
        "status": r.get::<_, String>(4)?, "exported_at": r.get::<_, String>(5)?, "export_complete": r.get::<_, bool>(6)?, "zip_sha256": r.get::<_, String>(7)?,
    });
    if full {
        v["report"] = serde_json::from_str(&r.get::<_, String>(8)?).unwrap_or(Value::Null);
    }
    Ok(v)
}

/// The caller's own runs, newest first.
async fn runs_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path(slug): Path<String>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let runs = s
        .db
        .read(move |tx| -> ApiResult<Vec<Value>> {
            let h = household_tx(tx, &caller, &slug)?;
            let mut st = tx.prepare(&format!("SELECT {RUN_COLS} FROM import_runs WHERE household_id = ?1 AND user_id = ?2 ORDER BY id DESC LIMIT 100"))?;
            let v = st.query_map(params![h.id, caller.user_id], |r| run_json(r, false))?.collect::<Result<_, _>>()?;
            Ok(v)
        })
        .await?;
    Ok(Json(json!({"runs": runs})).into_response())
}

async fn run_route(AxState(s): AxState<State>, Extension(ctx): Extension<Ctx>, Path((slug, id)): Path<(String, String)>) -> ApiResult<Response> {
    let caller = ctx.caller()?.clone();
    let run = s
        .db
        .read(move |tx| -> ApiResult<Value> {
            let h = household_tx(tx, &caller, &slug)?;
            let sql = format!("SELECT {RUN_COLS} FROM import_runs WHERE household_id = ?1 AND user_id = ?2 AND id = ?3");
            tx.query_row(&sql, params![h.id, caller.user_id, id], |r| run_json(r, true)).optional()?.ok_or(ApiError::NotFound)
        })
        .await?;
    Ok(Json(run).into_response())
}

/// The command line as the crate's parser wants it: a value for `--dry-run`, and one flag for all the
/// parts to go on without, since it keeps only the last of a flag said twice.
pub fn arguments(argv: Vec<String>) -> Vec<String> {
    let (mut out, mut accept) = (vec![], vec![]);
    let mut it = argv.into_iter();
    while let Some(a) = it.next() {
        if a == "--dry-run" {
            out.push("--dry-run=true".into());
        } else if a == "--accept-missing" {
            accept.extend(it.next());
        } else if let Some(v) = a.strip_prefix("--accept-missing=") {
            accept.push(v.into());
        } else {
            out.push(a);
        }
    }
    if !accept.is_empty() {
        out.push(format!("--accept-missing={}", accept.join(",")));
    }
    out
}

/// `nomoxcel import --data DIR --household SLUG --user NAME --zip FILE [--dry-run]
/// [--accept-missing D_TAG]…`. (`--data` is read by the crate.)
pub fn command() -> AppCommand {
    Arc::new(|s, args| {
        Box::pin(async move {
            let need = |k: &str| args.flag(k).map(str::to_string).ok_or(format!("import needs --{k}"));
            let (slug, user, path) = (need("household")?, need("user")?, need("zip")?);
            let accept_missing = args.flag("accept-missing").map_or(vec![], |v| v.split(',').map(str::to_string).collect());
            let opts = Options { dry_run: args.flag("dry-run") == Some("true"), accept_missing };
            let bytes = std::fs::read(&path).map_err(|e| format!("can't read the zip: {e}"))?;
            let caller = s.db.with_conn(|c| {
                let id: Option<String> = c.query_row("SELECT id FROM users WHERE username = ?1", [&user], |r| r.get(0)).optional()?;
                id.map_or(Ok(None), |id| homebrew_server::backup::person_caller(c, &id))
            });
            let caller = caller.map_err(|e| e.to_string())?.ok_or("no such user")?;
            let rep = run(&s, &caller, &slug, bytes.into(), opts).await.map_err(|e| e.to_string())?;
            println!("{}", serde_json::to_string_pretty(&rep).unwrap_or_default());
            match rep["status"].as_str() {
                Some("ok") => Ok(()),
                Some("totals_differ") => Err("nothing was imported: the totals don't match (see totals above)".into()),
                _ => Err("nothing was imported: see needs_look.problems above".into()),
            }
        })
    })
}
