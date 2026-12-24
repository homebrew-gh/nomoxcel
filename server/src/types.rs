//! The 14 record types (SCHEMA.md §2) and the rules that hold for each on its own. What changes
//! several at once is in `ops.rs`.

use std::cell::Cell;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};

use homebrew_server::auth::Caller;
use homebrew_server::records::{self, CardParts, Field, Kind, Record, RecordHooks, RecordType, Write, WriteCtx};
use homebrew_server::{ApiError, ApiResult, State};

use crate::coins;
use crate::exact::Exact;
use crate::keys;

/// All the bitcoin there will ever be.
pub const MAX_SATS: i64 = 2_100_000_000_000_000;

const SHORT: Kind = Kind::Text(200);
const LONG: Kind = Kind::LongText(20_000);
/// Dollars and prices keep every digit they came with (SCHEMA §1.2).
const USD: Kind = Kind::Decimal { max_decimals: 30 };
const SATS: Kind = Kind::Int { min: 0, max: MAX_SATS };
const PLACE: Kind = Kind::Int { min: 0, max: 1_000_000 };
const PERCENT: Kind = Kind::Real { min: 0.0, max: 100.0 };

const ALL: &[Write] = &[Write::Create, Write::Edit, Write::Delete];

fn f(name: &'static str, kind: Kind) -> Field {
    Field::new(name, kind)
}
fn req(name: &'static str, kind: Kind) -> Field {
    Field::new(name, kind).required()
}
fn flag(name: &'static str) -> Field {
    Field::new(name, Kind::Bool).required().default(json!(false))
}

/// Every NoMoXcel record type, in SCHEMA §2's order.
///
/// Types whose Delete is closed here and who still have a delete route get it from `routes.rs`, which
/// first checks that nothing uses the record.
pub fn record_types() -> Vec<RecordType> {
    let t = |name, plural, table, fields| RecordType::new(name, plural, table, fields).hooks(Hooks(name));
    vec![
        t("wallet", "wallets", "wallets", vec![req("name", SHORT), flag("is_archived"), f("archived_utc", Kind::Timestamp)])
            .order_by("name", false)
            .archived("is_archived")
            .only_operations(&[Write::Delete]),
        t("fund", "funds", "funds", vec![req("name", SHORT)]).order_by("name", false).only_operations(&[Write::Delete]),
        t(
            "purchase",
            "purchases",
            "purchases",
            vec![
                req("exchange", SHORT),
                req("purchase_date", Kind::Date),
                req("amount_sats", SATS),
                req("price_usd_per_btc", USD),
                f("reference_number", SHORT),
                req("used_elsewhere_sats", SATS).default(json!(0)),
            ],
        )
        .filters(&["exchange"])
        .order_by("purchase_date", true)
        .only_operations(&[Write::Delete]),
        t("purchase_group", "purchase-groups", "purchase_groups", vec![req("name", SHORT), req("role", Kind::Enum(&["coin", "disposed", "unlinked"]))])
            .filters(&["role"])
            .only_operations(ALL),
        t(
            "allocation",
            "allocations",
            "allocations",
            vec![
                req("purchase_group_id", Kind::Ref("purchase_group")),
                req("position", PLACE),
                f("purchase_id", Kind::Ref("purchase")),
                req("sats", SATS),
                req("fees_sats", SATS).default(json!(0)),
                f("acquired_date", Kind::Date),
                f("basis_usd_total", USD),
                flag("is_fallback"),
            ],
        )
        .child_of("purchase_group_id", "purchase_group")
        .filters(&["purchase_id"])
        .order_by("position", false)
        .only_operations(ALL),
        t(
            "utxo",
            "utxos",
            "utxos",
            vec![
                req("status", Kind::Enum(&["held", "spent", "moved"])).default(json!("held")),
                f("txid", Kind::Text(64)),
                f("vout", Kind::Int { min: 0, max: u32::MAX as i64 }),
                req("amount_sats", SATS),
                f("fees_sats", SATS),
                f("wallet_id", Kind::Ref("wallet")),
                f("fund_id", Kind::Ref("fund")),
                f("purchase_group_id", Kind::Ref("purchase_group")),
                f("label", SHORT),
                f("address", SHORT),
                f("received_date", Kind::Date),
                f("block_height", Kind::Int { min: 0, max: 1_000_000_000 }),
                f("derivation_hint", SHORT),
                f("cost_basis_usd_per_btc", USD),
            ],
        )
        .filters(&["status", "wallet_id", "fund_id"])
        .order_by("received_date", true)
        .archived("is_gone")
        .only_operations(&[Write::Create, Write::Delete]),
        t(
            "spend",
            "spends",
            "spends",
            vec![
                req("total_sats", SATS),
                req("sell_price_usd_per_btc", USD),
                req("exchange_vendor", SHORT),
                f("reference_number", SHORT),
                f("spend_date", Kind::Date),
                f("sale_fees_usd", USD),
                f("memo", LONG),
            ],
        )
        .order_by("spend_date", true)
        .only_operations(&[Write::Create, Write::Delete]),
        t(
            "spend_input",
            "spend-inputs",
            "spend_inputs",
            vec![
                req("spend_id", Kind::Ref("spend")),
                req("position", PLACE),
                f("utxo_id", Kind::Ref("utxo")),
                f("sats_disposed", SATS),
                f("basis_usd", USD),
                f("disposed_group_id", Kind::Ref("purchase_group")),
            ],
        )
        .child_of("spend_id", "spend")
        .filters(&["utxo_id"])
        .order_by("position", false)
        .only_operations(ALL),
        t(
            "spend_lot",
            "spend-lots",
            "spend_lots",
            vec![
                req("spend_id", Kind::Ref("spend")),
                // A row of the same sale, so it is always shared with this one. Not a `Ref`: the crate
                // shares one child at a time, and would refuse the first for naming the other.
                req("spend_input_id", Kind::Text(36)),
                req("position", PLACE),
                f("purchase_id", Kind::Ref("purchase")),
                f("acquired_date", Kind::Date),
                req("sats", SATS),
                req("basis_usd", USD),
                flag("is_fallback"),
            ],
        )
        .child_of("spend_id", "spend")
        .filters(&["purchase_id"])
        .order_by("position", false)
        .only_operations(ALL),
        t(
            "transfer",
            "transfers",
            "transfers",
            vec![req("transfer_date", Kind::Date), f("label", SHORT), req("network_fees_sats", SATS)],
        )
        .order_by("transfer_date", true)
        .only_operations(&[Write::Create, Write::Delete]),
        t(
            "transfer_input",
            "transfer-inputs",
            "transfer_inputs",
            vec![
                req("transfer_id", Kind::Ref("transfer")),
                req("position", PLACE),
                req("utxo_id", Kind::Ref("utxo")),
                req("amount_sats", SATS),
                f("wallet_name", SHORT),
            ],
        )
        .child_of("transfer_id", "transfer")
        .filters(&["utxo_id"])
        .order_by("position", false)
        .only_operations(ALL),
        t(
            "transfer_output",
            "transfer-outputs",
            "transfer_outputs",
            vec![
                req("transfer_id", Kind::Ref("transfer")),
                req("role", Kind::Enum(&["destination", "change"])),
                req("utxo_id", Kind::Ref("utxo")),
                req("amount_sats", SATS),
                f("wallet_name", SHORT),
            ],
        )
        .child_of("transfer_id", "transfer")
        .filters(&["utxo_id"])
        .order_by("role", true)
        .only_operations(ALL),
        t(
            "savings_goal",
            "savings-goals",
            "savings_goals",
            vec![
                req("name", SHORT),
                req("scope", Kind::Enum(&["overall", "fund", "wallet"])),
                f("fund_id", Kind::Ref("fund")),
                f("wallet_id", Kind::Ref("wallet")),
                req("target_unit", Kind::Enum(&["usd", "btc"])),
                req("target_value", USD),
            ],
        )
        .order_by("name", false),
        // Create has its own route, which makes it private when nothing is said (SCHEMA §2.10).
        t(
            "tax_profile",
            "tax-profiles",
            "tax_profiles",
            vec![
                req("filing_status", Kind::Enum(&["single", "married_joint"])),
                req("taxable_ordinary_income_usd", USD),
                req("state", SHORT),
                req("tax_rules_year", Kind::Int { min: 2009, max: 2200 }),
                f("state_cap_gains_rate_pct", PERCENT),
                f("state_rate_label", SHORT),
                f("local_cap_gains_rate_pct", PERCENT),
                f("local_rate_label", SHORT),
                f("rate_notes", LONG),
                flag("apply_md_cap_gains_surtax"),
            ],
        )
        .only_operations(&[Write::Create]),
    ]
}

/// What a person may change by an ordinary edit, for the types where that isn't everything
/// (SCHEMA §1.5).
fn open_fields(t: &str) -> Option<&'static [&'static str]> {
    match t {
        "utxo" => Some(&["label", "address", "wallet_id", "fund_id", "received_date", "derivation_hint", "block_height"]),
        "spend" => Some(&["sell_price_usd_per_btc", "exchange_vendor", "reference_number", "spend_date", "sale_fees_usd", "memo"]),
        "transfer" => Some(&["label", "transfer_date"]),
        _ => None,
    }
}

thread_local! {
    static OPERATING: Cell<bool> = const { Cell::new(false) };
}

/// While this lives, writes on this thread are an operation's own: the fields people can't change
/// alone may change. A transaction runs start to finish on one thread, so nothing else is let
/// through, and without it everything is refused.
pub struct Operating(bool);

impl Operating {
    pub fn start() -> Self {
        Operating(OPERATING.replace(true))
    }
    fn on() -> bool {
        OPERATING.get()
    }
}

impl Drop for Operating {
    fn drop(&mut self) {
        OPERATING.set(self.0);
    }
}

pub fn invalid(field: &str) -> ApiError {
    ApiError::Validation(field.into())
}

pub fn unknown_ref() -> ApiError {
    invalid("unknown record reference")
}

pub fn sats_of(rec: &Map<String, Value>, k: &str) -> u64 {
    rec.get(k).and_then(Value::as_i64).and_then(|n| u64::try_from(n).ok()).unwrap_or(0)
}

struct Hooks(&'static str);

impl RecordHooks for Hooks {
    fn validate(&self, rec: &Map<String, Value>) -> ApiResult<()> {
        let text = |k: &str| rec.get(k).and_then(Value::as_str);
        for k in ["price_usd_per_btc", "sell_price_usd_per_btc", "sale_fees_usd", "target_value", "taxable_ordinary_income_usd", "cost_basis_usd_per_btc"] {
            if text(k).is_some_and(|v| v.starts_with('-')) {
                return Err(invalid(k));
            }
        }
        match self.0 {
            "utxo" => {
                if text("txid").is_some_and(|t| !is_txid(t)) {
                    return Err(invalid("txid"));
                }
                if text("txid").is_none() && rec.get("vout").is_some_and(|v| !v.is_null()) {
                    return Err(invalid("vout"));
                }
            }
            "savings_goal" => {
                let scope = text("scope");
                for (k, want) in [("fund_id", "fund"), ("wallet_id", "wallet")] {
                    if (scope == Some(want)) != text(k).is_some() {
                        return Err(invalid(k));
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn derive(&self, tx: &Transaction<'_>, ctx: &WriteCtx<'_>, rec: &mut Map<String, Value>) -> ApiResult<()> {
        if let (Some(before), Some(open), false) = (ctx.before, open_fields(self.0), Operating::on()) {
            if let Some((k, _)) = rec.iter().find(|(k, v)| !open.contains(&k.as_str()) && before.fields.get(*k).unwrap_or(&Value::Null) != *v) {
                return Err(invalid(&format!("{k} can't be changed")));
            }
        }
        match (self.0, ctx.before) {
            ("wallet", _) => {
                let archived = rec.get("is_archived").and_then(Value::as_bool) == Some(true);
                if !archived {
                    rec.insert("archived_utc".into(), Value::Null);
                } else if rec.get("archived_utc").is_none_or(Value::is_null) {
                    rec.insert("archived_utc".into(), json!(ctx.state.now()));
                }
            }
            ("purchase", before) => {
                let changed = |k: &str| before.is_none_or(|b| b.fields.get(k) != rec.get(k));
                if changed("amount_sats") || changed("used_elsewhere_sats") {
                    let assigned = match before {
                        Some(b) => coins::assigned_sats(tx, &b.id)?,
                        None => 0,
                    };
                    if sats_of(rec, "amount_sats") < assigned + sats_of(rec, "used_elsewhere_sats") {
                        return Err(invalid(if changed("amount_sats") { "amount_sats" } else { "used_elsewhere_sats" }));
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// A wallet's sealed setups go with it.
    fn after_hard_delete(&self, tx: &Transaction<'_>, _s: &State, rec: &Record) -> ApiResult<()> {
        if self.0 == "wallet" {
            crate::catchup::forget(tx, &rec.id, None)?;
        }
        Ok(())
    }

    fn after_write(&self, tx: &Transaction<'_>, ctx: &WriteCtx<'_>, rec: &Record) -> ApiResult<()> {
        if let Some(field) = keys::found_in(rec) {
            return Err(invalid(&field));
        }
        if rec.deleted_utc.is_some() {
            return Ok(());
        }
        let narrowed_or_shared = ctx.before.is_some_and(|b| b.visibility != rec.visibility);
        match self.0 {
            "tax_profile" if rec.visibility != "private" => return Err(invalid("visibility")),
            // A coin, its lots and their purchases are shared together or not at all: otherwise a
            // person would see a purchase with sats missing. `/share` does the lot of them.
            "utxo" | "spend" | "purchase" if narrowed_or_shared && !Operating::on() && coins::has_lots(tx, rec)? => return Err(ApiError::Conflict),
            _ => {}
        }
        if self.0 == "utxo" {
            let changed = |k: &str| ctx.before.is_none_or(|b| b.fields.get(k) != rec.fields.get(k));
            if !Operating::on() && changed("wallet_id") {
                if let Some(w) = rec.str("wallet_id") {
                    wallet_open(tx, w)?;
                }
            }
            if changed("txid") || changed("vout") || changed("status") || ctx.before.is_some_and(|b| b.deleted_utc.is_some()) {
                coins::no_visible_twin(tx, ctx.caller, rec)?;
            }
        }
        // Coins answer with their lots' cost, so they read differently once a purchase does.
        if self.0 == "purchase" && ctx.before.is_some_and(|b| ["price_usd_per_btc", "purchase_date"].iter().any(|k| b.fields.get(*k) != rec.fields.get(*k))) {
            coins::touch_coins_of(tx, ctx.state, &rec.id)?;
        }
        Ok(())
    }

    fn list_filter_for(&self, _s: &State, caller: &Caller, key: &str, value: &str) -> Option<ApiResult<(String, Vec<SqlValue>)>> {
        let yes = |cond: &str| match value {
            "true" => Ok((cond.to_string(), vec![])),
            "false" => Ok((format!("NOT ({cond})"), vec![])),
            _ => Err(invalid(key)),
        };
        Some(match (self.0, key) {
            (_, "owner") => Owner::parse(value, caller).map(|o| o.sql()),
            ("purchase" | "spend" | "transfer", "year") => year(value).map(|y| {
                let column = match self.0 {
                    "purchase" => "purchase_date",
                    "spend" => "spend_date",
                    _ => "transfer_date",
                };
                (format!("substr(r.{column}, 1, 4) = ?"), vec![SqlValue::Text(y)])
            }),
            ("purchase", "unassigned") => yes(
                "r.amount_sats > r.used_elsewhere_sats + (SELECT COALESCE(SUM(a.sats + a.fees_sats), 0) FROM allocations a
                   WHERE a.purchase_id = r.id AND a.deleted_utc IS NULL)",
            ),
            ("utxo", "without_txid") => yes("r.txid IS NULL"),
            _ => return None,
        })
    }

    /// What `read_extras` adds, so that a client may send a whole record back.
    fn extra_keys(&self) -> &'static [&'static str] {
        match self.0 {
            "purchase" => &["assigned_sats", "unassigned_sats"],
            "utxo" => &["lots", "basis_usd", "basis_usd_per_btc"],
            "spend_input" | "transfer_input" | "transfer_output" => &["snapshot"],
            _ => &[],
        }
    }

    fn read_extras(&self, tx: &Transaction<'_>, rec: &Record, out: &mut Map<String, Value>) -> rusqlite::Result<()> {
        match self.0 {
            "purchase" => {
                let assigned = coins::assigned_sats(tx, &rec.id)?;
                let left = sats_of(&rec.fields, "amount_sats").saturating_sub(assigned + sats_of(&rec.fields, "used_elsewhere_sats"));
                out.insert("assigned_sats".into(), json!(assigned));
                out.insert("unassigned_sats".into(), json!(left));
            }
            "utxo" => coins::describe(tx, rec, out)?,
            "spend_input" | "transfer_input" | "transfer_output" => {
                let (name, snapshot) = coins::history(tx, rec)?;
                if out.contains_key("wallet_name") {
                    out.insert("wallet_name".into(), json!(name));
                }
                out.insert("snapshot".into(), snapshot);
            }
            _ => {}
        }
        Ok(())
    }

    fn card(&self, tx: &Transaction<'_>, s: &State, caller: &Caller, _rt: &RecordType, rec: &Record) -> CardParts {
        crate::cards::card(tx, s, caller, self.0, rec).unwrap_or_default()
    }

    fn search_text(&self, rt: &RecordType, rec: &Record) -> String {
        // The parts of a coin, sale or transfer are found through it, and a tax profile isn't found.
        if rt.parent.is_some() || matches!(self.0, "tax_profile" | "purchase_group") {
            return String::new();
        }
        let texts = rt.fields.iter().filter(|f| matches!(f.kind, Kind::Text(_) | Kind::LongText(_) | Kind::Date));
        texts.filter_map(|f| rec.str(f.name)).collect::<Vec<_>>().join(" ")
    }
}

pub fn is_txid(t: &str) -> bool {
    t.len() == 64 && t.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn year(v: &str) -> ApiResult<String> {
    if v.len() == 4 && v.bytes().all(|b| b.is_ascii_digit()) {
        Ok(v.to_string())
    } else {
        Err(invalid("year"))
    }
}

/// An archived wallet takes no new coins, as today.
pub fn wallet_open(tx: &Transaction<'_>, id: &str) -> ApiResult<()> {
    let archived: Option<bool> = tx.query_row("SELECT is_archived FROM wallets WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    if archived == Some(true) {
        return Err(invalid("wallet_id"));
    }
    Ok(())
}

/// `owner=me|<user id>|all` (SCHEMA §1.6).
pub enum Owner {
    All,
    Person(String),
}

impl Owner {
    pub fn parse(v: &str, caller: &Caller) -> ApiResult<Owner> {
        match v {
            "all" => Ok(Owner::All),
            "me" => Ok(Owner::Person(caller.user_id.clone())),
            u if uuid::Uuid::parse_str(u).is_ok() => Ok(Owner::Person(u.to_ascii_lowercase())),
            _ => Err(invalid("owner")),
        }
    }
    /// The condition on a table aliased `r`.
    pub fn sql(&self) -> (String, Vec<SqlValue>) {
        match self {
            Owner::All => ("1".into(), vec![]),
            Owner::Person(u) => ("r.owner_user_id = ?".into(), vec![SqlValue::Text(u.clone())]),
        }
    }
}

/// Live records of a type the caller can see, that meet a condition on the table aliased `r`.
pub fn visible_rows(tx: &Transaction<'_>, st: &State, caller: &Caller, household_id: &str, t: &str, cond: &str, args: Vec<SqlValue>, order: &str) -> rusqlite::Result<Vec<Record>> {
    let rt = st.app.record(t).expect("registered type");
    let (vis, vp) = records::visible_clause(caller);
    let mut p = vec![SqlValue::Text(household_id.into())];
    p.extend(args);
    p.extend(vp);
    let cols = rt.select_cols().split(", ").map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", ");
    let sql = format!("SELECT {cols} FROM {} r WHERE r.household_id = ? AND r.deleted_utc IS NULL AND ({cond}) AND {vis} ORDER BY {order}", rt.table);
    let mut stmt = tx.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(p), |r| records::row_to_record(rt, r))?.collect();
    rows
}

/// A record the caller can see, by type and id.
pub fn visible_record(tx: &Transaction<'_>, st: &State, caller: &Caller, t: &str, id: &str) -> rusqlite::Result<Option<Record>> {
    let Some(rt) = st.app.record(t) else { return Ok(None) };
    match records::load(tx, rt, id)? {
        Some(r) if records::can_see(tx, caller, &r)? => Ok(Some(r)),
        _ => Ok(None),
    }
}

pub fn dollars(rec: &Record, k: &str) -> Exact {
    rec.str(k).and_then(Exact::parse).unwrap_or_else(Exact::zero)
}
