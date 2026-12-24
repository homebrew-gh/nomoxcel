//! An export made by the relay app's own code and exporter, and what `reconcile-backup.ts`, which
//! worked out that app's figures by itself, said of it: the importer's report must say the same
//! (INVARIANTS N2, N7).

mod common;
use common::rebuild::entries;
use common::*;

/// The lines of one section of the script's report.
fn section<'a>(text: &'a str, title: &str) -> Vec<&'a str> {
    let mut lines = text.lines().skip_while(|l| !l.starts_with(&format!("== {title}")));
    assert!(lines.next().is_some(), "no section {title}");
    lines.take_while(|l| !l.starts_with("== ")).filter(|l| !l.trim().is_empty()).collect()
}
fn line<'a>(text: &'a str, title: &str, label: &str) -> &'a str {
    let l = section(text, title).into_iter().find(|l| l.trim().starts_with(label)).unwrap_or_else(|| panic!("no line {label}"));
    l.trim()[label.len()..].trim()
}
fn first(s: &str) -> String {
    s.split_whitespace().next().unwrap_or("").replace([',', '$'], "")
}

/// Every figure both reports have.
fn same_as_reconcile(rep: &Value, text: &str) {
    let mut n = 0;
    let mut same = |what: &str, ours: &Value, theirs: String| {
        let ours = ours.as_str().map(str::to_owned).unwrap_or_else(|| ours.to_string());
        assert_eq!(ours, theirs, "[N2] {what}: the importer and reconcile-backup.ts disagree");
        n += 1;
    };
    for (ty, label) in [("utxos", "UTXOs"), ("purchases", "Purchases"), ("purchase_groups", "Purchase groups"), ("wallets", "Wallets"), ("funds", "Funds"), ("spends", "Spends"), ("transfers", "Transfers"), ("savings_goals", "Savings goals")] {
        same(ty, &rep["types"][ty]["expected_in_app"], first(line(text, "2.", label)));
    }
    // The importer leaves a coin that was sold but never taken off the list out of its figures, and
    // names it; the script counts it (SCHEMA §8.7).
    let listed_twice = rep["needs_look"]["spent_but_still_listed"].as_array().is_some_and(|l| !l.is_empty());
    let t = &rep["totals"];
    for (k, title, label) in [
        ("/overall/total_sats", "3.", "Total holdings (spendable)"),
        ("/overall/held_sats", "3.", "Gross UTXO amount"),
        ("/overall/network_fee_sats", "3.", "Network fees"),
        ("/overall/invested_usd", "3.", "Invested (cost basis)"),
        ("/overall/basis_usd_per_btc", "3.", "Average cost per BTC"),
        ("/overall/purchase_count", "3.", "Purchase lots in holdings"),
        ("/purchases/bought_sats", "3.", "All purchases, total sats"),
        ("/sales/sold_sats", "5.", "Sats sold"),
        ("/sales/basis_usd", "5.", "Cost basis of sales"),
    ] {
        if listed_twice && k.starts_with("/overall") {
            continue;
        }
        same(k, &t.pointer(k).unwrap()["rows"], first(line(text, title, label)));
    }
    // By wallet and fund: the script sorts them and names what isn't there its own way.
    for (k, title) in [("by_wallet", "4a."), ("by_fund", "4b.")] {
        if listed_twice {
            break;
        }
        let mut ours: Vec<(String, String)> = t[k].as_array().unwrap().iter().filter(|f| f["utxo_count"]["rows"] != 0).map(|f| (f["total_sats"]["rows"].to_string(), f["utxo_count"]["rows"].to_string())).collect();
        let mut theirs: Vec<(String, String)> = section(text, title).iter().map(|l| {
            let (before, coins) = l.trim_end_matches(" UTXO(s)").rsplit_once(", ").unwrap();
            let sats = before.split(" sats (").next().unwrap().rsplit(' ').next().unwrap();
            (sats.replace(',', ""), coins.into())
        }).collect();
        ours.sort();
        theirs.sort();
        assert_eq!(ours, theirs, "[N2] {k}");
        n += ours.len();
    }
    assert!(n >= if listed_twice { 8 } else { 20 }, "[B19] only {n} figures compared");
}

/// Sign the owner up with the key an export was made with.
fn owns(w: &World, zip: &[u8]) {
    let key = nomoxcel::import::zip::read(zip).unwrap().pubkey;
    w.ts.sql(|c| c.execute("INSERT INTO user_nostr_keys (pubkey, user_id, label, added_utc) VALUES (?1, ?2, 'export', '2024-01-01T00:00:00Z') ON CONFLICT DO NOTHING", [&key, &w.owner.id]).unwrap());
}

async fn imported(w: &World, zip: &[u8]) -> Value {
    owns(w, zip);
    let r = import(&w.ts, &w.owner, zip, "").await;
    assert_eq!((r.code(), r.json["status"].clone()), (200, json!("ok")), "{} {}", r.json["needs_look"]["problems"], r.json["totals"]["differ"]);
    assert_eq!(problems(&w.ts), Vec::<String>::new());
    r.json
}

#[tokio::test(flavor = "multi_thread")]
async fn golden_export_imports() {
    let zip = include_bytes!("golden/export.zip");
    let w = world();
    let rep = imported(&w, zip).await;
    assert_eq!((rep["totals"]["status"].clone(), rep["export_complete"].clone()), (json!("agree"), json!(true)));
    for (k, v) in rep["needs_look"].as_object().unwrap() {
        assert_eq!(*v, if v.is_object() { json!({}) } else { json!([]) }, "{k}");
    }
    same_as_reconcile(&rep, include_str!("golden/reconcile.txt"));
    // [N8] Every entry of every list, back again.
    let kept = w.ts.sql(entries).len();
    let listed: u64 = rep["types"].as_object().unwrap().values().map(|t| t["in_export"].as_u64().unwrap()).sum();
    assert_eq!(kept as u64, listed, "[N8]");
    // Every sale and move the web app recorded can be undone, newest first.
    let mut undone = 0;
    loop {
        let before = undone;
        for t in ["transfers", "spends"] {
            for r in get(&w.ts, b(&w.owner), "home", t).await[t].as_array().unwrap() {
                let r = w.ts.post(&base("home", &format!("{t}/{}/undo", id(r))), b(&w.owner), &json!({})).await;
                assert!([200, 409].contains(&r.code()), "{}", text(&r));
                undone += (r.code() == 200) as usize;
                assert_eq!(problems(&w.ts), Vec::<String>::new(), "[N4]");
            }
        }
        if undone == before {
            break;
        }
    }
    let left = w.ts.count("SELECT count(*) FROM spends WHERE deleted_utc IS NULL") + w.ts.count("SELECT count(*) FROM transfers WHERE deleted_utc IS NULL");
    // One move stays: the web app frees a coin's earlier network fee when it moves, and here a later
    // coin was made of those very sats, so putting the old coin back would use them twice.
    assert_eq!((left, undone), (1, 15), "[N4]");
}
