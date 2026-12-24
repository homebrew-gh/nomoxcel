//! `nomoxcel check` passes on an empty database and on a large portfolio, catches what it is there
//! for, and `/portfolio` stays quick. Run as the real binary on the data folder.

mod common;
use common::*;

const BIN: &str = env!("CARGO_BIN_EXE_nomoxcel");

fn check(dir: &std::path::Path) -> (bool, String) {
    let out = std::process::Command::new(BIN).args(["check", "--data", dir.to_str().unwrap()]).env_remove("NOMOXCEL_DATA").output().unwrap();
    (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}

#[tokio::test]
async fn check_passes_on_an_empty_database() {
    let ts = TestServer::new(quiet());
    let (_, _, dir) = ts.stop();
    let (ok, out) = check(dir.path());
    assert!(ok && out.contains("database integrity: ok"), "{out}");
}

#[tokio::test(flavor = "multi_thread")]
async fn check_and_portfolio_on_a_large_portfolio() {
    let w = world();
    let ts = &w.ts;
    let key = ts.mint(&w.owner, "api", &["read", "draft", "write"], &["*"], &["private", "household"]).1;
    let me = Cred::Bearer(&key);
    let mut wallets = vec![];
    for n in 0..8 {
        wallets.push(wallet(ts, me, "home", "household", &format!("W{n}")).await);
    }
    let (mut purchases, mut coins) = (0, 0);
    for n in 0..5 {
        let rows: Vec<Value> = (0..500).map(|i| json!({"exchange": "E", "purchase_date": format!("20{}-0{}-1{}", 13 + (i + n) % 12, 1 + i % 9, i % 10), "amount_sats": 100_000 + i, "price_usd_per_btc": format!("{}.12345678901234567", 100 + i * 37), "visibility": "household"})).collect();
        let v = made(ts, me, "home", "purchases/batch", json!({"purchases": rows})).await;
        let ids: Vec<Value> = v["purchases"].as_array().unwrap().iter().map(|p| p["id"].clone()).collect();
        purchases += ids.len();
        for four in ids.chunks(4) {
            let take: Vec<Value> = four.iter().map(|i| json!({"purchase_id": i, "gross_sats": 90_000})).collect();
            let c = made(ts, me, "home", "utxos/assign", json!({"purchases": take, "fees_sats": 333, "wallet_id": wallets[coins % 8]})).await;
            coins += 1;
            match coins % 10 {
                3 => _ = made(ts, me, "home", "spends", sale(&c, 1000)).await,
                7 => _ = made(ts, me, "home", "transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": wallets[0], "amount_sats": 5000}, "network_fees_sats": 99, "transfer_date": "2024-01-01"})).await,
                _ => {}
            }
        }
    }
    assert!(purchases >= 2000 && coins >= 500, "[B19] {purchases} purchases, {coins} coins");
    let mut times = vec![];
    for _ in 0..5 {
        let t = std::time::Instant::now();
        let p = get(ts, me, "home", "portfolio").await;
        times.push(t.elapsed().as_millis());
        assert!(p["utxo_count"].as_u64().unwrap() >= 500);
    }
    times.sort();
    println!("{purchases} purchases, {coins} coins: /portfolio in {times:?} ms (debug build: {})", cfg!(debug_assertions));
    // The bar is for the program people run. Unoptimized, the exact sums take about ten times as long.
    let most = if cfg!(debug_assertions) { 2000 } else { 200 };
    assert!(times[2] < most, "/portfolio took {times:?} ms");
    let (_, _, dir) = w.ts.stop();
    let (ok, out) = check(dir.path());
    assert!(ok, "{out}");
}

/// Each rule notices the damage it is there for.
#[tokio::test]
async fn check_catches_damage() {
    let mut n = 0;
    for (rule, sql) in [
        ("[N3] a held coin and its lots", "UPDATE utxos SET amount_sats = amount_sats + 1 WHERE label = 'Held 1'"),
        ("[N3] more is taken from a purchase", "UPDATE purchases SET amount_sats = amount_sats - 1"),
        ("[N3] a transfer's sides", "UPDATE transfers SET network_fees_sats = network_fees_sats + 1"),
        ("[N3] a sale and its coins", "UPDATE spends SET total_sats = total_sats + 1"),
        ("[N3] a sold coin and its lots", "UPDATE spend_lots SET sats = sats + 1"),
        ("[N3] lots of a coin that no held coin", "UPDATE utxos SET purchase_group_id = NULL WHERE label = 'Held 1'"),
        ("[N3] a held coin's lots are deleted", "UPDATE purchase_groups SET deleted_utc = 'x' WHERE role = 'coin'"),
        ("[N3] sold lots that no sale", "UPDATE spend_inputs SET disposed_group_id = NULL"),
        ("[N3] a lot of a deleted purchase", "UPDATE purchases SET deleted_utc = 'x'"),
        ("[B2] a lot and its purchase", "UPDATE purchases SET visibility = 'private'"),
        ("[B2] a coin and its lots", "UPDATE utxos SET visibility = 'private'"),
        ("[N12]", "UPDATE tax_profiles SET visibility = 'household'"),
        ("[N3] two held coins", "DROP INDEX idx_utxos_group; UPDATE utxos SET purchase_group_id = (SELECT min(purchase_group_id) FROM utxos WHERE status = 'held') WHERE status = 'held'"),
    ] {
        let w = world();
        make_all(&w.ts, b(&w.owner), "home", "household", 1).await;
        assert_eq!(problems(&w.ts), Vec::<String>::new());
        w.ts.sql(|c| c.execute_batch(sql).unwrap());
        let found = problems(&w.ts);
        assert!(found.iter().any(|p| p.starts_with(rule)), "{sql} wasn't noticed as {rule}: {found:?}");
        let (_, _, dir) = w.ts.stop();
        assert!(!check(dir.path()).0, "`nomoxcel check` passed after {sql}");
        n += 1;
    }
    assert_eq!(n, 13);
}
