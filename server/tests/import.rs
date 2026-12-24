//! The importer: every entry of an export becomes the right rows, and the totals agree
//! (INVARIANTS N1, N2, N7, N8, N13).

mod common;
use common::export::{cents, generated, Expect, odd, ExportZipBuilder, Figures, Size, LISTS};
use common::rebuild::{entries, plain};
use common::*;

const SMALL: Size = Size { coins: 40, sales: 15, transfers: 9 };

async fn ok(w: &World, z: &ExportZipBuilder) -> Value {
    let r = import(&w.ts, &w.owner, &z.zip(), "").await;
    assert_eq!((r.code(), r.json["status"].as_str()), (200, Some("ok")), "{}: {} {}", r.code(), r.json["needs_look"]["problems"], r.json["totals"]["differ"]);
    assert_eq!(problems(&w.ts), Vec::<String>::new(), "nomoxcel check");
    r.json
}

fn agrees(at: &str, f: &Value, want: &Figures) {
    for (k, n) in [("utxo_count", want.coins), ("held_sats", want.held), ("network_fee_sats", want.fees), ("total_sats", want.spendable)] {
        assert_eq!(f[k], json!({"zip": n, "rows": n}), "[N2] {at} {k}");
    }
    assert_eq!(f["invested_usd"]["rows"], json!(want.invested()), "[N2] {at} invested");
}

fn figures_agree(rep: &Value, want: &Expect) {
    let t = &rep["totals"];
    assert_eq!((t["status"].clone(), t["differ"].clone()), (json!("agree"), json!([])));
    agrees("overall", &t["overall"], &want.overall);
    for (i, f) in want.by_wallet.iter().enumerate() {
        agrees(&format!("wallet {i}"), &t["by_wallet"][i], f);
    }
    for (i, f) in want.by_fund.iter().enumerate() {
        agrees(&format!("fund {i}"), &t["by_fund"][i], f);
    }
    assert_eq!(t["purchases"]["unassigned_sats"], json!({"zip": want.unassigned, "rows": want.unassigned}), "[N2]");
    assert_eq!(t["sales"]["sold_sats"], json!({"zip": want.sold, "rows": want.sold}), "[N2]");
    assert_eq!(t["sales"]["basis_usd"]["rows"], json!(cents(want.sold_basis)), "[N2]");
    for (table, n) in &want.rows {
        assert_eq!(rep["rows"][table], json!(n), "[N7] rows in {table}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn import_totals_match_summary() {
    for seed in 1..=6 {
        let w = world();
        let (z, want) = generated(&w.owner.keys, seed * 7919, &SMALL);
        let rep = ok(&w, &z).await;
        figures_agree(&rep, &want);
        // And the Summary itself says the same.
        let p = get(&w.ts, b(&w.owner), "home", "portfolio").await;
        assert_eq!((p["held_sats"].as_u64(), p["spendable_sats"].as_u64(), p["invested_usd"].clone()), (Some(want.overall.held), Some(want.overall.spendable), json!(want.overall.invested())), "[N2]");
    }
}

/// [N8] Every entry can be put together again from what the server keeps of it.
fn rebuilds(w: &World, z: &ExportZipBuilder) -> usize {
    let mut kept = w.ts.sql(entries);
    let mut n = 0;
    let mut same = |ty: &str, id: Option<&str>, entry: &str| {
        let want = plain(&serde_json::from_str(entry).unwrap());
        // By its old id, or among those without one or with one that repeats.
        let key = kept.iter().filter(|((t, _), v)| t == ty && plain(v) == want).map(|(k, _)| k.clone()).next();
        let Some(key) = key else {
            let near = kept.iter().find(|((t, k), _)| t == ty && Some(k.as_str()) == id).map(|(_, v)| v.to_string());
            panic!("[N8] {ty} can't be rebuilt:\n want {want}\n have {near:?}");
        };
        kept.remove(&key);
        n += 1;
    };
    for (ty, _) in LISTS {
        for e in z.entries(ty) {
            let v: Value = serde_json::from_str(&e).unwrap();
            same(ty, v["id"].as_str(), &e);
        }
    }
    for r in z.recs.iter().filter(|r| !LISTS.iter().any(|(t, _)| *t == r.ty)) {
        same(&r.ty, Some(&r.d()), r.data.as_deref().unwrap_or("null"));
    }
    assert!(kept.is_empty(), "[N8] kept without being in the export: {:?}", kept.keys());
    n
}

fn everything(w: &World, seed: u64) -> (ExportZipBuilder, Expect) {
    let (mut z, want) = generated(&w.owner.keys, seed, &SMALL);
    odd(&mut z);
    (z, want)
}

#[tokio::test(flavor = "multi_thread")]
async fn import_round_trips_every_entry() {
    let w = world();
    let (z, _) = everything(&w, 11);
    ok(&w, &z).await;
    let n = rebuilds(&w, &z);
    assert!(n > 200, "[B19] only {n} entries");
}

/// The text of a number in an entry, as it was written.
fn spelled(entry: &str, field: &str) -> Option<String> {
    let at = entry.find(&format!("\"{field}\":"))? + field.len() + 3;
    let end = entry[at..].find([',', '}'])? + at;
    Some(entry[at..end].to_string())
}

#[tokio::test(flavor = "multi_thread")]
async fn import_keeps_every_digit() {
    let w = world();
    let (z, _) = everything(&w, 12);
    ok(&w, &z).await;
    let mut long = 0;
    let mut check = |sql: &str, id: &str, want: String| {
        let have: String = w.ts.sql(|c| c.query_row(sql, [id], |r| r.get(0)).unwrap());
        assert_eq!(have, want, "[N1] {id}");
        long += usize::from(want.len() > 16);
    };
    let ids = |e: &str| serde_json::from_str::<Value>(e).unwrap()["id"].as_str().map(str::to_string);
    for (ty, table, field, column) in [
        ("purchases", "purchases", "btc_price_usd", "price_usd_per_btc"),
        ("spends", "spends", "sell_price_usd", "sell_price_usd_per_btc"),
        ("savings_goals", "savings_goals", "target_value", "target_value"),
    ] {
        for e in z.entries(ty) {
            let (Some(id), Some(text)) = (ids(&e), spelled(&e, field)) else { continue };
            if ["o-bad", "o-neg", "o-s-bad", "bad-g"].contains(&id.as_str()) {
                continue;
            }
            let want = match text.as_str() {
                "1.0E4" => "10000".into(),
                "1e5" => "100000".into(),
                t => t.to_string(),
            };
            check(&format!("SELECT {column} FROM {table} WHERE external_id = ?1"), &format!("nostr:{ty}:{id}"), want);
        }
    }
    assert!(long > 50, "[B19] only {long} long prices");
    // Lots of sales, digit for digit too.
    let mut n = 0;
    for e in z.entries("spends").iter().filter(|e| e.contains("op-spend")) {
        let v: Value = serde_json::from_str(e).unwrap();
        let mut texts = e.match_indices("\"basis_usd\":").map(|(at, _)| spelled(&e[at..], "basis_usd").unwrap());
        for i in 1..=e.matches("\"basis_usd\":").count() {
            let have: String = w.ts.sql(|c| c.query_row("SELECT basis_usd FROM spend_lots WHERE external_id = ?1", [format!("nostr:spends:{}/lot/{i}", v["id"].as_str().unwrap())], |r| r.get(0)).unwrap());
            assert_eq!(Some(have), texts.next(), "[N1]");
            n += 1;
        }
    }
    assert!(n > 20, "[B19]");
}

#[tokio::test(flavor = "multi_thread")]
async fn import_counts_match_manifest() {
    let w = world();
    let (z, want) = everything(&w, 13);
    let rep = ok(&w, &z).await;
    let manifest = z.parts().manifest;
    for (ty, _) in LISTS {
        let t = &rep["types"][ty];
        let sum: u64 = t["outcomes"].as_object().unwrap().values().map(|n| n.as_u64().unwrap()).sum();
        assert_eq!((&t["in_export"], json!(sum)), (&manifest["counts"]["by_type"][ty]["items"], t["in_export"].clone()), "[N7] {ty}");
        assert_eq!(t["expected_in_app"], t["outcomes"]["written"], "[N7] {ty}");
    }
    assert_eq!(rep["types"]["settings"]["outcomes"], json!({"dropped": 1}));
    assert_eq!(rep["types"]["unknown_type"]["outcomes"], json!({"refused_unknown_type": 2}));
    assert_eq!(rep["types"]["tax_profile"]["outcomes"], json!({"written": 1}));
    // What the odd entries add to the made-up history, counted by hand from `odd`.
    for (table, more) in [
        ("wallets", 2), ("funds", 1), ("savings_goals", 1), ("purchases", 6), ("purchase_groups", 6), ("allocations", 5), ("tax_profiles", 0),
        // Eight in the list, and three only a move or a sale knows: a source, a deleted new coin.
        ("utxos", 8 + 2),
        ("spends", 3), ("spend_inputs", 5), ("spend_lots", 2), ("transfers", 1), ("transfer_inputs", 1), ("transfer_outputs", 1),
    ] {
        assert_eq!(rep["rows"][table], json!(want.rows.get(table).unwrap_or(&0) + more), "[N7] rows in {table}");
        let there = w.ts.count(&format!("SELECT count(*) FROM {table} WHERE created_by = 'importer:nostr'"));
        assert_eq!(rep["rows"][table], json!(there), "[N7] {table}");
    }
    let p = &rep["proof"];
    assert_eq!(p["utxos_with_txid"].as_u64().unwrap() + p["utxos_without_txid"].as_u64().unwrap(), rep["rows"]["utxos"].as_u64().unwrap());
    assert_eq!((p["utxos_without_txid"].clone(), p["purchases_without_reference"].clone()), (json!(2), json!(5)));
}

#[tokio::test(flavor = "multi_thread")]
async fn import_keeps_hidden_entries() {
    let w = world();
    let (z, want) = everything(&w, 14);
    let rep = ok(&w, &z).await;
    let mut why: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    for n in rep["needs_look"]["not_shown"].as_array().unwrap() {
        let entry = n["entry"].as_str().unwrap();
        why.entry(entry.split(' ').next().unwrap().into()).or_default().push(n["reason"].as_str().unwrap().into());
    }
    let of = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    for (ty, reasons) in [
        ("wallets", of(&["broken"; 3])),
        ("funds", of(&["broken"])),
        ("savings_goals", of(&["broken"])),
        ("purchases", of(&["broken"; 2])),
        ("purchase_groups", of(&["unknown_purchase", "repeated_id", "repeated_id", "broken"])),
        ("utxos", of(&["unknown_group", "shared_group", "shared_group", "repeated_id", "repeated_id", "broken"])),
        ("spends", of(&["broken"])),
        ("transfers", of(&["broken"])),
    ] {
        assert_eq!(why.get(ty), Some(&reasons), "[N8] {ty}");
    }
    // They change no figure: the odd coins the app does show are all there is besides.
    let shown = [200_000, 300_000, 250_000, 70_000, 999_999, 12_345, 111];
    let o = &rep["totals"]["overall"];
    assert_eq!(o["held_sats"]["rows"], json!(want.overall.held + shown.iter().sum::<u64>()), "[N2]");
    assert_eq!(o["utxo_count"]["rows"], json!(want.overall.coins + shown.len() as u64), "[N2]");
    // And they are kept whole.
    let kept = w.ts.count("SELECT count(*) FROM import_items WHERE outcome = 'not_shown' AND kept_json IS NOT NULL");
    assert_eq!(kept as usize, why.values().map(Vec::len).sum::<usize>());
}

#[tokio::test(flavor = "multi_thread")]
async fn import_names_what_needs_a_look() {
    let w = world();
    let mut z = ExportZipBuilder::new(&w.owner.keys);
    odd(&mut z);
    let rep = ok(&w, &z).await;
    let l = &rep["needs_look"];
    assert_eq!(l["groups_without_allocations"], json!([{"entry": "purchase_groups #1"}, {"entry": "purchase_groups #2", "by_first_purchase": true}, {"entry": "purchase_groups #3"}, {"entry": "purchase_groups #7"}]));
    assert_eq!(l["purchases_used_elsewhere"], json!([{"entry": "purchases #4"}]));
    assert_eq!(l["spent_but_still_listed"], json!([{"entry": "utxos #8"}]));
    assert_eq!(l["kept_times"], json!([{"entry": "purchases #1", "field": "purchase_date"}, {"entry": "utxos #6", "field": "received_at"}, {"entry": "spends #1", "field": "spend_date"}, {"entry": "purchase_groups #4", "field": "acquired_at"}]));
    assert_eq!(l["unknown_fields"], json!([{"entry": "wallets #1", "field": "color"}, {"entry": "funds #1", "field": "deep"}, {"entry": "purchases #4", "field": "extra"}, {"entry": "utxos #1", "field": "future"}]));
    let dangling: Vec<&str> = l["dangling_refs"].as_array().unwrap().iter().map(|d| d["entry"].as_str().unwrap()).collect();
    assert_eq!(dangling, ["utxos #2", "transfers #1", "transfers #1", "spends #1", "spends #2", "spends #3", "spends #3"], "{l}");
    // Nothing of an entry is in the lists, not even an old id.
    let text = l.to_string();
    for secret in ["o-g", "long-gone", "Exchange", "Old", "made", "00000000"] {
        assert!(!text.contains(secret), "[B11] {secret} is in the lists");
    }
    // The coin a move made and nobody has is kept for the move, deleted.
    assert_eq!(w.ts.count("SELECT count(*) FROM utxos WHERE deleted_utc IS NOT NULL AND external_id LIKE '%/coin/destination'"), 1);
    assert_eq!(w.ts.count("SELECT count(*) FROM utxos WHERE status = 'spent' AND external_id = 'nostr:utxos:still-listed'"), 1);
    // A sold coin's figures stay out of the Summary, and so do the unassigned sats of a used purchase.
    let p = get(&w.ts, b(&w.owner), "home", "purchases").await;
    let used = p["purchases"].as_array().unwrap().iter().find(|p| p["amount_sats"] == 400_000).unwrap().clone();
    assert_eq!(used["used_elsewhere_sats"], json!(400_000));
}

#[tokio::test(flavor = "multi_thread")]
async fn import_reads_old_chunks_and_older_copies() {
    let w = world();
    let p = |id: &str, sats: u64| format!(r#"{{"id":"{id}","exchange":"E","purchase_date":"2020-01-01","btc_amount_sats":{sats},"btc_price_usd":100}}"#);
    let mut z = ExportZipBuilder::new(&w.owner.keys);
    z.chunks("purchases", vec![vec![p("a", 1), p("b", 2)], vec![p("c", 4)]]);
    // Shards on top of them: `b` is newer there, and the rest of the old copy still counts.
    for (n, v) in [vec![p("b", 16)], vec![], vec![p("d", 32)], vec![]].into_iter().enumerate() {
        z.shard("purchases", n as u32, v);
    }
    // The app reads coins from shards, but not from chunks.
    z.chunks("utxos", vec![vec![r#"{"id":"c","txid":"","vout":0,"amount_sats":9}"#.into()]]);
    // A version the app doesn't know hides the whole list.
    let groups = r#"{"id":"g","name":"G","purchase_ids":[]}"#;
    z.put("purchase_groups", common::export::Part::Whole, "live", Some(format!(r#"{{"v":1,"groups":[{groups}]}}"#)), vec![groups.into()], 1_700_000_000);
    let rep = ok(&w, &z).await;
    assert_eq!(rep["totals"]["purchases"]["bought_sats"], json!({"zip": 53, "rows": 53}));
    assert_eq!(rep["types"]["purchases"]["older_copies_left_out"], json!(1));
    assert_eq!(rep["needs_look"]["not_shown"], json!([{"entry": "purchase_groups #1", "reason": "unknown_version"}, {"entry": "utxos #1", "reason": "not_read"}]));
    rebuilds(&w, &z);
}

#[tokio::test(flavor = "multi_thread")]
async fn import_keeps_every_txid_and_reference() {
    let w = world();
    let (z, want) = everything(&w, 15);
    ok(&w, &z).await;
    let have = |sql: &str| -> std::collections::BTreeSet<String> { w.ts.sql(|c| c.prepare(sql).unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()) };
    let txids = have("SELECT txid FROM utxos WHERE txid IS NOT NULL");
    let gone: Vec<&String> = want.txids.iter().filter(|t| !txids.contains(*t)).collect();
    // A coin that was sold or moved keeps its proof as well.
    assert_eq!(gone, Vec::<&String>::new(), "[N13]");
    assert!(want.txids.len() > 40 && w.ts.count("SELECT count(*) FROM utxos WHERE status <> 'held' AND txid IS NOT NULL") > 15, "[B19]");
    let refs = have("SELECT reference_number FROM purchases WHERE reference_number IS NOT NULL");
    assert!(want.references.iter().all(|r| refs.contains(r)), "[N13]");
    // An upper-case one is found by its usual spelling, and its own is kept.
    assert_eq!(w.ts.count(&format!("SELECT count(*) FROM utxos WHERE txid = '{:064x}' AND extensions_json LIKE '%{:064X}%'", 0xdef0_0000_0001u64, 0xdef0_0000_0001u64)), 1);
}

/// [N2] The check is worth something: one sat or one cent wrong in any row stops the run.
#[tokio::test(flavor = "multi_thread")]
async fn import_totals_check_catches_planted_errors() {
    let w = world();
    let (z, _) = generated(&w.owner.keys, 16, &SMALL);
    let zip = z.zip();
    let held = "NEW.status = 'held' AND NEW.fund_id IS NOT NULL AND NEW.wallet_id IS NOT NULL AND NEW.fees_sats > 0";
    let in_coin = "EXISTS (SELECT 1 FROM purchase_groups g WHERE g.id = NEW.purchase_group_id AND g.role = 'coin') AND NEW.purchase_id IS NOT NULL";
    let used = "NEW.amount_sats > 0";
    let plants = [
        ("coin amount", "utxos", held, "amount_sats = amount_sats + 1"),
        ("coin fee", "utxos", held, "fees_sats = fees_sats - 1"),
        ("coin wallet", "utxos", held, "wallet_id = NULL"),
        ("coin fund", "utxos", held, "fund_id = NULL"),
        ("coin status", "utxos", held, "status = 'moved'"),
        ("lot sats", "allocations", in_coin, "sats = sats - 1"),
        ("lot fee", "allocations", "NEW.fees_sats > 0", "fees_sats = fees_sats + 1"),
        ("purchase sats", "purchases", used, "amount_sats = amount_sats + 1"),
        ("sale sats", "spends", "1", "total_sats = total_sats + 1"),
        ("sale basis", "spend_inputs", "1", "basis_usd = CAST(CAST(basis_usd AS REAL) + 0.01 AS TEXT)"),
    ];
    for (what, table, when, change) in plants {
        w.ts.sql(|c| {
            c.execute_batch(&format!(
                "CREATE TABLE IF NOT EXISTS _plant (id TEXT);
                 CREATE TRIGGER plant AFTER INSERT ON {table} WHEN {when} AND NOT EXISTS (SELECT 1 FROM _plant)
                 BEGIN INSERT INTO _plant VALUES (NEW.id); UPDATE {table} SET {change} WHERE id = NEW.id; END;"
            ))
            .unwrap()
        });
        let r = import(&w.ts, &w.owner, &zip, "").await;
        w.ts.sql(|c| c.execute_batch("DROP TRIGGER plant; DELETE FROM _plant;").unwrap());
        assert_eq!((r.code(), r.json["status"].clone()), (200, json!("totals_differ")), "[N2] {what} went unseen");
        assert!(!r.json["totals"]["differ"].as_array().unwrap().is_empty());
        assert_eq!(tally(&w.ts).iter().map(|t| t.0).sum::<i64>(), 0, "[N2] {what} left rows");
        assert_eq!(w.ts.count("SELECT count(*) FROM import_items"), 0);
    }
    assert_eq!(w.ts.count("SELECT count(*) FROM import_runs WHERE status = 'totals_differ'"), plants.len() as i64);
    // Without any of them it goes in.
    ok(&w, &z).await;
}

/// A price one cent off shows, whichever purchase it is of.
#[tokio::test(flavor = "multi_thread")]
async fn import_rolls_back_when_totals_differ() {
    let w = world();
    let (z, _) = generated(&w.owner.keys, 17, &SMALL);
    let before = dump(&w.ts, &[]);
    w.ts.sql(|c| {
        c.execute_batch(
            "CREATE TRIGGER plant AFTER INSERT ON allocations WHEN NEW.purchase_id IS NOT NULL AND EXISTS (SELECT 1 FROM purchase_groups g WHERE g.id = NEW.purchase_group_id AND g.role = 'coin')
             BEGIN UPDATE purchases SET price_usd_per_btc = CAST(CAST(price_usd_per_btc AS REAL) + 0.01 AS TEXT) WHERE id = NEW.purchase_id; END;",
        )
        .unwrap()
    });
    for q in ["?dry_run=true", ""] {
        let r = import(&w.ts, &w.owner, &z.zip(), q).await.json;
        assert_eq!(r["status"], json!("totals_differ"));
        assert!(r["totals"]["differ"].as_array().unwrap().contains(&json!("overall.invested_usd")), "{}", r["totals"]["differ"]);
        assert!(r["rows"].as_object().unwrap().values().all(|n| n == 0));
    }
    assert_eq!(dump(&w.ts, &[]), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn dry_run_says_the_same_and_keeps_nothing() {
    let w = world();
    let (z, _) = everything(&w, 18);
    let before = dump(&w.ts, &[]);
    let mut dry = import(&w.ts, &w.owner, &z.zip(), "?dry_run=true").await.json;
    assert_eq!((dump(&w.ts, &[]), w.ts.count("SELECT count(*) FROM import_items")), (before, 0));
    let mut real = ok(&w, &z).await;
    assert_eq!((dry["dry_run"].clone(), real["dry_run"].clone()), (json!(true), json!(false)));
    // Both are listed, and each can be read again.
    let runs = get(&w.ts, b(&w.owner), "home", "import/runs").await;
    assert_eq!(runs["runs"].as_array().unwrap().iter().map(|r| (r["id"].clone(), r["dry_run"].clone())).collect::<Vec<_>>(), [(real["run_id"].clone(), json!(false)), (dry["run_id"].clone(), json!(true))]);
    let one = get(&w.ts, b(&w.owner), "home", &format!("import/runs/{}", real["run_id"].as_str().unwrap())).await;
    assert_eq!(one["report"], real);
    for r in [&mut dry, &mut real] {
        for k in ["run_id", "dry_run", "started_utc", "finished_utc"] {
            r.as_object_mut().unwrap().remove(k);
        }
    }
    assert_eq!(dry, real);
}

#[tokio::test(flavor = "multi_thread")]
async fn large_export_imports_whole() {
    let w = world();
    let (z, want) = generated(&w.owner.keys, 19, &Size { coins: 1100, sales: 220, transfers: 110 });
    assert!(want.rows["purchases"] >= 2000 && want.overall.coins >= 500, "[B19] {:?}", want.rows);
    let t = std::time::Instant::now();
    let rep = ok(&w, &z).await;
    println!("[N7] {} bytes, {:?} rows, {:?}", z.zip().len(), want.rows.values().sum::<usize>(), t.elapsed());
    figures_agree(&rep, &want);
    assert_eq!(rebuilds(&w, &z), LISTS.iter().map(|(t, _)| z.entries(t).len()).sum::<usize>() + 2);
}
