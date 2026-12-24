//! Shared test setup: a household with every role, and one record of every type. All of it is made
//! up: txids count up from 1 and addresses say so.
#![allow(dead_code)]

pub mod export;
pub mod mempool;
pub mod rebuild;

use std::sync::atomic::{AtomicU64, Ordering};

#[allow(unused_imports)]
pub use homebrew_server::testkit::{Cred, Person, Resp, TestServer};
pub use serde_json::{json, Value};

pub struct World {
    pub ts: TestServer,
    /// Household `home`: olive (owner), max (contributor), rita (reader).
    pub home: String,
    /// Household `away`: stranger (owner).
    pub away: String,
    pub owner: Person,
    pub member: Person,
    pub reader: Person,
    pub stranger: Person,
    pub admin: Person,
}

/// The app, asking nobody for a price.
pub fn quiet() -> homebrew_server::App {
    nomoxcel::app_with(nomoxcel::prices::Prices::new(None, true))
}

pub fn world() -> World {
    world_with(quiet())
}

pub fn world_with(app: homebrew_server::App) -> World {
    world_on(TestServer::new(app))
}

pub fn world_on(ts: TestServer) -> World {
    let owner = ts.person("olive", false);
    let member = ts.person("max", false);
    let reader = ts.person("rita", false);
    let stranger = ts.person("stranger", false);
    let admin = ts.person("ada", true);
    let home = ts.household("home", &owner);
    ts.join(&home, &member, "contributor");
    ts.join(&home, &reader, "reader");
    let away = ts.household("away", &stranger);
    World { ts, home, away, owner, member, reader, stranger, admin }
}

pub fn b(p: &Person) -> Cred<'_> {
    Cred::Bearer(&p.session)
}

pub fn id(v: &Value) -> String {
    v["id"].as_str().unwrap_or_else(|| panic!("no id in {v}")).to_string()
}

pub fn text(r: &Resp) -> String {
    String::from_utf8_lossy(&r.body).into_owned()
}

/// Every record type: (type, plural).
pub const TYPES: &[(&str, &str)] = &[
    ("wallet", "wallets"),
    ("fund", "funds"),
    ("purchase", "purchases"),
    ("purchase_group", "purchase-groups"),
    ("allocation", "allocations"),
    ("utxo", "utxos"),
    ("spend", "spends"),
    ("spend_input", "spend-inputs"),
    ("spend_lot", "spend-lots"),
    ("transfer", "transfers"),
    ("transfer_input", "transfer-inputs"),
    ("transfer_output", "transfer-outputs"),
    ("savings_goal", "savings-goals"),
    ("tax_profile", "tax-profiles"),
];

pub fn plural(t: &str) -> &'static str {
    TYPES.iter().find(|(n, _)| *n == t).map(|(_, p)| *p).unwrap_or_else(|| panic!("type {t}"))
}

pub fn table(t: &str) -> String {
    plural(t).replace('-', "_")
}

pub fn url(slug: &str, t: &str, id: &str) -> String {
    format!("{}/{id}", base(slug, plural(t)))
}

pub fn base(slug: &str, tail: &str) -> String {
    format!("/api/v1/households/{slug}/{tail}")
}

/// A made-up txid nobody else in this test run has.
pub fn txid() -> String {
    static N: AtomicU64 = AtomicU64::new(1);
    format!("{:064x}", N.fetch_add(1, Ordering::Relaxed))
}

/// POST that must succeed.
pub async fn made(ts: &TestServer, who: Cred<'_>, slug: &str, tail: &str, body: Value) -> Value {
    let r = ts.post(&base(slug, tail), who, &body).await;
    assert!(r.code() == 200 || r.code() == 201, "POST {tail} {body}: {} {}", r.code(), text(&r));
    r.json
}

pub async fn get(ts: &TestServer, who: Cred<'_>, slug: &str, tail: &str) -> Value {
    let r = ts.get(&base(slug, tail), who).await;
    assert_eq!(r.code(), 200, "GET {tail}: {}", text(&r));
    r.json
}

/// A purchase, bought on 2 January 2020 at 10,000 dollars unless the body says otherwise.
pub async fn buy(ts: &TestServer, who: Cred<'_>, slug: &str, visibility: &str, sats: u64, more: Value) -> Value {
    let mut body = json!({"exchange": "Exchange 1", "purchase_date": "2020-01-02", "amount_sats": sats, "price_usd_per_btc": "10000", "visibility": visibility});
    body.as_object_mut().unwrap().extend(more.as_object().cloned().unwrap_or_default());
    made(ts, who, slug, "purchases", body).await
}

pub async fn wallet(ts: &TestServer, who: Cred<'_>, slug: &str, visibility: &str, name: &str) -> String {
    id(&made(ts, who, slug, "wallets", json!({"name": name, "visibility": visibility})).await)
}

/// A coin made of whole new purchases of these sats, in `wallet`.
pub async fn coin(ts: &TestServer, who: Cred<'_>, slug: &str, visibility: &str, wallet: &str, sats: &[u64], fees: u64) -> Value {
    let mut take = vec![];
    for s in sats {
        take.push(json!({"purchase_id": id(&buy(ts, who, slug, visibility, *s, json!({})).await), "gross_sats": s}));
    }
    made(ts, who, slug, "utxos/assign", json!({"purchases": take, "fees_sats": fees, "wallet_id": wallet, "received_date": "2020-02-03", "address": "made-up-address-0"})).await
}

pub fn input(coin: &Value) -> Value {
    json!({"utxo_id": coin["id"], "expected_version": coin["version"]})
}

pub fn sale(coin: &Value, sats: u64) -> Value {
    json!({
        "inputs": [{"utxo_id": coin["id"], "expected_version": coin["version"], "sats": sats}],
        "sell_price_usd_per_btc": "60000", "exchange_vendor": "Exchange 9", "spend_date": "2024-05-06",
    })
}

/// One record of every type, made by `who` in `slug` with `visibility`, except that a tax profile is
/// always private. A one-per-person tax profile is reused. Returns (type, id).
///
/// The purchase, the group, the allocation and the coin are of a coin still held.
pub async fn make_all(ts: &TestServer, who: Cred<'_>, slug: &str, visibility: &str, n: usize) -> Vec<(&'static str, String)> {
    let w = wallet(ts, who, slug, visibility, &format!("Cold {n}")).await;
    let fund = id(&made(ts, who, slug, "funds", json!({"name": format!("Stack {n}"), "visibility": visibility})).await);
    let goal = id(&made(ts, who, slug, "savings-goals", json!({"name": format!("One coin {n}"), "scope": "fund", "fund_id": fund, "target_unit": "btc", "target_value": "1", "visibility": visibility})).await);
    let held = coin(ts, who, slug, visibility, &w, &[50_000, 60_000], 100).await;
    let held = ts.patch(&url(slug, "utxo", &id(&held)), who, &json!({"fund_id": fund, "label": format!("Held {n}"), "expected_version": held["version"]})).await.json;
    let sold = coin(ts, who, slug, visibility, &w, &[70_000], 0).await;
    let spend = id(&made(ts, who, slug, "spends", sale(&sold, 30_000)).await);
    let away = coin(ts, who, slug, visibility, &w, &[80_000], 0).await;
    let transfer = made(
        ts,
        who,
        slug,
        "transfers",
        json!({"inputs": [input(&away)], "destination": {"wallet_id": w, "amount_sats": 40_000}, "network_fees_sats": 200, "transfer_date": "2024-06-07", "label": format!("Move {n}")}),
    )
    .await;
    let r = ts.post(&base(slug, "tax-profiles"), who, &json!({"filing_status": "single", "taxable_ordinary_income_usd": "1", "state": "MD", "tax_rules_year": 2025})).await;
    let tax = match r.code() {
        201 => id(&r.json),
        409 => id(&get(ts, who, slug, "tax-profiles?owner=me").await["tax_profiles"][0]),
        c => panic!("tax profile: {c} {}", text(&r)),
    };
    let group = held["purchase_group_id"].as_str().unwrap().to_string();
    let first = |t: &str, k: &str, of: &str| -> String { ts.sql(|c| c.query_row(&format!("SELECT id FROM {} WHERE {k} = ?1 ORDER BY id LIMIT 1", table(t)), [of], |r| r.get(0)).unwrap()) };
    let transfer = id(&transfer);
    vec![
        ("wallet", w),
        ("fund", fund),
        ("purchase", held["lots"][0]["purchase_id"].as_str().unwrap().to_string()),
        ("purchase_group", group.clone()),
        ("allocation", first("allocation", "purchase_group_id", &group)),
        ("utxo", id(&held)),
        ("spend", spend.clone()),
        ("spend_input", first("spend_input", "spend_id", &spend)),
        ("spend_lot", first("spend_lot", "spend_id", &spend)),
        ("transfer", transfer.clone()),
        ("transfer_input", first("transfer_input", "transfer_id", &transfer)),
        ("transfer_output", first("transfer_output", "transfer_id", &transfer)),
        ("savings_goal", goal),
        ("tax_profile", tax),
    ]
}

/// The id of the first made record of type `t`.
pub fn of(made: &[(&'static str, String)], t: &str) -> String {
    made.iter().find(|(n, _)| *n == t).unwrap_or_else(|| panic!("no {t}")).1.clone()
}

/// Call an MCP tool over `/mcp`; returns `(is_error, text)`.
pub async fn mcp(ts: &TestServer, token: &str, tool: &str, args: Value) -> (bool, String) {
    let call = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}});
    let r = ts.post("/mcp", Cred::Bearer(token), &call).await;
    assert_eq!(r.code(), 200, "mcp {tool}: {}", text(&r));
    let res = &r.json["result"];
    (res["isError"].as_bool().unwrap_or(false), res["content"][0]["text"].as_str().unwrap_or("").to_string())
}

/// What `nomoxcel check` adds, on the database as it is now. Empty: all good.
pub fn problems(ts: &TestServer) -> Vec<String> {
    let app = nomoxcel::app();
    ts.sql(|c| app.checks.iter().flat_map(|f| f(&ts.state, c).unwrap()).collect())
}

/// Every row of NoMoXcel's own tables, as text by table and id, without the columns named.
pub fn dump(ts: &TestServer, without: &[&str]) -> std::collections::BTreeMap<String, String> {
    ts.sql(|c| {
        let mut out = std::collections::BTreeMap::new();
        for (t, _) in TYPES {
            let mut st = c.prepare(&format!("SELECT * FROM {}", table(t))).unwrap();
            let names: Vec<String> = st.column_names().iter().map(|n| n.to_string()).collect();
            let mut rows = st.query([]).unwrap();
            while let Some(r) = rows.next().unwrap() {
                let row: Vec<String> = names.iter().enumerate().filter(|(_, n)| !without.contains(&n.as_str())).map(|(i, n)| format!("{n}={:?}", r.get_ref(i).unwrap())).collect();
                out.insert(format!("{t} {}", r.get::<_, String>(0).unwrap()), row.join("|"));
            }
        }
        out
    })
}

/// A body that creates a record of a type people create directly.
pub fn body_for(t: &str, n: usize) -> Option<Value> {
    Some(match t {
        "wallet" | "fund" => json!({"name": format!("New {n}")}),
        "purchase" => json!({"exchange": format!("Exchange {n}"), "purchase_date": "2021-05-06", "amount_sats": 1000 + n, "price_usd_per_btc": "33333.333333333333333"}),
        "savings_goal" => json!({"name": format!("Goal {n}"), "scope": "overall", "target_unit": "usd", "target_value": "100000"}),
        "tax_profile" => json!({"filing_status": "single", "taxable_ordinary_income_usd": "1", "state": "MD", "tax_rules_year": 2025}),
        _ => return None,
    })
}

/// Types people edit, with a harmless edit.
pub fn edit_for(t: &str) -> Option<Value> {
    Some(match t {
        "wallet" | "fund" | "savings_goal" => json!({"name": "Edited"}),
        "purchase" => json!({"price_usd_per_btc": "12345.678", "reference_number": "edited"}),
        "utxo" | "transfer" => json!({"label": "Edited"}),
        "spend" => json!({"memo": "Edited"}),
        "tax_profile" => json!({"rate_notes": "Edited"}),
        _ => return None,
    })
}

pub fn version(ts: &TestServer, t: &str, id: &str) -> i64 {
    ts.count(&format!("SELECT version FROM {} WHERE id = '{id}'", table(t)))
}

/// How many rows each type has, and the sum of their versions: any write changes it.
pub fn tally(ts: &TestServer) -> Vec<(i64, i64)> {
    TYPES.iter().map(|(t, _)| (ts.count(&format!("SELECT count(*) FROM {}", table(t))), ts.count(&format!("SELECT coalesce(sum(version), 0) FROM {}", table(t))))).collect()
}

/// A write that every operation route would accept, made on fresh records: (path, body).
pub async fn operations(ts: &TestServer, who: Cred<'_>, slug: &str) -> Vec<(&'static str, String, Value)> {
    let w = wallet(ts, who, slug, "household", "Ops").await;
    let p = buy(ts, who, slug, "household", 9000, json!({})).await;
    let (a, z, l) = (coin(ts, who, slug, "household", &w, &[8000], 5).await, coin(ts, who, slug, "household", &w, &[8000, 500], 5).await, coin(ts, who, slug, "household", &w, &[700], 0).await);
    let (sold, moved) = (coin(ts, who, slug, "household", &w, &[8000], 5).await, coin(ts, who, slug, "household", &w, &[8000], 5).await);
    let spend = made(ts, who, slug, "spends", sale(&sold, 4000)).await;
    let to = json!({"wallet_id": w, "amount_sats": 3000});
    let transfer = made(ts, who, slug, "transfers", json!({"inputs": [input(&moved)], "destination": to, "network_fees_sats": 3, "transfer_date": "2024-01-01"})).await;
    vec![
        ("assign", "utxos/assign".into(), json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 4000}], "fees_sats": 7, "wallet_id": w})),
        ("link", format!("utxos/{}/link", id(&l)), json!({"txid": txid(), "vout": 0, "expected_version": l["version"]})),
        ("spend", "spends".into(), sale(&a, 5000)),
        ("undo_spend", format!("spends/{}/undo", id(&spend)), json!({"expected_version": spend["version"]})),
        ("transfer", "transfers".into(), json!({"inputs": [input(&z)], "destination": to, "network_fees_sats": 9, "transfer_date": "2024-01-01"})),
        ("undo_transfer", format!("transfers/{}/undo", id(&transfer)), json!({"expected_version": transfer["version"]})),
        ("batch", "purchases/batch".into(), json!({"purchases": [body_for("purchase", 1), body_for("purchase", 2)]})),
    ]
}

/// Import a zip through the route; `query` starts with `?` when there is one.
pub async fn import(ts: &TestServer, who: &Person, zip: &[u8], query: &str) -> Resp {
    ts.send_bytes("POST", &base("home", &format!("import/export-zip{query}")), b(who), Some(zip), Some("application/zip")).await
}
