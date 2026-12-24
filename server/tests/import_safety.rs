//! The importer when things go wrong: bad zips, values no rule accepts, failures part way, and what
//! it must never do (INVARIANTS N7, N9, B4, B5, B11, B14).

mod common;
use common::export::{generated, odd, pack, sign, ExportZipBuilder, Part, Parts, Size, T0};
use common::*;
use nomoxcel::import::zip;

const TINY: Size = Size { coins: 6, sales: 2, transfers: 2 };

fn small(w: &World) -> ExportZipBuilder {
    generated(&w.owner.keys, 21, &TINY).0
}

fn edit(z: &ExportZipBuilder, f: impl FnOnce(&mut Parts)) -> Vec<u8> {
    let mut p = z.parts();
    f(&mut p);
    p.zip()
}

fn named(z: &ExportZipBuilder, name: &str) -> Vec<u8> {
    let mut e = z.parts().entries();
    e.push((name.into(), b"x".to_vec()));
    pack(&e)
}

/// Patch bytes in the first central directory entry (and optionally its local header).
fn patch(mut zip: Vec<u8>, central: Option<(usize, Vec<u8>)>, local: Option<(usize, Vec<u8>)>) -> Vec<u8> {
    if let Some((at, v)) = central {
        let cd = zip.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        zip[cd + at..cd + at + v.len()].copy_from_slice(&v);
    }
    if let Some((at, v)) = local {
        zip[at..at + v.len()].copy_from_slice(&v);
    }
    zip
}

/// Every way SCHEMA §8.1 refuses a zip: (what, the reason logged, the zip).
fn bad_zips(w: &World) -> Vec<(&'static str, &'static str, Vec<u8>)> {
    let z = small(w);
    let good = z.zip();
    let mut v = vec![("not a zip", "layout", b"hello".to_vec())];
    v.push(("empty", "layout", vec![]));
    v.push(("cut short", "layout", good[..good.len() - 30].to_vec()));
    let mut comment = good.clone();
    let n = comment.len();
    comment[n - 2] = 9;
    v.push(("a comment length with no comment", "layout", comment));
    v.push(("bytes after the end", "layout", [good.clone(), b"more".to_vec()].concat()));
    v.push(("bytes before the start", "layout", [b"more".to_vec(), good.clone()].concat()));
    for (what, name) in [("path escape", "../evil"), ("absolute path", "/etc/evil"), ("backslash", "files\\evil"), ("unknown entry", "notes.txt"), ("a folder", "files/"), ("an entry twice", "records.json")] {
        v.push((what, "entry name", named(&z, name)));
    }
    for gone in ["raw.jsonl", "records.json", "manifest.json"] {
        let e: Vec<_> = z.parts().entries().into_iter().filter(|(n, _)| n != gone).collect();
        v.push(("a missing part", "missing part", pack(&e)));
    }
    v.push(("compressed", "layout", patch(good.clone(), Some((10, vec![8, 0])), Some((8, vec![8, 0])))));
    v.push(("encrypted", "layout", patch(good.clone(), Some((8, vec![1, 8])), Some((6, vec![1, 8])))));
    v.push(("ZIP64 sizes", "layout", patch(good.clone(), Some((20, vec![0xff; 8])), None)));
    v.push(("a bomb: larger inside than stored", "layout", patch(good.clone(), Some((24, vec![0, 0, 0, 0x10])), Some((22, vec![0, 0, 0, 0x10])))));
    v.push(("headers that disagree", "layout", patch(good.clone(), None, Some((30, b"RAW".to_vec())))));
    v.push(("a wrong checksum", "layout", patch(good.clone(), Some((16, vec![1, 2, 3, 4])), Some((14, vec![1, 2, 3, 4])))));
    v.push(("a hidden entry", "layout", {
        let mut h = good.clone();
        let cd = h.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        h.splice(cd..cd, b"hidden".to_vec());
        let end = h.len() - 6;
        let at = u32::from_le_bytes(h[end..end + 4].try_into().unwrap()) + 6;
        h[end..end + 4].copy_from_slice(&at.to_le_bytes());
        h
    }));
    v.push(("records.json format 2", "format", edit(&z, |p| p.records = p.records.replacen("\"format\":1", "\"format\":2", 1))));
    v.push(("manifest format 2", "format", edit(&z, |p| p.manifest["format"] = json!(2))));
    v.push(("no lists", "format", edit(&z, |p| p.records = p.records.replacen("\"lists\":", "\"listz\":", 1))));
    v.push(("records.json isn't JSON", "format", edit(&z, |p| p.records.truncate(100))));
    v.push(("too deep", "format", edit(&z, |p| p.records = "[".repeat(100_000))));
    v.push(("a count that disagrees", "counts", edit(&z, |p| p.manifest["counts"]["by_type"]["wallets"]["live"] = json!(2))));
    v.push(("an entry count that disagrees", "counts", edit(&z, |p| p.manifest["counts"]["by_type"]["wallets"]["items"] = json!(4))));
    v.push(("a type the manifest lacks", "counts", edit(&z, |p| { p.manifest["counts"]["by_type"].as_object_mut().unwrap().remove("funds"); })));
    v.push(("a type records.json lacks", "counts", edit(&z, |p| p.manifest["counts"]["by_type"]["cash"] = json!({"items": null, "records": 1, "live": 1, "tombstoned": 0, "failed": 0, "deleted_by_kind5": 0, "versions": 1}))));
    v.push(("fewer raw events than said", "counts", edit(&z, |p| p.raw = p.raw.lines().skip(1).map(|l| format!("{l}\n")).collect())));
    v.push(("more entries than their events held", "counts", edit(&z, |p| p.records = p.records.replacen("\"items\":5,\"kept\":5", "\"items\":4,\"kept\":4", 1))));
    v.push(("more kept than there were", "counts", edit(&z, |p| p.records = p.records.replacen("\"items\":5,\"kept\":5", "\"items\":4,\"kept\":5", 1))));
    v.push(("a missing part the manifest hides", "counts", {
        let mut s = small(w);
        s.recs.retain(|r| r.d() != "io.nomoxcel.utxo.purchases.s.2");
        edit(&s, |p| p.manifest["lists"]["purchases"]["missing"] = json!([]))
    }));
    v.push(("a missing part called complete", "counts", {
        let mut s = small(w);
        s.recs.retain(|r| r.d() != "io.nomoxcel.utxo.purchases.s.2");
        edit(&s, |p| p.records = p.records.replacen("\"complete\":false", "\"complete\":true", 1))
    }));
    v.push(("an unknown status", "records", edit(&z, |p| p.records = p.records.replacen("\"status\":\"live\"", "\"status\":\"alive\"", 1))));
    v.push(("a list from an event that isn't its own", "records", {
        let (funds, wallets) = (z.event_id("funds"), z.event_id("wallets"));
        edit(&z, |p| { let at = p.records.find("\"lists\"").unwrap(); let end = p.records.find("\"types\"").unwrap(); let l = p.records[at..end].replace(&funds, &wallets); p.records.replace_range(at..end, &l); })
    }));
    v.push(("one address twice", "records", edit(&z, |p| {
        let at = p.records.find("\"settings\":[").unwrap() + 12;
        let end = p.records[at..].find("}]").unwrap() + at;
        let end = end + 1 + p.records[end + 1..].find("}]").map_or(0, |_| 0);
        let one = p.records[at..end].to_string();
        // The whole record, up to the bracket that closes the list.
        let close = p.records[at..].find("\"deleted_by\":[]}").unwrap() + at + 16;
        let one = if one.ends_with("[]}") { one } else { p.records[at..close].to_string() };
        p.records.insert_str(at, &format!("{one},"));
        p.manifest["counts"]["by_type"]["settings"]["records"] = json!(2);
        p.manifest["counts"]["by_type"]["settings"]["live"] = json!(2);
        p.manifest["counts"]["by_type"]["settings"]["versions"] = json!(2);
        let n = p.manifest["counts"]["records"].as_u64().unwrap();
        p.manifest["counts"]["records"] = json!(n + 1);
    })));
    v.push(("pubkeys that differ", "pubkey", edit(&z, |p| p.manifest["pubkey"] = json!("ab".repeat(32)))));
    let id = z.event_id("wallets");
    let in_types = |p: &mut Parts, from: &str, to: &str| {
        let at = p.records.find("\"types\"").unwrap();
        let rest = p.records[at..].replacen(from, to, 1);
        p.records.truncate(at);
        p.records.push_str(&rest);
    };
    v.push(("an event raw.jsonl lacks", "events", edit(&z, |p| in_types(p, &id, &"0".repeat(64)))));
    v.push(("a raw line that isn't an event", "events", edit(&z, |p| p.raw.push_str("{}\n"))));
    v.push(("an edited event", "events", edit(&z, |p| p.raw = p.raw.replacen("synthetic ciphertext", "synthetic ciphertexT", 1))));
    v.push(("a bad signature", "events", edit(&z, |p| {
        let at = p.raw.find("\"sig\":\"").unwrap() + 7;
        let c = if &p.raw[at..at + 1] == "0" { "1" } else { "0" };
        p.raw.replace_range(at..at + 1, c);
    })));
    let mut swap = |what, e: nostr::Event| {
        v.push((what, "events", edit(&z, |p| {
            p.raw = p.raw.lines().filter(|l| !l.contains(&id)).map(|l| format!("{l}\n")).collect::<String>() + &nostr::JsonUtil::as_json(&e) + "\n";
            p.records = p.records.replace(&id, &e.id.to_hex());
        })));
    };
    swap("someone else's event", sign(&w.member.keys, 30078, "io.nomoxcel.utxo.wallets", "x", T0 - 1000));
    swap("an event of another kind", sign(&w.owner.keys, 30079, "io.nomoxcel.utxo.wallets", "x", T0 - 1000));
    swap("an event of another address", sign(&w.owner.keys, 30078, "io.nomoxcel.utxo.funds", "x", T0 - 1000));
    v
}

#[tokio::test(flavor = "multi_thread")]
async fn import_refuses_bad_zips() {
    let w = world();
    let ts = &w.ts;
    let cases = bad_zips(&w);
    assert!(cases.len() >= 40, "[B19] only {} cases", cases.len());
    let before = dump(ts, &[]);
    let mut said = std::collections::BTreeSet::new();
    for (what, reason, bytes) in &cases {
        assert_eq!(zip::read(bytes).err(), Some(*reason), "[N7] {what}");
        for q in ["", "?dry_run=true"] {
            let r = import(ts, &w.owner, bytes, q).await;
            assert_eq!(r.code(), 400, "[N7] {what}: {}", r.json);
            said.insert(r.body.to_vec());
        }
    }
    assert_eq!(said.len(), 1, "[N7] a refusal says which check failed, or echoes the zip");
    assert_eq!((dump(ts, &[]), ts.count("SELECT count(*) FROM import_runs")), (before, 0), "[N7] a refused zip left something behind");
    // The zip they were all broken from is fine.
    assert_eq!(zip::read(&small(&w).zip()).err(), None);
    assert_eq!(import(ts, &w.owner, &small(&w).zip(), "").await.json["status"], json!("ok"));
}

#[tokio::test(flavor = "multi_thread")]
async fn import_is_for_the_owner_and_their_own_key() {
    let w = world();
    let theirs = generated(&w.member.keys, 3, &TINY).0.zip();
    let r = import(&w.ts, &w.owner, &theirs, "").await;
    assert_eq!((r.code(), r.json["error"].clone()), (400, json!("this export belongs to a different Nostr key")), "[N7] another person's export");
    // Only the household's owner; to anyone else there is nothing here.
    for who in [&w.member, &w.reader, &w.stranger] {
        let zip = generated(&who.keys, 3, &TINY).0.zip();
        assert_eq!(import(&w.ts, who, &zip, "").await.code(), 404);
    }
    assert_eq!(w.ts.count("SELECT count(*) FROM purchases") + w.ts.count("SELECT count(*) FROM import_runs"), 0);
    let r = import(&w.ts, &w.owner, &small(&w).zip(), "?dry_run=maybe").await;
    assert_eq!((r.code(), r.json["error"].clone()), (400, json!("validation error: dry_run")));
    // A run is its own person's.
    let rep = import(&w.ts, &w.owner, &small(&w).zip(), "").await.json;
    let run = base("home", &format!("import/runs/{}", rep["run_id"].as_str().unwrap()));
    assert_eq!((w.ts.get(&run, b(&w.owner)).await.code(), w.ts.get(&run, b(&w.member)).await.code()), (200, 404), "[B2]");
    let missing = w.ts.get(&base("home", &format!("import/runs/{}", homebrew_server::util::new_id())), b(&w.member)).await;
    assert_eq!(text(&w.ts.get(&run, b(&w.member)).await), text(&missing), "[B1]");
    assert_eq!(get(&w.ts, b(&w.member), "home", "import/runs").await, json!({"runs": []}), "[B2]");
}

/// (entry, field or reason) of each problem.
fn found(rep: &Value) -> Vec<(String, String)> {
    let p = rep["needs_look"]["problems"].as_array().unwrap();
    p.iter().map(|p| (p["entry"].as_str().or(p["part"].as_str()).unwrap().into(), p["field"].as_str().or(p["reason"].as_str()).unwrap().into())).collect()
}
fn pairs(v: &[(&str, &str)]) -> Vec<(String, String)> {
    v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn import_checks_everything_first() {
    let w = world();
    let ts = &w.ts;
    let long = "x".repeat(300);
    let mut z = small(&w);
    z.list("wallets", [r#"{"id":"a","name":" "}"#.to_string(), format!(r#"{{"id":"b","name":"{long}"}}"#), r#"{"id":"c","name":"PRIVATE-NAME"}"#.into(), r#"{"id":"c","name":"Again"}"#.into()]);
    z.list("savings_goals", [r#"{"id":"g","name":"G","scope":"fund","fund_id":"gone","wallet_id":null,"target_unit":"usd","target_value":1}"#]);
    z.list("funds", [r#"{"id":"f","name":"two\u0007bells"}"#]);
    let buy = |id: &str, more: &str| format!(r#"{{"id":"{id}","exchange":"E","purchase_date":"2020-01-01","btc_amount_sats":5,"btc_price_usd":100{more}}}"#);
    z.shards("purchases", [buy("p1", r#","reference_number":12345"#), buy("p2", "").replace("2020-01-01", "2024-02-30"), buy("p3", "").replace("100", "1e20"), buy("p4", "").replace("sats\":5", "sats\":2100000000000001"), buy("p5", "").replace("2020-01-01", "January 5, 2020")]);
    z.list("purchase_groups", Vec::<String>::new());
    let coin = |id: &str, txid: &str, more: &str| format!(r#"{{"id":"{id}","txid":"{txid}","vout":1,"amount_sats":5{more}}}"#);
    let t = "ab".repeat(32);
    z.shards("utxos", [coin("u1", &t, ""), coin("u2", "PRIVATE-TXID", ""), coin("u3", &"cd".repeat(32), r#","fees_sats":-1,"wallet_id":7,"block_height":1.5"#), coin("u4", &"ef".repeat(32), "").replace("vout\":1", "vout\":4294967296"), coin("u5", &t.to_uppercase(), "")]);
    z.shards("spends", Vec::<String>::new());
    z.list("transfers", Vec::<String>::new());
    let before = dump(ts, &[]);
    let r = import(ts, &w.owner, &z.zip(), "").await;
    assert_eq!((r.code(), r.json["status"].clone()), (200, json!("refused")));
    let mut have = found(&r.json);
    have.sort();
    // Entries are dealt over four shards, so the fifth of a list comes second.
    let mut want = pairs(&[
        ("wallets #1", "name"), ("wallets #2", "name"), ("wallets #4", "repeated_id"), ("funds #1", "name"), ("savings_goals #1", "fund_id"),
        ("purchases #1", "reference_number"), ("purchases #3", "purchase_date"), ("purchases #4", "btc_price_usd"), ("purchases #5", "btc_amount_sats"), ("purchases #2", "purchase_date"),
        ("utxos #2", "same_outpoint"), ("utxos #3", "txid"), ("utxos #4", "fees_sats"), ("utxos #4", "wallet_id"), ("utxos #4", "block_height"), ("utxos #5", "vout"),
    ]);
    want.sort();
    assert_eq!(have, want, "[N7] every one of them is named");
    let text = r.json["needs_look"].to_string();
    assert!(!text.contains("PRIVATE") && !text.contains(&t), "[B11] the lists hold content");
    assert_eq!(dump(ts, &[]), before);
    assert!(r.json["types"]["wallets"]["outcomes"]["held_back"] == 4 && r.json["rows"].as_object().unwrap().values().all(|n| n == 0));
    assert_eq!((ts.count("SELECT count(*) FROM import_runs WHERE status = 'refused'"), ts.count("SELECT count(*) FROM import_items")), (1, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn import_stops_on_missing_shard() {
    let w = world();
    let mut z = small(&w);
    let (gone, broken) = ("io.nomoxcel.utxo.spends.s.1", "io.nomoxcel.utxo.funds");
    z.recs.retain(|r| r.d() != gone);
    z.failed("funds", Part::Whole);
    z.failed("tax_profile", Part::Whole);
    let bytes = z.zip();
    let r = import(&w.ts, &w.owner, &bytes, "").await.json;
    let mut have = found(&r);
    have.sort();
    let profile = "io.nomoxcel.utxo.tax_profile";
    // The goals and coins that name a fund say so apart; only the parts stop the run.
    assert_eq!((r["status"].clone(), have), (json!("refused"), pairs(&[(broken, "missing_part"), (gone, "missing_part"), (profile, "missing_part")])), "[N7]");
    // One of them accepted isn't all of them.
    let r = import(&w.ts, &w.owner, &bytes, &format!("?accept_missing={gone}&accept_missing={profile}")).await.json;
    assert_eq!(found(&r), pairs(&[(broken, "missing_part")]));
    assert_eq!(tally(&w.ts).iter().map(|t| t.0).sum::<i64>(), 0);
    let r = import(&w.ts, &w.owner, &bytes, &format!("?accept_missing={gone}&accept_missing={profile}&accept_missing={broken}")).await.json;
    assert_eq!((r["status"].clone(), r["needs_look"]["accepted_missing"].as_array().unwrap().len(), r["export_complete"].clone()), (json!("ok"), 3, json!(false)), "{}", r["needs_look"]["problems"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn import_stops_on_unfinished_operation() {
    let w = world();
    for (ty, status) in [("spends", "intent"), ("transfers", "intent"), ("transfers", "reversing")] {
        let mut z = small(&w);
        let r = z.recs.iter_mut().find(|r| r.ty == ty && !r.entries.is_empty()).unwrap();
        let (part, mut all) = (r.part, r.entries.clone());
        all[0] = all[0].replacen("\"status\":\"committed\"", &format!("\"status\":\"{status}\""), 1);
        if part == Part::Whole { z.list(ty, all); } else { z.shard(ty, 0, all); }
        let r = import(&w.ts, &w.owner, &z.zip(), "").await.json;
        assert_eq!((r["status"].clone(), found(&r)), (json!("refused"), vec![(format!("{ty} #1"), "unfinished_operation".to_string())]), "[N7] {ty} {status}");
    }
    assert_eq!(tally(&w.ts).iter().map(|t| t.0).sum::<i64>(), 0);
}

/// A private key anywhere in the export stops it, also where the app doesn't show it (N11).
#[tokio::test(flavor = "multi_thread")]
async fn import_refuses_private_keys() {
    let w = world();
    let key = nostr::nips::nip19::ToBech32::to_bech32(w.owner.keys.secret_key()).unwrap();
    for (ty, entry) in [
        ("funds", format!(r#"{{"id":"f","name":"F","deep":[{{"x":"mine: {key}"}}]}}"#)),
        ("funds", format!(r#"{{"broken":"{key}"}}"#)),
        ("transfers", format!(r#"{{"broken":"{key}"}}"#)),
    ] {
        let mut z = ExportZipBuilder::new(&w.owner.keys);
        z.list(ty, [entry]);
        let r = import(&w.ts, &w.owner, &z.zip(), "").await.json;
        assert_eq!((r["status"].clone(), found(&r)), (json!("refused"), vec![(format!("{ty} #1"), "looks_like_a_private_key".to_string())]), "[N11]");
        assert!(!r.to_string().contains(&key));
    }
    let mut z = ExportZipBuilder::new(&w.owner.keys);
    z.single("later_type", format!(r#"{{"k":"{key}"}}"#));
    assert_eq!(import(&w.ts, &w.owner, &z.zip(), "").await.json["status"], json!("refused"), "[N11]");
    assert_eq!(w.ts.count(&format!("SELECT count(*) FROM import_runs WHERE report_json LIKE '%{key}%'")), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_tax_profile_is_named_not_overwritten() {
    let w = world();
    made(&w.ts, b(&w.owner), "home", "tax-profiles", body_for("tax_profile", 1).unwrap()).await;
    let r = import(&w.ts, &w.owner, &small(&w).zip(), "").await.json;
    assert_eq!((r["status"].clone(), found(&r)), (json!("refused"), pairs(&[("tax_profile", "already_exists")])));
}

/// [B5] A database failure at any row write leaves nothing.
#[tokio::test(flavor = "multi_thread")]
async fn import_failure_leaves_nothing() {
    let w = world();
    let ts = &w.ts;
    let mut z = generated(&w.owner.keys, 5, &Size { coins: 4, sales: 1, transfers: 1 }).0;
    odd(&mut z);
    let bytes = z.zip();
    ts.sql(|c| {
        c.execute_batch("CREATE TABLE _inject (armed INTEGER NOT NULL, n INTEGER NOT NULL); INSERT INTO _inject VALUES (0, 0);").unwrap();
        let names: Vec<String> = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_inject', 'auth_tokens', 'schema_migrations', 'import_runs')").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        for t in names {
            for op in ["INSERT", "UPDATE", "DELETE"] {
                c.execute_batch(&format!("CREATE TRIGGER inj_{t}_{op} AFTER {op} ON {t} WHEN (SELECT armed FROM _inject) = 1 BEGIN UPDATE _inject SET n = n - 1; SELECT RAISE(ABORT, 'injected failure') WHERE (SELECT n FROM _inject) = 0; END;")).unwrap();
            }
        }
    });
    let everything = || (dump(ts, &[]), ts.count("SELECT count(*) FROM import_items"), ts.count("SELECT coalesce(max(change_seq), 0) FROM purchases"));
    let before = everything();
    let mut k = 0;
    loop {
        k += 1;
        ts.sql(|c| c.execute("UPDATE _inject SET armed = 1, n = ?1", [k]).unwrap());
        let r = import(ts, &w.owner, &bytes, "").await;
        ts.sql(|c| c.execute("UPDATE _inject SET armed = 0", []).unwrap());
        if r.code() == 200 {
            assert_eq!(r.json["status"], json!("ok"));
            break;
        }
        assert_eq!(r.json, json!({"error": "internal error"}), "[B5] write {k}");
        assert_eq!(everything(), before, "[B5] failing write {k} left something");
    }
    assert!(k > 100, "[B19] only {k} writes failed in turn");
    assert_eq!(ts.count("SELECT count(*) FROM import_runs WHERE status = 'failed'"), k - 1);
    println!("[B5] {} failures injected into an import", k - 1);
}

/// [N10] What the old app wrote is put there by the importer alone, and says so.
#[tokio::test(flavor = "multi_thread")]
async fn imported_rows_say_where_they_came_from() {
    let w = world();
    import(&w.ts, &w.owner, &small(&w).zip(), "").await;
    for (t, _) in TYPES {
        let all = w.ts.count(&format!("SELECT count(*) FROM {}", table(t)));
        let signed = w.ts.count(&format!("SELECT count(*) FROM {} WHERE created_by = 'importer:nostr' AND version = 1 AND external_id LIKE 'nostr:%' AND owner_user_id = '{}' AND visibility = '{}'", table(t), w.owner.id, if *t == "tax_profile" { "private" } else { "household" }));
        assert!(all > 0 && all == signed, "[B4] {t}: {signed} of {all}");
    }
}

/// [B3] Someone else's record with the same outside id is theirs: the import neither takes it nor
/// trips over it.
#[tokio::test(flavor = "multi_thread")]
async fn import_leaves_other_peoples_records_alone() {
    let w = world();
    let theirs = made(&w.ts, b(&w.member), "home", "wallets", json!({"name": "Theirs", "external_id": "nostr:wallets:w-0", "visibility": "private"})).await;
    let rep = import(&w.ts, &w.owner, &small(&w).zip(), "").await.json;
    assert_eq!((rep["status"].clone(), rep["rows"]["wallets"].clone()), (json!("ok"), json!(5)));
    assert_eq!(get(&w.ts, b(&w.member), "home", &format!("wallets/{}", id(&theirs))).await, theirs, "[B3]");
}

/// `--accept-missing` may be said more than once, and `--dry-run` takes no value.
#[test]
fn command_line() {
    let of = |s: &str| nomoxcel::import::arguments(s.split(' ').map(str::to_string).collect()).join(" ");
    assert_eq!(of("import --zip x --dry-run"), "import --zip x --dry-run=true");
    assert_eq!(of("import --accept-missing a --zip x --accept-missing=b"), "import --zip x --accept-missing=a,b");
}

/// The command does what the route does.
#[tokio::test(flavor = "multi_thread")]
async fn import_from_the_command_line() {
    let w = world();
    let mut z = small(&w);
    z.recs.retain(|r| r.d() != "io.nomoxcel.utxo.spends.s.3");
    let (_, _, dir) = w.ts.stop();
    let zip = dir.path().join("made-up.zip");
    std::fs::write(&zip, z.zip()).unwrap();
    let run = |more: &[&str]| {
        let out = std::process::Command::new(env!("CARGO_BIN_EXE_nomoxcel"))
            .args(["import", "--data", dir.path().to_str().unwrap(), "--household", "home", "--user", "olive", "--zip", zip.to_str().unwrap()])
            .args(more)
            .output()
            .unwrap();
        (out.status.success(), String::from_utf8(out.stdout).unwrap(), String::from_utf8(out.stderr).unwrap())
    };
    let (ok, out, err) = run(&[]);
    assert!(!ok && out.contains("missing_part") && err.contains("nothing was imported"), "{out}{err}");
    let accept = ["--accept-missing", "io.nomoxcel.utxo.spends.s.3"];
    let (ok, out, err) = run(&[&accept[..], &["--dry-run"]].concat());
    assert!(ok, "{err}");
    let rep: Value = serde_json::from_str(&out).unwrap();
    assert_eq!((rep["status"].clone(), rep["dry_run"].clone()), (json!("ok"), json!(true)));
    let c = rusqlite::Connection::open(dir.path().join("nomoxcel.db")).unwrap();
    let count = || c.query_row("SELECT count(*) FROM purchases", [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count(), 0);
    let (ok, _, err) = run(&accept);
    assert!(ok && count() > 0, "{err}");
}

/// Dates people typed the ways the current app's own forms take them (`normalizePurchaseDateInput`).
/// Any other way is refused, and the report shows how it was written without saying what it was.
#[tokio::test(flavor = "multi_thread")]
async fn import_reads_dates_as_the_app_does() {
    let w = world();
    let ts = &w.ts;
    let coins = |dates: &[&str]| {
        let mut z = small(&w);
        z.recs.retain(|r| !["utxos", "spends", "transfers"].contains(&r.ty.as_str()));
        z.list("utxos", dates.iter().enumerate().map(|(i, d)| format!(r#"{{"id":"u{i}","txid":"{:064x}","vout":0,"amount_sats":5,"cost_basis_usd":100,"received_at":"{d}"}}"#, i + 1)));
        z
    };
    let r = import(ts, &w.owner, &coins(&["2024/1/5", "5/27/2024", "Jan 5, 2024", "2024/02/30", "2024/01/05 private"]).zip(), "").await;
    assert_eq!(r.json["status"], "refused");
    let shapes: Vec<_> = r.json["needs_look"]["problems"].as_array().unwrap().iter().map(|p| (p["entry"].as_str().unwrap(), p["field"].as_str().unwrap(), p["written_as"].as_str().unwrap())).collect();
    assert_eq!(shapes, [("utxos #2", "received_at", "9/99/9999"), ("utxos #3", "received_at", "aaa 9, 9999"), ("utxos #4", "received_at", "9999/99/99"), ("utxos #5", "received_at", "9999/99/99 aaaaaaa")]);

    let good = ["2024/01/05", "2024/1/5", "2024-1-5", " 2024/01/05 ", "2024-01-05", "2024-01-05T00:00:00Z"];
    let r = import(ts, &w.owner, &coins(&good).zip(), "").await;
    assert_eq!((&r.json["status"], &r.json["totals"]["status"], &r.json["needs_look"]["kept_times"]), (&json!("ok"), &json!("agree"), &json!([])), "{}", r.json);
    assert_eq!(ts.count("SELECT count(*) FROM utxos WHERE received_date = '2024-01-05'"), good.len() as i64);
    // What was typed is kept beside it.
    assert_eq!(ts.count("SELECT count(*) FROM utxos WHERE extensions_json LIKE '%2024/1/5%'"), 1);
}
