//! The operations: exact numbers on small examples, undo, retries and refusals (INVARIANTS N3 to N6,
//! N10, N13).

mod common;
use common::*;

const V: &[&str] = &["version", "change_seq", "updated_utc", "updated_by"];

#[tokio::test]
async fn assigning_makes_a_coin() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let p = buy(ts, me, "home", "household", 100_000, json!({})).await;
    let q = buy(ts, me, "home", "household", 300_000, json!({"price_usd_per_btc": "50000", "purchase_date": "2021-03-04"})).await;
    let c = made(
        ts,
        me,
        "home",
        "utxos/assign",
        json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 100_000}, {"purchase_id": q["id"], "gross_sats": 100_000}], "fees_sats": 1001, "wallet_id": cold, "received_date": "2021-04-05", "label": "First"}),
    )
    .await;
    assert_eq!((&c["amount_sats"], &c["fees_sats"], &c["status"]), (&json!(198_999), &json!(1001), &json!("held")));
    assert_eq!(c["txid"], Value::Null, "[N13] a made-up txid");
    // The odd sat of the fee goes to the purchase whose id comes first.
    let mut lots: Vec<(String, u64)> = c["lots"].as_array().unwrap().iter().map(|l| (l["purchase_id"].as_str().unwrap().into(), l["sats"].as_u64().unwrap())).collect();
    lots.sort();
    let mut want = [id(&p), id(&q)];
    want.sort();
    assert_eq!(lots, vec![(want[0].clone(), 99_499), (want[1].clone(), 99_500)], "[N6]");
    let p2 = get(ts, me, "home", &format!("purchases/{}", id(&p))).await;
    assert_eq!((&p2["assigned_sats"], &p2["unassigned_sats"]), (&json!(100_000), &json!(0)));
    let q2 = get(ts, me, "home", &format!("purchases/{}", id(&q))).await;
    assert_eq!((&q2["assigned_sats"], &q2["unassigned_sats"]), (&json!(100_000), &json!(200_000)));
    let left = get(ts, me, "home", "purchases?unassigned=true").await;
    assert_eq!(left["purchases"].as_array().unwrap().len(), 1);
    assert_eq!(left["purchases"][0]["id"], q["id"]);

    // Refusals, each leaving everything as it was.
    let before = dump(ts, &[]);
    let one = |sats: u64, fees: u64| json!({"purchases": [{"purchase_id": q["id"], "gross_sats": sats}], "fees_sats": fees, "wallet_id": cold});
    for (body, code, why) in [
        (one(200_001, 0), 400, "purchases"),
        (one(10, 10), 400, "fees_sats"),
        (one(0, 0), 400, "gross_sats"),
        (json!({"purchases": [], "wallet_id": cold}), 400, "purchases"),
        (json!({"purchases": [{"purchase_id": cold, "gross_sats": 5}], "wallet_id": cold}), 400, "unknown record reference"),
        (json!({"purchases": [{"purchase_id": q["id"], "gross_sats": 5}, {"purchase_id": q["id"], "gross_sats": 5}], "wallet_id": cold}), 400, "purchases"),
        (json!({"purchases": [{"purchase_id": q["id"], "gross_sats": 5}]}), 400, "wallet_id"),
        (json!({"purchases": [{"purchase_id": q["id"], "gross_sats": 5}], "wallet_id": cold, "txid": "abc", "vout": 0}), 400, "txid"),
        (json!({"purchases": [{"purchase_id": q["id"], "gross_sats": 5}], "wallet_id": cold, "vout": 0}), 400, "txid"),
        (json!({"purchases": [{"purchase_id": q["id"], "gross_sats": 5}], "wallet_id": cold, "feessats": 3}), 400, "invalid request body"),
    ] {
        let r = ts.post(&base("home", "utxos/assign"), me, &body).await;
        assert_eq!(r.code(), code, "{body}: {}", text(&r));
        assert!(text(&r).contains(why), "{body}: {}", text(&r));
    }
    assert_eq!(dump(ts, &[]), before, "[B5] a refused assignment changed something");
    assert_eq!(problems(ts), Vec::<String>::new());

    // Deleting it frees the sats; bringing it back takes them again, unless they are used by then.
    let one_url = url("home", "utxo", &id(&c));
    assert_eq!(ts.delete(&one_url, me).await.code(), 204);
    assert_eq!(get(ts, me, "home", &format!("purchases/{}", id(&p))).await["unassigned_sats"], json!(100_000));
    let r = ts.post(&format!("{one_url}/restore"), me, &json!({})).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    assert_eq!(dump(ts, V), dump_of(&before), "[N4] deleting and restoring a coin changed something");
    assert_eq!(ts.delete(&one_url, me).await.code(), 204);
    made(ts, me, "home", "utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 1}], "wallet_id": cold})).await;
    assert_eq!(ts.post(&format!("{one_url}/restore"), me, &json!({})).await.code(), 409, "[N3] sats assigned twice");
    assert_eq!(problems(ts), Vec::<String>::new());
}

/// The same dump without the columns every write changes.
fn dump_of(full: &std::collections::BTreeMap<String, String>) -> std::collections::BTreeMap<String, String> {
    let keep = |row: &String| row.split('|').filter(|c| !V.iter().any(|v| c.starts_with(&format!("{v}=")))).collect::<Vec<_>>().join("|");
    full.iter().map(|(k, v)| (k.clone(), keep(v))).collect()
}

/// Rows that are live, by id: what the app shows.
fn live(ts: &TestServer) -> std::collections::BTreeMap<String, String> {
    dump(ts, V).into_iter().filter(|(_, row)| row.contains("deleted_utc=Null")).collect()
}

#[tokio::test]
async fn undo_restores_every_field() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let vault = wallet(ts, me, "home", "household", "Vault").await;
    let a = coin(ts, me, "home", "household", &cold, &[400_000, 70_001, 3], 1000).await;
    let c = coin(ts, me, "home", "household", &cold, &[90_000], 17).await;
    // Every field a coin has, the three today's undo forgets included, and one the server doesn't know.
    let r = ts
        .patch(&url("home", "utxo", &id(&a)), me, &json!({"label": "Old", "block_height": 700_000, "derivation_hint": "m/84'/0'/0'/0/7", "from_old_app": {"x": [1, 2]}, "expected_version": a["version"]}))
        .await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    let a = r.json;
    let a = made(ts, me, "home", &format!("utxos/{}/link", id(&a)), json!({"txid": txid(), "vout": 1, "expected_version": a["version"]})).await;
    let before = live(ts);

    let dest = json!({"wallet_id": vault, "amount_sats": 200_000, "address": "made-up-address-1"});
    let two = json!([input(&a), input(&c)]);
    let sell_all = |c: &Value| sale(c, c["amount_sats"].as_u64().unwrap());
    let mut both = sale(&a, 123_456);
    both["inputs"].as_array_mut().unwrap().push(sell_all(&c)["inputs"][0].clone());
    for (tail, body) in [
        ("spends", sale(&a, 1)),
        ("spends", sell_all(&a)),
        ("spends", both),
        ("transfers", json!({"inputs": [input(&a)], "destination": {"wallet_id": vault}, "network_fees_sats": 0, "transfer_date": "2024-01-01"})),
        ("transfers", json!({"inputs": two, "destination": dest, "change": {"address": "made-up-address-2"}, "network_fees_sats": 5000, "transfer_date": "2024-01-01"})),
        // A fee so large that the smallest lot goes with it.
        ("transfers", json!({"inputs": [input(&a)], "destination": {"wallet_id": vault}, "network_fees_sats": 460_000, "transfer_date": "2024-01-01"})),
    ] {
        // Undoing gives the coins new versions, so read them first.
        let mut body = body;
        for i in body["inputs"].as_array_mut().unwrap() {
            i["expected_version"] = get(ts, me, "home", &format!("utxos/{}", i["utxo_id"].as_str().unwrap())).await["version"].clone();
        }
        let done = made(ts, me, "home", tail, body.clone()).await;
        assert_ne!(live(ts), before);
        assert_eq!(problems(ts), Vec::<String>::new(), "{tail} {body}");
        let r = ts.post(&base("home", &format!("{tail}/{}/undo", id(&done))), me, &json!({})).await;
        assert_eq!(r.code(), 200, "undo {tail} {body}: {}", text(&r));
        assert_eq!(live(ts), before, "[N4] undoing {tail} {body}");
        assert_eq!(problems(ts), Vec::<String>::new());
        assert_eq!(ts.post(&base("home", &format!("{tail}/{}/undo", id(&done))), me, &json!({})).await.code(), 404, "[N10] undone twice");
    }
    let now = get(ts, me, "home", &format!("utxos/{}", id(&a))).await;
    assert_eq!((&now["block_height"], &now["derivation_hint"], &now["fees_sats"], &now["from_old_app"]), (&json!(700_000), &json!("m/84'/0'/0'/0/7"), &json!(1000), &json!({"x": [1, 2]})), "[N4] [B4]");
}

#[tokio::test]
async fn undo_refused_after_later_use() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let c = coin(ts, me, "home", "household", &cold, &[400_000], 0).await;
    let undo = |tail: &str, v: &Value| base("home", &format!("{tail}/{}/undo", id(v)));
    let fresh = |v: &Value| format!("utxos/{}", id(v));

    let first = made(ts, me, "home", "spends", sale(&c, 100_000)).await;
    let c = get(ts, me, "home", &fresh(&c)).await;
    let second = made(ts, me, "home", "spends", sale(&c, 50_000)).await;
    let before = dump(ts, &[]);
    assert_eq!(ts.post(&undo("spends", &first), me, &json!({})).await.code(), 409, "[N4] a sale undone under a later one");
    assert_eq!(dump(ts, &[]), before, "[N4] a refused undo wrote something");
    // The later one first, then it can.
    assert_eq!(ts.post(&undo("spends", &second), me, &json!({})).await.code(), 200);
    assert_eq!(ts.post(&undo("spends", &first), me, &json!({})).await.code(), 200);

    let c = get(ts, me, "home", &fresh(&c)).await;
    assert_eq!(c["amount_sats"], json!(400_000));
    let move_it = |c: &Value| json!({"inputs": [input(c)], "destination": {"wallet_id": cold}, "network_fees_sats": 10, "transfer_date": "2024-01-01"});
    let t1 = made(ts, me, "home", "transfers", move_it(&c)).await;
    let t2 = made(ts, me, "home", "transfers", move_it(&t1["destination"])).await;
    let s = made(ts, me, "home", "spends", sale(&t2["destination"], 5)).await;
    let before = dump(ts, &[]);
    for t in [&t1, &t2] {
        assert_eq!(ts.post(&undo("transfers", t), me, &json!({})).await.code(), 409, "[N4]");
    }
    // Nor can a coin with a history be deleted, or one a transfer made come back by itself.
    for v in [&c, &t1["destination"], &t2["destination"]] {
        assert_eq!(ts.delete(&base("home", &fresh(v)), me).await.code(), 409, "[N5]");
        assert_eq!(ts.delete(&format!("{}?hard=true", base("home", &fresh(v))), me).await.code(), 409, "[N5]");
    }
    assert_eq!(dump(ts, &[]), before);
    for (tail, v) in [("spends", &s), ("transfers", &t2), ("transfers", &t1)] {
        assert_eq!(ts.post(&undo(tail, v), me, &json!({})).await.code(), 200);
    }
    assert_eq!(ts.post(&format!("{}/restore", base("home", &fresh(&t1["destination"]))), me, &json!({})).await.code(), 409, "[N3] sats in two places");
    assert_eq!(problems(ts), Vec::<String>::new());
}

#[tokio::test]
async fn history_unchanged_by_later_edits() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let a = coin(ts, me, "home", "household", &cold, &[400_000, 200_000], 100).await;
    let purchase = a["lots"][0]["purchase_id"].as_str().unwrap().to_string();
    let spend = made(ts, me, "home", "spends", sale(&a, 100_000)).await;
    let a = get(ts, me, "home", &format!("utxos/{}", id(&a))).await;
    let t = made(ts, me, "home", "transfers", json!({"inputs": [input(&a)], "destination": {"wallet_id": cold, "amount_sats": 9}, "network_fees_sats": 10, "transfer_date": "2024-01-01"})).await;
    let history = || {
        ts.sql(|c| {
            ["SELECT id || position || sats || basis_usd || acquired_date || purchase_id FROM spend_lots", "SELECT id || sats_disposed || basis_usd || snapshot_json FROM spend_inputs", "SELECT id || amount_sats || wallet_name || snapshot_json FROM transfer_inputs", "SELECT id || role || amount_sats || wallet_name || snapshot_json FROM transfer_outputs"]
                .iter()
                .flat_map(|q| c.prepare(&format!("{q} ORDER BY id")).unwrap().query_map([], |r| r.get::<_, String>(0)).unwrap().collect::<Result<Vec<_>, _>>().unwrap())
                .collect::<Vec<_>>()
        })
    };
    let before = history();
    assert!(before.len() >= 6, "[B19] {}", before.len());
    let r = ts.patch(&url("home", "purchase", &purchase), me, &json!({"price_usd_per_btc": "99999.123456789", "purchase_date": "2011-01-01", "expected_version": 1})).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    assert_eq!(ts.patch(&url("home", "wallet", &cold), me, &json!({"name": "Renamed", "expected_version": 1})).await.code(), 200);
    let d = &t["destination"];
    let r = ts.patch(&url("home", "utxo", &id(d)), me, &json!({"label": "x", "received_date": "2023-01-01", "expected_version": d["version"]})).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    // The coin follows the correction; the sale and the move don't.
    let now = get(ts, me, "home", &format!("utxos/{}", id(d))).await;
    assert_ne!(now["basis_usd_per_btc"], d["basis_usd_per_btc"]);
    made(ts, me, "home", "spends", sale(&now, 4)).await;
    assert_eq!(&history()[..2], &before[..2], "[N5]");
    let kept: Vec<String> = history().into_iter().filter(|h| before.contains(h)).collect();
    assert_eq!(kept.len(), before.len(), "[N5] history changed");
    // The facts of a sale or a move can't be edited, whoever asks.
    for (t, v, body) in [
        ("spend", id(&spend), json!({"total_sats": 5})),
        ("transfer", id(&t), json!({"network_fees_sats": 5})),
        ("utxo", id(d), json!({"amount_sats": 6})),
        ("utxo", id(d), json!({"status": "spent"})),
        ("utxo", id(d), json!({"txid": txid(), "vout": 1})),
        ("utxo", id(d), json!({"fees_sats": 77})),
        ("utxo", id(d), json!({"purchase_group_id": null})),
    ] {
        let u = url("home", t, &v);
        let mut body = body;
        body["expected_version"] = ts.get(&u, me).await.json["version"].clone();
        let r = ts.patch(&u, me, &body).await;
        assert_eq!(r.code(), 400, "[N5] {t} {body}: {}", text(&r));
        assert!(text(&r).contains("can't be changed"), "{}", text(&r));
    }
    // What describes them can, and a whole record can be sent back as it was read.
    let u = url("home", "spend", &id(&spend));
    let mut whole = ts.get(&u, me).await.json;
    whole["memo"] = json!("sold for the roof");
    whole["expected_version"] = whole["version"].clone();
    // The crate never takes an external_id on an edit, not even the same one.
    whole.as_object_mut().unwrap().remove("external_id");
    let r = ts.patch(&u, me, &whole).await;
    assert_eq!((r.code(), &r.json["memo"], &r.json["extensions"]), (200, &json!("sold for the roof"), &json!({})), "{}", text(&r));
    let u = url("home", "utxo", &id(d));
    let mut whole = ts.get(&u, me).await.json;
    whole["expected_version"] = whole["version"].clone();
    // The crate never takes an external_id on an edit, not even the same one.
    whole.as_object_mut().unwrap().remove("external_id");
    let r = ts.patch(&u, me, &whole).await;
    assert_eq!((r.code(), &r.json["extensions"]), (200, &json!({})), "{}", text(&r));
}

#[tokio::test]
async fn operation_retry_applies_once() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let p = buy(ts, me, "home", "household", 100_000, json!({})).await;
    let twice = |tail: &'static str, body: Value| async move {
        let first = ts.post(&base("home", tail), me, &body).await;
        assert_eq!(first.code(), 201, "{tail}: {}", text(&first));
        let before = dump(ts, &[]);
        let second = ts.post(&base("home", tail), me, &body).await;
        assert_eq!(second.code(), 200, "[N10] {tail}: {}", text(&second));
        // A batch also says how many it made this time; the records are the same.
        let same = |v: &Value| v.get("purchases").cloned().unwrap_or_else(|| v.clone());
        assert_eq!(same(&first.json), same(&second.json), "[N10] {tail} answered differently");
        assert_eq!(dump(ts, &[]), before, "[N10] {tail} was applied twice");
        first.json
    };
    let c = twice("utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 100_000}], "wallet_id": cold, "external_id": "client:1"})).await;
    let mut s = sale(&c, 1000);
    s["external_id"] = json!("client:1");
    let sold = twice("spends", s.clone()).await;
    assert_eq!(sold["without_txid"], json!([c["id"]]), "[N13]");
    let c = get(ts, me, "home", &format!("utxos/{}", id(&c))).await;
    twice("transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": cold, "amount_sats": 500}, "network_fees_sats": 10, "transfer_date": "2024-01-01", "external_id": "client:1"})).await;
    twice("purchases/batch", json!({"purchases": [{"exchange": "E", "purchase_date": "2020-01-01", "amount_sats": 5, "price_usd_per_btc": "1", "external_id": "client:9"}]})).await.as_object().unwrap();
}

#[tokio::test]
async fn concurrent_spends_one_wins() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let mut races = 0;
    for _ in 0..10 {
        let c = coin(ts, me, "home", "household", &cold, &[100_000], 0).await;
        let path = base("home", "spends");
        let (x, y) = (sale(&c, 60_000), sale(&c, 60_000));
        let (one, two) = tokio::join!(ts.post(&path, me, &x), ts.post(&path, b(&w.member), &y));
        let mut codes = [one.code(), two.code()];
        codes.sort();
        assert_eq!(codes, [201, 409], "[N10]");
        assert_eq!(get(ts, me, "home", &format!("utxos/{}", id(&c))).await["amount_sats"], json!(40_000), "[N10]");
        races += 1;
    }
    assert_eq!(races, 10, "[B19]");
    assert_eq!(problems(ts), Vec::<String>::new());
}

#[tokio::test]
async fn link_changes_only_the_outpoint() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let held = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    let sold = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    made(ts, me, "home", "spends", sale(&sold, 5000)).await;
    let moved = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    made(ts, me, "home", "transfers", json!({"inputs": [input(&moved)], "destination": {"wallet_id": cold}, "network_fees_sats": 1, "transfer_date": "2024-01-01"})).await;
    let link = |c: &Value| base("home", &format!("utxos/{}/link", id(c)));
    for c in [&held, &sold, &moved] {
        let now = get(ts, me, "home", &format!("utxos/{}", id(c))).await;
        let before = dump(ts, &[V, &["txid", "vout"]].concat());
        let t = txid();
        let r = ts.post(&link(c), me, &json!({"txid": t.to_uppercase(), "vout": 3, "expected_version": now["version"]})).await;
        assert_eq!((r.code(), &r.json["txid"], &r.json["vout"]), (200, &json!(t), &json!(3)), "{}", text(&r));
        assert_eq!(dump(ts, &[V, &["txid", "vout"]].concat()), before, "[N13] linking changed something else");
        assert_eq!(ts.post(&link(c), me, &json!({"txid": null, "expected_version": now["version"]})).await.code(), 409);
        for bad in [json!({"txid": "zz", "vout": 1}), json!({"txid": t}), json!({"vout": 1}), json!({"txid": t, "vout": -1}), json!({"txid": t, "vout": 4294967296u64})] {
            let mut bad = bad;
            bad["expected_version"] = r.json["version"].clone();
            assert_eq!(ts.post(&link(c), me, &bad).await.code(), 400, "{bad}");
        }
    }
    // One outpoint, one held coin.
    let taken = get(ts, me, "home", &format!("utxos/{}", id(&held))).await;
    let other = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    let r = ts.post(&link(&other), me, &json!({"txid": taken["txid"], "vout": 3, "expected_version": other["version"]})).await;
    assert_eq!(r.code(), 409);
    let r = ts.post(&link(&held), me, &json!({"txid": null, "vout": null, "expected_version": taken["version"]})).await;
    assert_eq!((r.code(), &r.json["txid"], &r.json["vout"]), (200, &Value::Null, &Value::Null));
}

#[tokio::test]
async fn missing_txids_are_counted() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let held = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    let sold = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    made(ts, me, "home", "spends", sale(&sold, 5000)).await;
    let moved = coin(ts, me, "home", "household", &cold, &[5000], 0).await;
    let t = made(ts, me, "home", "transfers", json!({"inputs": [input(&moved)], "destination": {"wallet_id": cold, "txid": txid(), "vout": 0}, "network_fees_sats": 1, "transfer_date": "2024-01-01"})).await;
    let p = get(ts, me, "home", "portfolio").await;
    assert_eq!((&p["without_txid_count"], &p["gone_without_txid_count"], &p["utxo_count"]), (&json!(1), &json!(2), &json!(2)), "[N13]");
    let ids = |v: &Value| {
        let mut x: Vec<String> = v["utxos"].as_array().unwrap().iter().map(id).collect();
        x.sort();
        x
    };
    let list = |q: &'static str| async move { ids(&get(ts, me, "home", &format!("utxos?{q}")).await) };
    let mut all = vec![id(&held), id(&sold), id(&moved)];
    all.sort();
    assert_eq!(list("without_txid=true&include_archived=true").await, all, "[N13]");
    assert_eq!(list("without_txid=true").await, [id(&held)]);
    assert_eq!(list("without_txid=false").await, [id(&t["destination"])]);
    assert_eq!(list("status=spent&include_archived=true").await, [id(&sold)]);
}

#[tokio::test]
async fn a_moved_coins_old_fees_are_not_free_again() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let c = coin(ts, me, "home", "household", &cold, &[100_000], 700).await;
    let purchase = c["lots"][0]["purchase_id"].as_str().unwrap().to_string();
    let left = || async { get(ts, me, "home", &format!("purchases/{purchase}")).await["unassigned_sats"].clone() };
    assert_eq!(left().await, json!(0));
    let t = made(ts, me, "home", "transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": cold}, "network_fees_sats": 300, "transfer_date": "2024-01-01"})).await;
    assert_eq!((&t["destination"]["amount_sats"], &t["destination"]["fees_sats"]), (&json!(99_000), &json!(300)));
    assert_eq!(left().await, json!(0), "[N3] the first fee's sats came back");
    assert_eq!(ts.post(&base("home", &format!("transfers/{}/undo", id(&t))), me, &json!({})).await.code(), 200);
    assert_eq!(get(ts, me, "home", &format!("purchases/{purchase}")).await["used_elsewhere_sats"], json!(0));
    assert_eq!(left().await, json!(0));
}

#[tokio::test]
async fn transfer_refusals_write_nothing() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let old = wallet(ts, me, "home", "household", "Old").await;
    assert_eq!(ts.patch(&url("home", "wallet", &old), me, &json!({"is_archived": true, "expected_version": 1})).await.code(), 200);
    let c = coin(ts, me, "home", "household", &cold, &[10_000], 0).await;
    let private = coin(ts, me, "home", "private", &wallet(ts, me, "home", "private", "Mine").await, &[10_000], 0).await;
    let before = dump(ts, &[]);
    let body = |more: Value| {
        let mut v = json!({"inputs": [input(&c)], "destination": {"wallet_id": cold}, "network_fees_sats": 10, "transfer_date": "2024-01-01"});
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        v
    };
    for (more, code, why) in [
        (json!({"network_fees_sats": 10_000}), 400, "network_fees_sats"),
        (json!({"network_fees_sats": null}), 400, "network_fees_sats"),
        (json!({"destination": {"wallet_id": cold, "amount_sats": 9_991}}), 400, "amount_sats"),
        (json!({"destination": {"wallet_id": cold, "amount_sats": 0}}), 400, "amount_sats"),
        (json!({"destination": {"wallet_id": old}}), 400, "wallet_id"),
        (json!({"destination": {}}), 400, "wallet_id"),
        (json!({"change": {"label": "x"}}), 400, "change"),
        (json!({"destination": {"wallet_id": cold, "amount_sats": 5, "address": "same"}, "change": {"address": "same"}}), 400, "address"),
        (json!({"transfer_date": "yesterday"}), 400, "transfer_date"),
        (json!({"inputs": [input(&c), input(&c)]}), 400, "utxo_ids"),
        (json!({"inputs": [input(&c), input(&private)]}), 400, "utxo_ids"),
        (json!({"inputs": [{"utxo_id": c["id"], "expected_version": 99}]}), 409, "conflict"),
        (json!({"inputs": [{"utxo_id": c["id"]}]}), 400, "expected_version"),
    ] {
        let r = ts.post(&base("home", "transfers"), me, &body(more.clone())).await;
        assert_eq!(r.code(), code, "{more}: {}", text(&r));
        assert!(text(&r).contains(why), "{more}: {}", text(&r));
    }
    for sats in [0, 10_001] {
        assert_eq!(ts.post(&base("home", "spends"), me, &sale(&c, sats)).await.code(), 400);
    }
    // A reader changes nothing.
    assert_eq!(ts.post(&base("home", "spends"), b(&w.reader), &sale(&c, 1)).await.code(), 403);
    assert_eq!(dump(ts, &[]), before, "[B5]");
}

#[tokio::test]
async fn a_members_operation_keeps_the_owner() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let p = buy(ts, me, "home", "household", 100_000, json!({})).await;
    let c = made(ts, max, "home", "utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 100_000}], "wallet_id": cold})).await;
    let s = made(ts, max, "home", "spends", sale(&c, 10)).await;
    let c = get(ts, me, "home", &format!("utxos/{}", id(&c))).await;
    let t = made(ts, max, "home", "transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": cold}, "network_fees_sats": 1, "transfer_date": "2024-01-01"})).await;
    for v in [&c, &s, &t, &t["destination"]] {
        assert_eq!(v["owner_user_id"], p["owner_user_id"]);
    }
    assert_eq!(problems(ts), Vec::<String>::new());
    // Undoing needs the record's owner or a household owner.
    let undo = base("home", &format!("transfers/{}/undo", id(&t)));
    assert_eq!(ts.post(&undo, max, &json!({})).await.code(), 403);
    assert_eq!(ts.post(&undo, me, &json!({})).await.code(), 200);
}

#[tokio::test]
async fn records_in_use_are_not_deleted() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let all = make_all(ts, me, "home", "household", 1).await;
    let before = dump(ts, &[]);
    for t in ["wallet", "fund", "purchase"] {
        for q in ["", "?hard=true"] {
            assert_eq!(ts.delete(&format!("{}{q}", url("home", t, &of(&all, t))), me).await.code(), 409, "{t}{q}");
        }
    }
    assert_eq!(dump(ts, &[]), before);
    // Unused ones go, come back, and go for good.
    let p = buy(ts, me, "home", "household", 5, json!({})).await;
    let u = url("home", "purchase", &id(&p));
    assert_eq!(ts.delete(&u, me).await.code(), 204);
    assert_eq!(ts.get(&u, me).await.code(), 404);
    assert_eq!(ts.post(&format!("{u}/restore"), me, &json!({})).await.code(), 200);
    assert_eq!(ts.delete(&format!("{u}?hard=true"), me).await.code(), 204);
    assert_eq!(ts.post(&format!("{u}/restore"), me, &json!({})).await.code(), 404);
    let c = coin(ts, me, "home", "household", &of(&all, "wallet"), &[1000], 0).await;
    assert_eq!(ts.delete(&format!("{}?hard=true", url("home", "utxo", &id(&c))), me).await.code(), 204);
    assert_eq!(ts.count(&format!("SELECT count(*) FROM purchase_groups WHERE id = '{}'", c["purchase_group_id"].as_str().unwrap())), 0);
    // A purchase can't become smaller than what is taken from it.
    let p = of(&all, "purchase");
    let v = get(ts, me, "home", &format!("purchases/{p}")).await;
    let r = ts.patch(&url("home", "purchase", &p), me, &json!({"amount_sats": 49_999, "expected_version": v["version"]})).await;
    assert_eq!(r.code(), 400, "[N3] {}", text(&r));
    assert_eq!(problems(ts), Vec::<String>::new());
}

/// One coin that is really several: many small purchases put on one record. Splitting it keeps every
/// purchase, to the sat, and the leftover is network fee.
#[tokio::test]
async fn a_coin_is_split_into_the_real_ones() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let old = wallet(ts, me, "home", "household", "Old").await;
    let taken: Vec<u64> = (0..200).map(|i| 9_000 + i * 37).collect();
    let c = coin(ts, me, "home", "household", &old, &taken, 1_000).await;
    let gross: u64 = taken.iter().sum();
    let parts = [900_000, 500_000, gross - 1_400_000 - 5_000];
    let at = |v: &Value| base("home", &format!("utxos/{}/split", id(v)));
    let ask = |amounts: &[u64], v: &Value| json!({"parts": amounts.iter().enumerate().map(|(n, a)| json!({"amount_sats": a, "address": format!("bc1qmadeup0address{n}")})).collect::<Vec<_>>(), "expected_version": v["version"]});
    let by_purchase = || {
        ts.sql(|c| {
            let mut q = c.prepare("SELECT purchase_id, SUM(sats + fees_sats) FROM allocations WHERE deleted_utc IS NULL GROUP BY 1 ORDER BY 1").unwrap();
            q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?))).unwrap().collect::<Result<Vec<_>, _>>().unwrap()
        })
    };
    let before = by_purchase();
    assert_eq!((before.len(), before.iter().map(|b| b.1).sum::<u64>()), (200, gross));

    // More than was bought, a single part, nothing in one, the same address twice, an old version.
    for (body, code) in [
        (ask(&[gross, 1], &c), 400),
        (ask(&[1000], &c), 400),
        (ask(&[1000, 0], &c), 400),
        (json!({"parts": [{"amount_sats": 5, "address": "a"}, {"amount_sats": 5, "address": "a"}], "expected_version": c["version"]}), 400),
        (json!({"parts": [{"amount_sats": 5}, {"amount_sats": 5}], "expected_version": 99}), 409),
    ] {
        assert_eq!(ts.post(&at(&c), me, &body).await.code(), code, "{body}");
    }
    assert_eq!(ts.post(&at(&c), b(&w.reader), &ask(&parts, &c)).await.code(), 403);
    assert_eq!(get(ts, me, "home", &format!("utxos/{}", id(&c))).await, c, "a refusal changes nothing");

    let r = ts.post(&at(&c), me, &ask(&parts, &c)).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    let new = r.json["utxos"].as_array().unwrap();
    assert_eq!(new.iter().map(|u| u["amount_sats"].as_u64().unwrap()).collect::<Vec<_>>(), parts);
    assert_eq!(new.iter().map(|u| u["fees_sats"].as_u64().unwrap()).sum::<u64>(), 5_000);
    assert!(new.iter().enumerate().all(|(n, u)| u["wallet_id"] == json!(old) && u["received_date"] == c["received_date"] && u["address"] == json!(format!("bc1qmadeup0address{n}")) && u["status"] == "held"));
    assert_eq!(by_purchase(), before, "every sat of every purchase is still accounted for");
    assert_eq!(problems(ts), Vec::<String>::new());
    assert_eq!(ts.post(&at(&c), me, &ask(&parts, &c)).await.code(), 404, "not twice");

    // Deleting the parts lets the first one come back.
    for u in new {
        assert_eq!(ts.delete(&url("home", "utxo", &id(u)), me).await.code(), 204);
    }
    assert_eq!(ts.post(&format!("{}/restore", url("home", "utxo", &id(&c))), me, &json!({})).await.code(), 200);
    assert_eq!(by_purchase(), before);
    assert_eq!(problems(ts), Vec::<String>::new());

    // A coin with a transaction id is one real coin, and one that was moved is history.
    let real = coin(ts, me, "home", "household", &old, &[9000], 0).await;
    let real = ts.post(&base("home", &format!("utxos/{}/link", id(&real))), me, &json!({"txid": txid(), "vout": 0, "expected_version": real["version"]})).await.json;
    assert_eq!(ts.post(&at(&real), me, &ask(&[4000, 5000], &real)).await.code(), 409);
    let moved = coin(ts, me, "home", "household", &old, &[9000], 0).await;
    let t = made(ts, me, "home", "transfers", json!({"inputs": [input(&moved)], "destination": {"wallet_id": old}, "network_fees_sats": 1, "transfer_date": "2024-01-01"})).await;
    assert_eq!(ts.post(&at(&t["destination"]), me, &ask(&[4000, 4999], &t["destination"])).await.code(), 409);
}
