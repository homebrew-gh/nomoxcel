//! Importing the same export again, or a newer one, and undoing what the old app did
//! (INVARIANTS N9, N4).

mod common;
use common::export::{generated, odd, ExportZipBuilder, Part, Size};
use common::*;

const SMALL: Size = Size { coins: 14, sales: 5, transfers: 4 };

fn outcomes(rep: &Value) -> std::collections::BTreeMap<String, u64> {
    let mut n = std::collections::BTreeMap::new();
    for t in rep["types"].as_object().unwrap().values() {
        for (o, k) in t["outcomes"].as_object().unwrap() {
            *n.entry(o.clone()).or_default() += k.as_u64().unwrap();
        }
    }
    n
}

async fn go(w: &World, z: &ExportZipBuilder) -> Value {
    let r = import(&w.ts, &w.owner, &z.zip(), "").await;
    assert_eq!(r.code(), 200, "{}", r.json);
    assert_eq!(problems(&w.ts), Vec::<String>::new());
    r.json
}

async fn good(w: &World, z: &ExportZipBuilder) -> Value {
    let rep = go(w, z).await;
    assert_eq!(rep["status"], json!("ok"), "{} {}", rep["needs_look"]["problems"], rep["totals"]["differ"]);
    rep
}

fn why(rep: &Value) -> Vec<String> {
    let mut v: Vec<String> = rep["needs_look"]["problems"].as_array().unwrap().iter().map(|p| format!("{} {}", p["entry"].as_str().unwrap(), p["reason"].as_str().unwrap_or("?"))).collect();
    v.sort();
    v
}

#[tokio::test(flavor = "multi_thread")]
async fn import_twice_creates_nothing() {
    let w = world();
    let mut z = generated(&w.owner.keys, 31, &SMALL).0;
    odd(&mut z);
    let first = good(&w, &z).await;
    let items = |w: &World| -> Vec<String> { w.ts.sql(|c| c.prepare("SELECT ef_type || item_key || outcome || coalesce(target_id, '') || first_run_id FROM import_items ORDER BY 1").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()) };
    let (rows, kept) = (dump(&w.ts, &[]), items(&w));
    let again = good(&w, &z).await;
    assert_eq!((dump(&w.ts, &[]), items(&w)), (rows, kept), "[N9] the same export wrote something");
    let (a, b1) = (outcomes(&first), outcomes(&again));
    assert_eq!((b1.get("written"), b1["already_present"], b1["not_shown"]), (None, a["written"], a["not_shown"]));
    assert!(again["rows"].as_object().unwrap().values().all(|n| n == 0));
    // Also after records were edited, sold and deleted here.
    let held = get(&w.ts, b(&w.owner), "home", "utxos").await["utxos"].as_array().unwrap().iter().filter(|c| c["lots"].as_array().is_some_and(|l| !l.is_empty()) && c["amount_sats"].as_u64() > Some(10)).cloned().collect::<Vec<_>>();
    made(&w.ts, b(&w.owner), "home", "spends", sale(&held[0], 5)).await;
    made(&w.ts, b(&w.owner), "home", "spends", sale(&held[1], held[1]["amount_sats"].as_u64().unwrap())).await;
    let p = &get(&w.ts, b(&w.owner), "home", "purchases").await["purchases"][0];
    let r = w.ts.patch(&url("home", "purchase", &id(p)), b(&w.owner), &json!({"price_usd_per_btc": "1.5", "expected_version": p["version"]})).await;
    assert_eq!(r.code(), 200);
    let goal = id(&get(&w.ts, b(&w.owner), "home", "savings-goals").await["savings_goals"][0]);
    assert_eq!(w.ts.delete(&url("home", "savings_goal", &goal), b(&w.owner)).await.code(), 204);
    let rows = dump(&w.ts, &[]);
    let third = good(&w, &z).await;
    assert_eq!(dump(&w.ts, &[]), rows, "[N9]");
    // The server has moved on, so the figures are shown and stop nothing.
    assert_eq!(third["totals"]["status"], json!("shown_only"));
    assert_ne!(third["totals"]["differ"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn import_concurrent_runs() {
    let w = world();
    let z = generated(&w.owner.keys, 32, &SMALL).0.zip();
    let all = [import(&w.ts, &w.owner, &z, ""), import(&w.ts, &w.owner, &z, ""), import(&w.ts, &w.owner, &z, "?dry_run=true"), import(&w.ts, &w.owner, &z, "")];
    let [a, b1, c, d] = all;
    let (a, b1, _, d) = tokio::join!(a, b1, c, d);
    let wrote: Vec<bool> = [a, b1, d].iter().map(|r| { assert_eq!(r.json["status"], json!("ok")); outcomes(&r.json).contains_key("written") }).collect();
    assert_eq!(wrote.iter().filter(|w| **w).count(), 1, "[N9] {wrote:?}");
    let alone = world();
    import(&alone.ts, &alone.owner, &generated(&alone.owner.keys, 32, &SMALL).0.zip(), "").await;
    assert_eq!(tally(&w.ts), tally(&alone.ts), "[N9]");
}

// ---- A newer export ----

fn buy_json(id: &str, sats: u64, group: &str) -> String {
    let group = if group.is_empty() { "null".into() } else { format!("\"{group}\"") };
    format!(r#"{{"id":"{id}","exchange":"E","purchase_date":"2020-01-01","btc_amount_sats":{sats},"btc_price_usd":10000,"group_id":{group}}}"#)
}
fn lots_json(p: &str, sats: u64) -> String {
    format!(r#"[{{"purchase_id":"{p}","sats":{sats},"fees_sats":0}}]"#)
}
fn group_json(id: &str, p: &str, sats: u64) -> String {
    format!(r#"{{"id":"{id}","name":"Assigned","purchase_ids":["{p}"],"allocations":{},"created_at":"2024-01-01T00:00:00.000Z"}}"#, lots_json(p, sats))
}
fn tx(n: u64) -> String {
    format!("{n:064x}")
}
fn coin_json(n: u64, sats: u64, group: &str) -> String {
    format!(r#"{{"id":"{}#0","txid":"{}","vout":0,"amount_sats":{sats},"fees_sats":0,"wallet_id":"w","fund_id":null,"group_id":"{group}","received_at":"2021-01-01"}}"#, tx(n), tx(n))
}
/// A sale of `sats` of coin `n`, which had `had`.
fn sale_json(id: &str, n: u64, group: &str, p: &str, had: u64, sats: u64) -> String {
    let c = format!("{}#0", tx(n));
    let usd = sats as f64 / 10_000.0;
    format!(
        r#"{{"id":"{id}","operation_id":"op-{id}","status":"committed","revision":1,"utxo_ids":["{c}"],"utxo_disposals":[{{"utxo_id":"{c}","sats_disposed":{sats},"cost_basis_usd":{usd},"lots":[{{"purchase_id":"{p}","acquired_at":"2020-01-01","sats_disposed":{sats},"basis_usd":{usd},"is_fallback":false}}]}}],"source_snapshots":[{{"utxo":{},"group_snapshot":{}}}],"total_sats":{sats},"sell_price_usd":50000,"exchange_vendor":"E"}}"#,
        coin_json(n, had, group),
        group_json(group, p, had)
    )
}
fn disposed(id: &str, n: u64) -> String {
    let s = format!("{}#0", tx(n));
    let step = |start: u32, by: u32| s.encode_utf16().fold(start, |h, c| (h ^ c as u32).wrapping_mul(by));
    format!("{id}:disposed:{:08x}{:08x}", step(0x811c9dc5, 0x01000193), step(0x9e3779b9, 0x85ebca6b))
}
/// Moves coin `n` into coin `to`, for a fee of 10.
fn move_json(id: &str, n: u64, group: &str, p: &str, sats: u64, to: u64) -> String {
    let side = |n: u64, sats: u64, fee: u64, group: &str, more: &str| {
        format!(r#"{{"utxo_id":"{}#0","txid":"{}","vout":0,"wallet_id":"w","wallet_name":"W","amount_sats":{sats},"group_id":"{group}","allocations":[{{"purchase_id":"{p}","sats":{sats},"fees_sats":{fee}}}]{more}}}"#, tx(n), tx(n))
    };
    format!(
        r#"{{"id":"{id}","operation_id":"op-{id}","status":"committed","revision":1,"transfer_date":"2022-01-01","network_fees_sats":10,"sources":[{}],"destination":{},"change":null}}"#,
        side(n, sats, 0, group, &format!(r#","group_snapshot":{}"#, group_json(group, p, sats))),
        side(to, sats - 10, 10, &format!("group-op-{id}"), "")
    )
}

/// Two coins: `1` of purchase a in group ga, `2` of purchase b in group gb; purchase c is free.
fn base_export(w: &World) -> ExportZipBuilder {
    let mut z = ExportZipBuilder::new(&w.owner.keys);
    z.list("wallets", [r#"{"id":"w","name":"W"}"#]);
    z.list("purchases", [buy_json("a", 1000, "ga"), buy_json("b", 2000, "gb"), buy_json("c", 3000, "")]);
    z.list("purchase_groups", [group_json("ga", "a", 1000), group_json("gb", "b", 2000)]);
    z.list("utxos", [coin_json(1, 1000, "ga"), coin_json(2, 2000, "gb")]);
    z
}

/// The same, later: coin 1 was sold whole, coin 2 moved to 3, and purchase c became coin 4.
fn later(z: &mut ExportZipBuilder) {
    z.list("purchases", [buy_json("a", 1000, "ga"), buy_json("b", 2000, "group-op-t"), buy_json("c", 3000, "gc"), buy_json("d", 50, "")]);
    z.list("purchase_groups", [group_json(&disposed("s", 1), "a", 1000), r#"{"id":"group-op-t","name":"Transferred","purchase_ids":["b"],"allocations":[{"purchase_id":"b","sats":1990,"fees_sats":10}],"created_at":"2024-01-01T00:00:00.000Z"}"#.to_string(), group_json("gc", "c", 3000)]);
    z.list("utxos", [coin_json(3, 1990, "group-op-t").replace("\"fees_sats\":0", "\"fees_sats\":10"), coin_json(4, 3000, "gc")]);
    z.list("spends", [sale_json("s", 1, "ga", "a", 1000, 1000)]);
    z.list("transfers", [move_json("t", 2, "gb", "b", 2000, 3)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn import_newer_export() {
    let w = world();
    let mut z = base_export(&w);
    good(&w, &z).await;
    later(&mut z);
    let rep = good(&w, &z).await;
    assert_eq!(outcomes(&rep)["written"], 1 + 3 + 2 + 1 + 1);
    // Purchases b and c changed only by which coin has them.
    assert_eq!(rep["needs_look"]["changed_since_import"], json!([{"entry": "purchases #2"}, {"entry": "purchases #3"}]));
    // The server now says what a fresh import of the newer export says.
    let fresh = world();
    let mut y = base_export(&fresh);
    later(&mut y);
    good(&fresh, &y).await;
    let figures = |p: Value| ["held_sats", "network_fee_sats", "utxo_count", "purchase_count", "invested_usd", "basis_usd_per_btc"].map(|k| p[k].clone());
    let a = figures(get(&w.ts, b(&w.owner), "home", "portfolio").await);
    assert_eq!(a, figures(get(&fresh.ts, b(&fresh.owner), "home", "portfolio").await), "[N9]");
    assert_eq!(rep["totals"]["differ"], json!([]));
    assert_eq!(w.ts.count("SELECT count(*) FROM utxos WHERE status = 'spent'") + w.ts.count("SELECT count(*) FROM utxos WHERE status = 'moved'"), 2, "[N9] a coin became two");
    let rows = dump(&w.ts, &[]);
    good(&w, &z).await;
    assert_eq!(dump(&w.ts, &[]), rows);
}

/// A new sale or move can't be laid over a coin that has changed here, or that the export has changed.
#[tokio::test(flavor = "multi_thread")]
async fn import_newer_export_stops_at_what_changed() {
    async fn try_after(change: impl AsyncFnOnce(&World), mut newer: impl FnMut(&mut ExportZipBuilder)) -> Vec<String> {
        let w = world();
        let mut z = base_export(&w);
        good(&w, &z).await;
        change(&w).await;
        let rows = dump(&w.ts, &[]);
        newer(&mut z);
        let rep = go(&w, &z).await;
        if rep["status"] != "ok" {
            assert_eq!((rep["status"].clone(), dump(&w.ts, &[])), (json!("refused"), rows), "[N9]");
        }
        why(&rep)
    }
    async fn coin(w: &World, sats: u64) -> Value {
        get(&w.ts, b(&w.owner), "home", "utxos").await["utxos"].as_array().unwrap().iter().find(|c| c["amount_sats"] == sats).unwrap().clone()
    }
    let since = |v: &[&str]| v.iter().map(|e| format!("{e} changed_since_import")).collect::<Vec<_>>();
    let nothing = async |_: &World| {};
    assert_eq!(try_after(nothing, later).await, since(&[]));
    // Sold here too.
    let sold = async |w: &World| { made(&w.ts, b(&w.owner), "home", "spends", sale(&coin(w, 1000).await, 100)).await; };
    assert_eq!(try_after(sold, later).await, since(&["purchase_groups #1", "spends #1"]));
    // Only relabelled: still not as it was imported.
    let label = async |w: &World| { let c = coin(w, 2000).await; assert_eq!(w.ts.patch(&url("home", "utxo", &id(&c)), b(&w.owner), &json!({"label": "x", "expected_version": 1})).await.code(), 200); };
    assert_eq!(try_after(label, later).await, since(&["transfers #1"]));
    let gone = async |w: &World| { let c = coin(w, 1000).await; assert_eq!(w.ts.delete(&url("home", "utxo", &id(&c)), b(&w.owner)).await.code(), 204); };
    assert_eq!(try_after(gone, later).await, since(&["spends #1"]));
    // The free purchase was made into a coin here.
    let used = async |w: &World| {
        let p = get(&w.ts, b(&w.owner), "home", "purchases").await["purchases"].as_array().unwrap().iter().find(|p| p["amount_sats"] == 3000).unwrap().clone();
        let to = get(&w.ts, b(&w.owner), "home", "wallets").await["wallets"][0]["id"].clone();
        made(&w.ts, b(&w.owner), "home", "utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 10}], "fees_sats": 0, "wallet_id": to})).await;
    };
    assert_eq!(try_after(used, later).await, since(&["purchase_groups #3"]));
    // A price corrected in the old app, on a purchase a new coin is made of.
    let corrected = |z: &mut ExportZipBuilder| {
        later(z);
        z.list("purchases", [buy_json("a", 1000, "ga"), buy_json("b", 2000, "group-op-t"), buy_json("c", 3000, "gc").replace("10000", "10001")]);
    };
    assert_eq!(try_after(nothing, corrected).await, since(&["purchase_groups #3"]));
    // Part of a coin that is already here was sold.
    let part = |z: &mut ExportZipBuilder| {
        z.list("purchase_groups", [group_json("ga", "a", 600), group_json("gb", "b", 2000), group_json(&disposed("s", 1), "a", 400)]);
        z.list("utxos", [coin_json(1, 600, "ga"), coin_json(2, 2000, "gb")]);
        z.list("spends", [sale_json("s", 1, "ga", "a", 1000, 400)]);
    };
    let r = try_after(nothing, part).await;
    assert!(r.contains(&"spends #1 changed_since_import".to_string()), "{r:?}");
}

/// New wallets and purchases come in whatever happened here; what changed there is only named.
#[tokio::test(flavor = "multi_thread")]
async fn import_newer_export_adds_plain_records() {
    let w = world();
    let mut z = base_export(&w);
    good(&w, &z).await;
    let ws = get(&w.ts, b(&w.owner), "home", "wallets").await["wallets"][0].clone();
    w.ts.patch(&url("home", "wallet", &id(&ws)), b(&w.owner), &json!({"name": "Mine now", "expected_version": 1})).await;
    z.list("wallets", [r#"{"id":"w","name":"Renamed there"}"#, r#"{"id":"w2","name":"New"}"#]);
    z.list("purchases", [buy_json("a", 1000, "ga"), buy_json("b", 2000, "gb"), buy_json("c", 3000, ""), buy_json("d", 7, "")]);
    let rep = good(&w, &z).await;
    assert_eq!((outcomes(&rep)["written"], rep["needs_look"]["changed_since_import"].clone()), (2, json!([{"entry": "wallets #1"}])));
    let names: Vec<String> = get(&w.ts, b(&w.owner), "home", "wallets").await["wallets"].as_array().unwrap().iter().map(|w| w["name"].as_str().unwrap().into()).collect();
    assert_eq!(names, ["Mine now", "New"], "[N9] an import overwrote something");
}

/// What stayed out of the first import comes in once a newer export completes it.
#[tokio::test(flavor = "multi_thread")]
async fn import_newer_export_brings_what_was_hidden() {
    let w = world();
    let mut z = base_export(&w);
    z.list("purchase_groups", [group_json("ga", "a", 1000)]);
    let rep = good(&w, &z).await;
    assert_eq!(rep["needs_look"]["not_shown"], json!([{"entry": "utxos #2", "reason": "unknown_group"}]));
    // Purchase b names a group that isn't there, so it counted as used up. Now it is in a coin.
    let z = base_export(&w);
    let rep = go(&w, &z).await;
    assert_eq!((rep["status"].clone(), why(&rep)), (json!("refused"), vec!["purchase_groups #2 purchase_over_assigned".to_string()]));
}

// ---- Undoing what the old app did ----

#[tokio::test(flavor = "multi_thread")]
async fn undo_an_imported_sale_and_transfer() {
    let w = world();
    let mut z = base_export(&w);
    later(&mut z);
    // And a sale of part of coin 5, still held.
    let mut more = z.clone();
    more.list("purchases", [buy_json("a", 1000, "ga"), buy_json("b", 2000, "group-op-t"), buy_json("c", 3000, "gc"), buy_json("e", 800, "ge")]);
    let groups = [z.entries("purchase_groups"), vec![group_json("ge", "e", 500), group_json(&disposed("s2", 5), "e", 300)]].concat();
    more.put("purchase_groups", Part::Whole, "live", Some(format!(r#"{{"v":2,"groups":[{}]}}"#, groups.join(","))), groups, 1_700_000_000);
    more.list("utxos", [z.entries("utxos"), vec![coin_json(5, 500, "ge")]].concat());
    more.list("spends", [z.entries("spends"), vec![sale_json("s2", 5, "ge", "e", 800, 300)]].concat());
    good(&w, &more).await;
    let coins = async || {
        let mut v: Vec<(u64, String, u64)> = get(&w.ts, b(&w.owner), "home", "utxos").await["utxos"].as_array().unwrap().iter()
            .map(|c| (c["amount_sats"].as_u64().unwrap(), c["basis_usd"].as_str().unwrap().into(), c["fees_sats"].as_u64().unwrap_or(0))).collect(); // An old move never said what the coin before it had paid.
        v.sort();
        v
    };
    let usd = |s: &str| s.to_string();
    assert_eq!(coins().await, [(500, usd("0.05"), 0), (1990, usd("0.20"), 10), (3000, usd("0.30"), 0)]);
    let spends = get(&w.ts, b(&w.owner), "home", "spends").await["spends"].as_array().unwrap().clone();
    for (sats, back) in [(300, 800), (1000, 1000)] {
        let s = spends.iter().find(|s| s["total_sats"] == sats).unwrap();
        let v = made(&w.ts, b(&w.owner), "home", &format!("spends/{}/undo", id(s)), json!({})).await;
        assert_eq!((v["utxos"][0]["amount_sats"].clone(), v["utxos"][0]["status"].clone(), v["utxos"][0]["lots"].as_array().unwrap().len()), (json!(back), json!("held"), 1), "[N4]");
        assert_eq!(problems(&w.ts), Vec::<String>::new(), "[N4]");
    }
    let t = id(&get(&w.ts, b(&w.owner), "home", "transfers").await["transfers"][0]);
    made(&w.ts, b(&w.owner), "home", &format!("transfers/{t}/undo"), json!({})).await;
    assert_eq!(coins().await, [(800, usd("0.08"), 0), (1000, usd("0.10"), 0), (2000, usd("0.20"), 0), (3000, usd("0.30"), 0)], "[N4]");
    assert_eq!(problems(&w.ts), Vec::<String>::new(), "[N4]");
    // Everything bought is in a coin again, and nothing is counted twice.
    let free: u64 = get(&w.ts, b(&w.owner), "home", "purchases").await["purchases"].as_array().unwrap().iter().map(|p| p["unassigned_sats"].as_u64().unwrap()).sum();
    assert_eq!(free, 0);
    // The same export still finds everything where it put it.
    let rows = dump(&w.ts, &[]);
    good(&w, &more).await;
    assert_eq!(dump(&w.ts, &[]), rows, "[N9]");
}

/// A sale that kept nothing of the coin before it can't be undone, and says so.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_sale_without_history_is_not_undone() {
    let w = world();
    let mut z = ExportZipBuilder::new(&w.owner.keys);
    odd(&mut z);
    good(&w, &z).await;
    let before = dump(&w.ts, &[]);
    for s in get(&w.ts, b(&w.owner), "home", "spends").await["spends"].as_array().unwrap() {
        let r = w.ts.post(&base("home", &format!("spends/{}/undo", id(s))), b(&w.owner), &json!({})).await;
        assert_eq!(r.code(), 409, "[N4]");
    }
    let t = id(&get(&w.ts, b(&w.owner), "home", "transfers").await["transfers"][0]);
    assert_eq!(w.ts.post(&base("home", &format!("transfers/{t}/undo")), b(&w.owner), &json!({})).await.code(), 409, "[N4]");
    assert_eq!(dump(&w.ts, &[]), before);
}

/// What is kept of an old entry to rebuild it isn't in any answer.
#[tokio::test(flavor = "multi_thread")]
async fn history_shows_no_leftovers() {
    let w = world();
    good(&w, &generated(&w.owner.keys, 33, &SMALL).0).await;
    for t in ["spend-inputs", "transfer-inputs", "transfer-outputs"] {
        let v = get(&w.ts, b(&w.owner), "home", t).await;
        let list = v[t.replace('-', "_")].as_array().unwrap();
        assert!(!list.is_empty() && !v.to_string().contains("\\\"utxo_id\\\""), "{t}");
        assert!(list.iter().all(|r| r["snapshot"]["was"].is_null() && r["snapshot"]["utxo"]["amount_sats"].is_u64()), "{t}: {}", list[0]);
    }
}
