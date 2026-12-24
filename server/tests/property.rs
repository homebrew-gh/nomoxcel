//! [N3] [N4] Sats are never made or lost, and undo is exact, over random operations: assigning,
//! selling, moving, undoing, deleting, restoring and editing, by two people, some of it private.
//!
//! `NOMOXCEL_SEED=<n>` repeats one run.

mod common;
use common::*;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    fn one_in(&mut self, n: u64) -> bool {
        self.below(n) == 0
    }
}

/// Live rows without what every write changes: what the app shows.
fn live(ts: &TestServer) -> std::collections::BTreeMap<String, String> {
    dump(ts, &["version", "change_seq", "updated_utc", "updated_by"]).into_iter().filter(|(_, row)| row.contains("deleted_utc=Null")).collect()
}

/// What each owner bought equals what they hold, sold, paid in fees and have left. Unlike the server's
/// own check this counts from the other end, so it can't share a mistake with it.
fn conserved(ts: &TestServer) -> i64 {
    ts.sql(|c| {
        let n = |q: &str| c.query_row(q, [], |r| r.get::<_, i64>(0)).unwrap();
        let bought = n("SELECT coalesce(sum(amount_sats), 0) FROM purchases WHERE deleted_utc IS NULL");
        let left = n("SELECT coalesce(sum(p.amount_sats - p.used_elsewhere_sats - (SELECT coalesce(sum(a.sats + a.fees_sats), 0) FROM allocations a WHERE a.purchase_id = p.id AND a.deleted_utc IS NULL)), 0) FROM purchases p WHERE p.deleted_utc IS NULL");
        let held = n("SELECT coalesce(sum(amount_sats), 0) FROM utxos WHERE status = 'held' AND deleted_utc IS NULL");
        let sold = n("SELECT coalesce(sum(total_sats), 0) FROM spends WHERE deleted_utc IS NULL");
        let moving = n("SELECT coalesce(sum(network_fees_sats), 0) FROM transfers WHERE deleted_utc IS NULL");
        // The fee of each coin still there or used up, made by assigning (one a transfer made has its
        // fee in the transfer).
        let assigning = n("SELECT coalesce(sum(fees_sats), 0) FROM utxos u WHERE deleted_utc IS NULL AND NOT EXISTS (SELECT 1 FROM transfer_outputs o WHERE o.utxo_id = u.id AND o.deleted_utc IS NULL)");
        assert_eq!(bought, left + held + sold + moving + assigning, "[N3] bought = left + held + sold + fees: {left} {held} {sold} {moving} {assigning}");
        bought
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn prop_sats_conserved() {
    let seed: u64 = std::env::var("NOMOXCEL_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(20_261_222);
    println!("seed {seed}");
    let total: usize = std::env::var("NOMOXCEL_OPS").ok().and_then(|s| s.parse().ok()).unwrap_or(10_000);
    let mut r = Rng(seed | 1);
    let (mut done, mut refused, mut undone) = (std::collections::BTreeMap::<&str, usize>::new(), 0, 0);
    // Several small worlds rather than one large one: each check reads everything.
    let mut count = 0;
    while count < total {
        let w = world();
        let ts = &w.ts;
        let people = [b(&w.owner), b(&w.member)];
        let mut wallets = vec![];
        for (who, vis) in [(0, "household"), (0, "household"), (0, "private")] {
            wallets.push((vis, wallet(ts, people[who], "home", vis, "W").await));
        }
        for _ in 0..500 {
            count += 1;
            let who = people[r.below(2) as usize];
            let vis = if r.one_in(3) { "private" } else { "household" };
            let to = if r.one_in(2) { &wallets[0].1 } else { &wallets[1].1 }.clone();
            let coins: Vec<Value> = get(ts, who, "home", "utxos?limit=200").await["utxos"].as_array().unwrap().iter().filter(|c| c["visibility"] == json!(vis)).cloned().collect();
            let kind = ["buy", "assign", "assign", "spend", "spend", "transfer", "transfer", "undo_spend", "undo_transfer", "round_trip", "delete", "restore", "price"][r.below(13) as usize];
            let kind = if count % 500 < 12 { ["buy", "assign"][count % 2] } else { kind };
            let pick = |r: &mut Rng, n: usize| -> Vec<Value> {
                let mut left = coins.clone();
                let owner = left.get(r.below(left.len() as u64) as usize).map(|c| c["owner_user_id"].clone());
                left.retain(|c| Some(&c["owner_user_id"]) == owner.as_ref());
                (0..n.min(left.len())).map(|_| left.remove(r.below(left.len() as u64) as usize)).collect()
            };
            let act: Option<(String, Value)> = match kind {
                "buy" => {
                    let small = r.one_in(4);
                    let sats = 1 + r.below(if small { 20 } else { 2_000_000 });
                    let price = format!("{}.{:017}", r.below(100_000), r.next() % 100_000_000_000_000_000);
                    Some(("purchases".into(), json!({"exchange": "E", "purchase_date": format!("20{}-0{}-11", 12 + r.below(12), 1 + r.below(9)), "amount_sats": sats, "price_usd_per_btc": price, "visibility": vis})))
                }
                "assign" => {
                    let list = get(ts, who, "home", "purchases?unassigned=true&limit=200").await;
                    let mut free: Vec<&Value> = list["purchases"].as_array().unwrap().iter().filter(|p| p["visibility"] == json!(vis)).collect();
                    let owner = free.first().map(|p| p["owner_user_id"].clone());
                    free.retain(|p| Some(&p["owner_user_id"]) == owner.as_ref());
                    let n = 1 + r.below(4) as usize;
                    let take: Vec<Value> = (0..n.min(free.len()))
                        .map(|_| {
                            let p = free.remove(r.below(free.len() as u64) as usize);
                            let left = p["unassigned_sats"].as_u64().unwrap();
                            let part = if r.one_in(2) { left } else { 1 + r.below(left) };
                            json!({"purchase_id": p["id"], "gross_sats": part + u64::from(r.one_in(30))})
                        })
                        .collect();
                    let fees = if r.one_in(3) { 0 } else { r.below(500) };
                    (!take.is_empty()).then(|| ("utxos/assign".into(), json!({"purchases": take, "fees_sats": fees, "wallet_id": to, "received_date": "2024-01-01"})))
                }
                "spend" | "transfer" | "round_trip" => {
                    let n = 1 + r.below(3) as usize;
                    let some = pick(&mut r, n);
                    let sats: u64 = some.iter().map(|c| c["amount_sats"].as_u64().unwrap()).sum();
                    if some.is_empty() {
                        None
                    } else if kind == "spend" || (kind == "round_trip" && r.one_in(2)) {
                        let inputs: Vec<Value> = some.iter().map(|c| {
                            let has = c["amount_sats"].as_u64().unwrap();
                            let part = if r.one_in(2) { has } else { 1 + r.below(has) };
                            json!({"utxo_id": c["id"], "expected_version": c["version"], "sats": part})
                        }).collect();
                        Some(("spends".into(), json!({"inputs": inputs, "sell_price_usd_per_btc": "50000", "exchange_vendor": "E", "spend_date": "2025-01-01"})))
                    } else {
                        let fee = if r.one_in(6) { r.below(sats) } else { r.below(400) };
                        let mut dest = json!({"wallet_id": to});
                        if !r.one_in(3) {
                            dest["amount_sats"] = json!(1 + r.below(sats.saturating_sub(fee)));
                        }
                        Some(("transfers".into(), json!({"inputs": some.iter().map(input).collect::<Vec<_>>(), "destination": dest, "network_fees_sats": fee, "transfer_date": "2025-01-01"})))
                    }
                }
                "undo_spend" | "undo_transfer" => {
                    let pl = if kind == "undo_spend" { "spends" } else { "transfers" };
                    let list = get(ts, who, "home", &format!("{pl}?limit=200")).await;
                    let list = list[pl].as_array().unwrap();
                    list.get(r.below(list.len() as u64) as usize).map(|v| (format!("{pl}/{}/undo", id(v)), json!({})))
                }
                "price" => {
                    let list = get(ts, who, "home", "purchases?limit=200").await;
                    let list = list["purchases"].as_array().unwrap();
                    if let Some(p) = list.get(r.below(list.len() as u64) as usize) {
                        let less = p["amount_sats"].as_u64().unwrap() - r.below(3).min(p["amount_sats"].as_u64().unwrap());
                        let x = ts.patch(&url("home", "purchase", &id(p)), who, &json!({"price_usd_per_btc": "123.45", "amount_sats": less, "expected_version": p["version"]})).await;
                        assert!([200, 400].contains(&x.code()), "{}", text(&x));
                    }
                    None
                }
                "delete" => {
                    if let Some(c) = pick(&mut r, 1).first() {
                        let before = live(ts);
                        let x = ts.delete(&url("home", "utxo", &id(c)), who).await;
                        assert!([204, 403, 409].contains(&x.code()), "{}", text(&x));
                        *done.entry("delete").or_default() += usize::from(x.code() == 204);
                        if x.code() == 204 && r.one_in(2) {
                            let x = ts.post(&format!("{}/restore", url("home", "utxo", &id(c))), who, &json!({})).await;
                            assert_eq!(x.code(), 200, "[N4] seed {seed}, step {count}: {}", text(&x));
                            assert!(live(ts) == before, "[N4] seed {seed}, step {count}: deleting and restoring a coin left a difference");
                            *done.entry("restore").or_default() += 1;
                        }
                    }
                    None
                }
                _ => {
                    let gone: Vec<String> = ts.sql(|c| c.prepare("SELECT id FROM utxos WHERE deleted_utc IS NOT NULL ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap());
                    if let Some(c) = gone.get(r.below(gone.len() as u64) as usize) {
                        let x = ts.post(&format!("{}/restore", url("home", "utxo", c)), who, &json!({})).await;
                        assert!([200, 403, 404, 409].contains(&x.code()), "{}", text(&x));
                        *done.entry("restore").or_default() += usize::from(x.code() == 200);
                    }
                    None
                }
            };
            if let Some((tail, body)) = act {
                let before = (kind == "round_trip").then(|| live(ts));
                let x = ts.post(&base("home", &tail), who, &body).await;
                assert!([200, 201, 400, 403, 409].contains(&x.code()), "seed {seed}, step {count}: {tail} {body}: {} {}", x.code(), text(&x));
                if x.code() >= 400 {
                    refused += 1;
                } else {
                    *done.entry(kind).or_default() += 1;
                    if let Some(before) = before {
                        // By a household owner or the record's own, so it may.
                        let undo = base("home", &format!("{tail}/{}/undo", id(&x.json)));
                        let mut u = ts.post(&undo, who, &json!({})).await;
                        if u.code() == 403 {
                            u = ts.post(&undo, people[0], &json!({})).await;
                        }
                        assert_eq!(u.code(), 200, "[N4] seed {seed}, step {count}: undo {tail} {body}: {}", text(&u));
                        assert!(live(ts) == before, "[N4] seed {seed}, step {count}: undoing {tail} {body} left a difference");
                        undone += 1;
                    }
                }
            }
            assert_eq!(problems(ts), Vec::<String>::new(), "[N3] seed {seed}, step {count}: after {kind}");
            conserved(ts);
        }
    }
    println!("{count} steps: {done:?}, {refused} refused, {undone} undone exactly");
    assert!(count >= total.min(10_000), "[B19]");
    for (kind, least) in [("assign", 5), ("spend", 5), ("transfer", 5), ("undo_spend", 1), ("undo_transfer", 1), ("delete", 1), ("restore", 0), ("round_trip", 5)] {
        let n = done.get(kind).copied().unwrap_or(0);
        assert!(n >= 3 && n * 100 >= count.min(10_000) * least / 2, "[B19] only {n} {kind} went through");
    }
}
