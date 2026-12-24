//! [B5] Every write path writes all of it or nothing, including when the database fails after any
//! one of its row writes.

mod common;
use common::*;

/// Tables a request's own transaction never writes: sign-in bookkeeping, done outside it.
const NOT_SNAPSHOT: &[&str] = &["auth_challenges", "auth_tokens", "device_pairings", "trusted_devices", "email_sends", "schema_migrations", "_inject"];

fn tables(ts: &TestServer) -> Vec<String> {
    ts.sql(|c| {
        c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    })
    .into_iter()
    .filter(|t| !NOT_SNAPSHOT.contains(&t.as_str()))
    .collect()
}

fn snapshot(ts: &TestServer, tables: &[String]) -> String {
    ts.sql(|c| {
        let mut out = vec![];
        for t in tables {
            let mut st = c.prepare(&format!("SELECT * FROM {t} ORDER BY rowid")).unwrap();
            let cols = st.column_count();
            let rows: Vec<String> = st
                .query_map([], |r| Ok((0..cols).map(|k| format!("{:?}", r.get_ref(k).unwrap())).collect::<Vec<_>>().join("|")))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            out.push(format!("{t}:\n{}", rows.join("\n")));
        }
        out.join("\n--\n")
    })
}

/// A trigger on every insert, update and delete of every snapshot table. While armed, each row
/// write counts `n` down, and the write that takes it to zero aborts the statement.
fn install_injection(ts: &TestServer, tables: &[String]) {
    ts.sql(|c| {
        c.execute_batch("CREATE TABLE _inject (armed INTEGER NOT NULL, n INTEGER NOT NULL); INSERT INTO _inject VALUES (0, 0);").unwrap();
        for t in tables {
            for op in ["INSERT", "UPDATE", "DELETE"] {
                c.execute_batch(&format!(
                    "CREATE TRIGGER inj_{t}_{op} AFTER {op} ON {t} WHEN (SELECT armed FROM _inject) = 1 BEGIN
                       UPDATE _inject SET n = n - 1;
                       SELECT RAISE(ABORT, 'injected failure') WHERE (SELECT n FROM _inject) <= 0;
                     END;"
                ))
                .unwrap();
            }
        }
    });
}

fn arm(ts: &TestServer, n: i64) {
    ts.sql(|c| c.execute("UPDATE _inject SET armed = 1, n = ?1", [n]).unwrap());
}

/// Disarm; returns how many row writes were counted while armed.
fn disarm(ts: &TestServer, from: i64) -> i64 {
    ts.sql(|c| {
        let n: i64 = c.query_row("SELECT n FROM _inject", [], |r| r.get(0)).unwrap();
        c.execute("UPDATE _inject SET armed = 0, n = 0", []).unwrap();
        from - n
    })
}

type Req = (&'static str, String, Option<Value>);

/// Every write path: (its name, the route it goes through).
fn paths() -> Vec<(String, String)> {
    let mut v = vec![];
    let home = "/api/v1/households/{slug}";
    for (t, pl) in TYPES {
        let one = format!("{home}/{pl}/{{id}}");
        if body_for(t, 0).is_some() {
            v.push((format!("create {t}"), format!("POST {home}/{pl}")));
            if *t != "tax_profile" {
                v.push((format!("approve {t}"), format!("POST {home}/drafts/{{id}}/done")));
            }
        }
        if edit_for(t).is_some() {
            v.push((format!("edit {t}"), format!("PATCH {one}")));
            v.push((format!("approve-edit {t}"), format!("POST {home}/drafts/{{id}}/done")));
        }
        if ["wallet", "fund", "purchase", "utxo", "savings_goal", "tax_profile"].contains(t) {
            v.push((format!("delete {t}"), format!("DELETE {one}")));
            v.push((format!("hard {t}"), format!("DELETE {one}")));
            v.push((format!("restore {t}"), format!("POST {one}/restore")));
        }
        v.push((format!("link {t}"), format!("POST {one}/links")));
        v.push((format!("unlink {t}"), format!("DELETE {one}/links")));
    }
    for (op, p) in [
        ("assign", "utxos/assign"),
        ("link", "utxos/{id}/link"),
        ("spend", "spends"),
        ("undo_spend", "spends/{id}/undo"),
        ("transfer", "transfers"),
        ("undo_transfer", "transfers/{id}/undo"),
        ("batch", "purchases/batch"),
        ("share", "share"),
        ("unshare", "share"),
        ("price", "purchases/{id}"),
        ("correct", "utxos/{id}/correct-amount"),
        ("split", "utxos/{id}/split"),
        ("put_setup", "wallets/{id}/setup"),
        ("delete_setup", "wallets/{id}/setup"),
    ] {
        let m = match op {
            "price" => "PATCH",
            "put_setup" => "PUT",
            "delete_setup" => "DELETE",
            _ => "POST",
        };
        v.push((format!("op {op}"), format!("{m} {home}/{p}")));
    }
    v
}

/// Make what a path needs, on fresh records, and return its request. Runs disarmed.
async fn prepare(ts: &TestServer, w: &World, name: &str, n: usize) -> Req {
    let me = b(&w.owner);
    let (what, t) = name.split_once(' ').unwrap();
    // Start from no records, so that comparing the whole database stays quick.
    ts.sql(|c| {
        for t in ["drafts", "record_links", "spend_lots", "spend_inputs", "spends", "transfer_inputs", "transfer_outputs", "transfers", "utxos", "allocations", "purchase_groups", "purchases", "savings_goals", "wallets", "funds", "tax_profiles"] {
            c.execute(&format!("DELETE FROM {t}"), []).unwrap();
        }
    });
    if what == "op" {
        if t == "share" || t == "unshare" {
            let vis = if t == "share" { "private" } else { "household" };
            let cold = wallet(ts, me, "home", vis, "Shared").await;
            let c = coin(ts, me, "home", vis, &cold, &[9000, 500], 3).await;
            let s = made(ts, me, "home", "spends", sale(&c, 50)).await;
            let mut ids = vec![json!(cold), c["id"].clone(), s["id"].clone()];
            ids.extend(c["lots"].as_array().unwrap().iter().map(|l| l["purchase_id"].clone()));
            let to = if t == "share" { "household" } else { "private" };
            return ("POST", base("home", "share"), Some(json!({"visibility": to, "ids": ids})));
        }
        if t == "price" {
            let cold = wallet(ts, me, "home", "household", "Cold").await;
            let c = coin(ts, me, "home", "household", &cold, &[9000], 3).await;
            let p = c["lots"][0]["purchase_id"].as_str().unwrap().to_string();
            return ("PATCH", url("home", "purchase", &p), Some(json!({"price_usd_per_btc": "3", "expected_version": version(ts, "purchase", &p)})));
        }
        if t == "correct" {
            let cold = wallet(ts, me, "home", "household", "Cold").await;
            let c = coin(ts, me, "home", "household", &cold, &[9000, 500], 3).await;
            return ("POST", format!("{}/correct-amount", url("home", "utxo", &id(&c))), Some(json!({"amount_sats": 9000, "expected_version": c["version"]})));
        }
        if t == "split" {
            let cold = wallet(ts, me, "home", "household", "Cold").await;
            let c = coin(ts, me, "home", "household", &cold, &[9000, 500], 3).await;
            return ("POST", format!("{}/split", url("home", "utxo", &id(&c))), Some(json!({"parts": [{"amount_sats": 5000}, {"amount_sats": 4400, "address": "bc1qmadeup0address1"}], "expected_version": c["version"]})));
        }
        if t.ends_with("_setup") {
            // A published test key (BIP 84's kind), whose coins nobody holds.
            let key = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
            let one = format!("{}/setup", url("home", "wallet", &wallet(ts, me, "home", "household", "Cold").await));
            let body = json!({"text": key, "current_password": homebrew_server::testkit::PASSWORD});
            // Replacing one, or deleting it.
            assert_eq!(ts.send("PUT", &one, me, Some(&body)).await.code(), 200);
            return if t == "put_setup" { ("PUT", one, Some(body)) } else { ("DELETE", one, None) };
        }
        let (_, p, body) = operations(ts, me, "home").await.into_iter().find(|(o, _, _)| *o == t).unwrap();
        return ("POST", base("home", &p), Some(body));
    }
    let made_all = make_all(ts, me, "home", "household", n).await;
    let t = TYPES.iter().find(|(x, _)| *x == t).unwrap().0;
    let gone = ["delete", "hard", "restore"].contains(&what);
    // A record nothing uses, for deleting; else the one `make_all` made.
    let i = match t {
        "purchase" if gone => id(&buy(ts, me, "home", "household", 7, json!({})).await),
        "wallet" | "fund" if gone => id(&made(ts, me, "home", plural(t), body_for(t, n).unwrap()).await),
        _ => of(&made_all, t),
    };
    let one = url("home", t, &i);
    let goal = format!("nomoxcel:fund:{}", id(&made(ts, me, "home", "funds", json!({"name": "Target", "visibility": "household"})).await));
    let done = |d: Value| ("POST", base("home", &format!("drafts/{}/done", id(&d))), Some(json!({})));
    match what {
        "create" => {
            if t == "tax_profile" {
                // One per person: make room.
                ts.sql(|c| c.execute("DELETE FROM tax_profiles", []).unwrap());
            }
            let mut v = body_for(t, n).unwrap();
            v["unknown"] = json!("kept");
            v["links"] = json!([{"ref": if t == "tax_profile" { "cypherlog:item:1".into() } else { goal }}]);
            ("POST", base("home", plural(t)), Some(v))
        }
        "approve" => done(made(ts, me, "home", "drafts", json!({"record_type": t, "content": body_for(t, n).unwrap()})).await),
        "approve-edit" => done(made(ts, me, "home", "drafts", json!({"record_type": t, "target_id": i, "content": edit_for(t).unwrap()})).await),
        "edit" => {
            let mut v = edit_for(t).unwrap();
            v["expected_version"] = json!(version(ts, t, &i));
            v["links"] = json!([{"ref": goal}]);
            ("PATCH", one, Some(v))
        }
        "delete" => ("DELETE", one, None),
        "hard" => ("DELETE", format!("{one}?hard=true"), None),
        "restore" => {
            assert_eq!(ts.delete(&one, me).await.code(), 204, "prepare {name}");
            ("POST", format!("{one}/restore"), Some(json!({})))
        }
        "link" => ("POST", format!("{one}/links"), Some(json!({"ref": goal}))),
        "unlink" => {
            made(ts, me, "home", &format!("{}/{i}/links", plural(t)), json!({"ref": goal})).await;
            ("DELETE", format!("{one}/links?ref={goal}"), None)
        }
        x => panic!("{x}"),
    }
}

/// Write routes that change no NoMoXcel record, and the import, whose every write is failed in turn
/// by `import_failure_leaves_nothing`. So are those of an approved move, which needs a chain, by
/// `a_move_is_recorded_whole_or_not_at_all`; looking for moves and previewing a setup write nothing,
/// and watching writes only its own findings (`watch_writes_no_records`).
const NOT_RECORD_WRITES: &[&str] = &["import/export-zip", "catch-up", "catch-up/{txid}", "watch", "watch/check", "watch/reviewed", "watch/payments/{txid}/{vout}", "wallets/{id}/setup/preview", "drafts", "drafts/{id}", "files", "members/{user_id}", "invitations", "invitations/{id}", "preferences"];

#[tokio::test]
async fn failure_injection_covers_every_write_path() {
    let w = world();
    let have: std::collections::HashSet<String> = paths().into_iter().map(|(_, r)| r).collect();
    let mut covered = 0;
    for e in &w.ts.routes {
        let Some(rest) = e.path.strip_prefix("/api/v1/households/{slug}/") else { continue };
        if e.method == "GET" || NOT_RECORD_WRITES.contains(&rest) {
            continue;
        }
        let key = format!("{} {}", e.method, e.path);
        assert!(have.contains(&key), "[B5] the failure injection doesn't drive {key}");
        covered += 1;
    }
    assert_eq!(covered, have.len(), "[B5] a path names a route that isn't there");
    assert!(covered >= 60, "[B19] only {covered} write routes are driven");
}

#[tokio::test(flavor = "multi_thread")]
async fn inv_failed_write_leaves_nothing() {
    let w = world();
    let ts = &w.ts;
    let tabs = tables(ts);
    install_injection(ts, &tabs);
    let (mut injected, mut n) = (0, 0);
    let me = b(&w.owner);
    for (name, _) in paths() {
        n += 1;
        let (m, p, body) = prepare(ts, &w, &name, n).await;
        arm(ts, i64::MAX / 2);
        let ok = ts.send(m, &p, me, body.as_ref()).await;
        let k_max = disarm(ts, i64::MAX / 2);
        assert!(ok.code() < 300, "[B5] {name} failed without injection: {} {}", ok.code(), text(&ok));
        assert!(k_max >= 1, "[B19] {name} made no row writes");
        for k in 1..=k_max {
            n += 1;
            let (m, p, body) = prepare(ts, &w, &name, n).await;
            let before = snapshot(ts, &tabs);
            arm(ts, k);
            let r = ts.send(m, &p, me, body.as_ref()).await;
            disarm(ts, k);
            assert!(r.code() >= 400, "[B5] {name} succeeded ({}) although row write {k} of {k_max} failed", r.code());
            assert!(!text(&r).contains("injected") && !text(&r).contains("SQL"), "[B5] {name} leaked the database error: {}", text(&r));
            assert!(snapshot(ts, &tabs) == before, "[B5] {name}: failing row write {k} of {k_max} left a partial write");
            injected += 1;
        }
    }
    println!("[B5] {injected} failures injected over {} write paths", paths().len());
    assert!(injected >= 400, "[B19] only {injected} failures were injected");
}
