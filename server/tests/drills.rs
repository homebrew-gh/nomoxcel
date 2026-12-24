//! [B17] A backup restores, run against the real `nomoxcel` binary. Slow:
//! `cargo test --release --features drills --test drills`. [B18] Kill -9 never corrupts.

#[cfg(feature = "drills")]
mod common;

#[cfg(feature = "drills")]
mod process {
    pub use crate::common::*;
    pub use homebrew_server::testkit::TempDir;
    pub use std::collections::{BTreeMap, BTreeSet};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    pub const BIN: &str = env!("CARGO_BIN_EXE_nomoxcel");

    pub fn cli(args: &[&str], stdin: Option<&str>) -> (bool, String) {
        let mut c = Command::new(BIN);
        c.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).env_remove("NOMOXCEL_DATA");
        let mut child = c.spawn().expect("run nomoxcel");
        if let Some(s) = stdin {
            use std::io::Write;
            child.stdin.take().unwrap().write_all(s.as_bytes()).unwrap();
        }
        drop(child.stdin.take());
        let out = child.wait_with_output().unwrap();
        (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
    }

    pub struct Http {
        pub port: u16,
    }

    impl Http {
        pub async fn req(&self, method: &str, path: &str, bearer: Option<&str>, body: Option<&Value>) -> Result<(u16, Value), String> {
            let b = body.map(|b| b.to_string()).unwrap_or_default();
            self.send(method, path, bearer, body.map(|_| ("application/json", b.as_bytes()))).await
        }

        pub async fn import(&self, sess: &str, slug: &str, zip: &[u8]) -> Result<(u16, Value), String> {
            self.send("POST", &format!("/api/v1/households/{slug}/import/export-zip"), Some(sess), Some(("application/zip", zip))).await
        }

        async fn send(&self, method: &str, path: &str, bearer: Option<&str>, body: Option<(&str, &[u8])>) -> Result<(u16, Value), String> {
            let mut s = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect(("127.0.0.1", self.port))).await.map_err(|_| "timeout")?.map_err(|e| e.to_string())?;
            let len = body.map(|b| b.1.len()).unwrap_or(0);
            let mut head = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\nContent-Length: {len}\r\n", self.port);
            if let Some((ct, _)) = body {
                head.push_str(&format!("Content-Type: {ct}\r\nOrigin: http://127.0.0.1:{}\r\n", self.port));
            }
            if let Some(t) = bearer {
                head.push_str(&format!("Authorization: Bearer {t}\r\n"));
            }
            head.push_str("\r\n");
            s.write_all(head.as_bytes()).await.map_err(|e| e.to_string())?;
            if let Some((_, b)) = body {
                s.write_all(b).await.map_err(|e| e.to_string())?;
            }
            let mut out = vec![];
            tokio::time::timeout(Duration::from_secs(10), s.read_to_end(&mut out)).await.map_err(|_| "timeout")?.map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&out).to_string();
            let code: u16 = text.split_whitespace().nth(1).and_then(|c| c.parse().ok()).ok_or("no status")?;
            let (headers, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
            let body = if headers.to_ascii_lowercase().contains("transfer-encoding: chunked") { dechunk(body) } else { body.to_string() };
            Ok((code, serde_json::from_str(&body).unwrap_or(Value::Null)))
        }
    }

    fn dechunk(s: &str) -> String {
        let mut out = String::new();
        let mut rest = s;
        while let Some((len, after)) = rest.split_once("\r\n") {
            let n = usize::from_str_radix(len.trim(), 16).unwrap_or(0);
            if n == 0 || after.len() < n {
                break;
            }
            out.push_str(&after[..n]);
            rest = after[n..].trim_start_matches("\r\n");
        }
        out
    }

    /// A running server, killed when dropped (so a failing drill leaves no process behind).
    pub struct Proc(pub std::process::Child);

    impl Drop for Proc {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    pub async fn serve(data: &str) -> (Proc, Http) {
        for _ in 0..5 {
            let port = free_port();
            let child = Command::new(BIN)
                .args(["serve", "--data", data, "--listen", &format!("127.0.0.1:{port}"), "--public-url", &format!("http://127.0.0.1:{port}")])
                .env("RUST_LOG", "error")
                .env("NOMOXCEL_BTC_PRICE", "off")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let h = Http { port };
            let t0 = Instant::now();
            while t0.elapsed() < Duration::from_secs(20) {
                if let Ok((200, _)) = h.req("GET", "/api/v1/health", None, None).await {
                    return (Proc(child), h);
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
        }
        panic!("the server never came up");
    }

    /// SIGKILL, and wait for it to be gone.
    pub fn stop(c: Proc) {
        drop(c);
    }

    /// (data dir, an api key with read+draft+write, a session for what only a person may do).
    pub async fn bootstrapped() -> (TempDir, String, String) {
        let tmp = TempDir::new("drill");
        let d = tmp.path().to_str().unwrap().to_string();
        let (ok, out) = cli(&["bootstrap", "--data", &d, "--username", "olive", "--password-stdin", "--household", "home"], Some("a long password\n"));
        assert!(ok, "{out}");
        let (child, h) = serve(&d).await;
        let (code, v) = h.req("POST", "/api/v1/auth/login", None, Some(&json!({"username": "olive", "password": "a long password", "bearer": true}))).await.unwrap();
        assert_eq!(code, 200, "{v}");
        let sess = v["token"].as_str().unwrap().to_string();
        let (code, v) = h.req("POST", "/api/v1/auth/tokens", Some(&sess), Some(&json!({"kind": "api", "label": "drill", "scopes": ["read", "draft", "write"], "allowed_visibilities": ["private", "household"]}))).await.unwrap();
        assert_eq!(code, 201, "{v}");
        let tok = v["token"].as_str().unwrap().to_string();
        stop(child);
        (tmp, tok, sess)
    }

    /// Every live record of one type, by id.
    pub async fn all(h: &Http, tok: &str, plural: &str) -> BTreeMap<String, Value> {
        let mut out = BTreeMap::new();
        let mut cursor: Option<String> = None;
        let key = plural.replace('-', "_");
        loop {
            let mut p = format!("/api/v1/households/home/{plural}?limit=200&include_archived=true");
            if let Some(c) = &cursor {
                p.push_str(&format!("&cursor={c}"));
            }
            let (code, v) = h.req("GET", &p, Some(tok), None).await.unwrap();
            assert_eq!(code, 200, "{plural}: {v}");
            for n in v[&key].as_array().unwrap_or_else(|| panic!("{plural}: {v}")) {
                out.insert(n["id"].as_str().unwrap().to_string(), n.clone());
            }
            match v["next_cursor"].as_str() {
                Some(c) => cursor = Some(c.to_string()),
                None => return out,
            }
        }
    }

    /// Every type's listing.
    pub async fn everything(h: &Http, tok: &str) -> BTreeMap<String, BTreeMap<String, Value>> {
        let mut out = BTreeMap::new();
        for (_, pl) in TYPES {
            out.insert(pl.to_string(), all(h, tok, pl).await);
        }
        out
    }

    pub fn check(d: &str) {
        let (ok, out) = cli(&["check", "--data", d], None);
        assert!(ok, "check failed: {out}");
    }
}

#[cfg(feature = "drills")]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn drill_restore() {
    use process::*;
    let (tmp, tok, sess) = bootstrapped().await;
    let d = tmp.path().to_str().unwrap().to_string();
    let (child, h) = serve(&d).await;
    let post = |tail: String, body: Value| {
        let (h, tok) = (&h, &tok);
        async move {
            let (code, v) = h.req("POST", &base("home", &tail), Some(tok), Some(&body)).await.unwrap();
            assert!(code == 200 || code == 201, "{tail}: {code} {v}");
            v
        }
    };
    let mut coins = vec![];
    for n in 0..12u64 {
        let vis = if n % 3 == 0 { "private" } else { "household" };
        let w = id(&post("wallets".into(), json!({"name": format!("W{n}"), "visibility": vis})).await);
        post("funds".into(), json!({"name": format!("F{n}"), "visibility": vis})).await;
        post("savings-goals".into(), json!({"name": "G", "scope": "wallet", "wallet_id": w, "target_unit": "btc", "target_value": "2", "visibility": vis})).await;
        let mut made = vec![];
        for k in 0..4 {
            let p = post("purchases".into(), json!({"exchange": "E", "purchase_date": "2020-01-02", "amount_sats": 100_000 + k, "price_usd_per_btc": "9999.99", "visibility": vis})).await;
            made.push(post("utxos/assign".into(), json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 90_000}], "fees_sats": 9, "wallet_id": w})).await);
        }
        let s = post("spends".into(), sale(&made[0], 5000 + n)).await;
        post("spends".into(), sale(&made[1], 89_991)).await;
        let t = post("transfers".into(), json!({"inputs": [input(&made[2])], "destination": {"wallet_id": w, "amount_sats": 1000}, "network_fees_sats": 7, "transfer_date": "2024-01-01"})).await;
        if n % 4 == 1 {
            post(format!("spends/{}/undo", id(&s)), json!({})).await;
            post(format!("transfers/{}/undo", id(&t)), json!({})).await;
        }
        coins.push(made.remove(3));
    }
    post("tax-profiles".into(), body_for("tax_profile", 1).unwrap()).await;
    let before = everything(&h, &tok).await;
    let count: usize = before.values().map(|v| v.len()).sum();
    let figures = h.req("GET", &base("home", "portfolio"), Some(&tok), None).await.unwrap();
    assert_eq!(figures.0, 200);
    let old_cursor = h.req("GET", &base("home", "changes?limit=500"), Some(&tok), None).await.unwrap().1["next_cursor"].as_str().unwrap().to_string();
    stop(child);
    let (ok, out) = cli(&["backup", "--data", &d], None);
    assert!(ok, "{out}");
    let backup = out.lines().find(|l| l.ends_with(".db")).expect("backup path").trim().to_string();
    // Keep writing after the backup.
    let (child, h) = serve(&d).await;
    for c in &coins {
        let (code, v) = h.req("POST", &base("home", "spends"), Some(&tok), Some(&sale(c, 500))).await.unwrap();
        assert_eq!(code, 201, "{v}");
    }
    let goal = before["savings-goals"].keys().next().unwrap();
    assert_eq!(h.req("DELETE", &base("home", &format!("savings-goals/{goal}?hard=true")), Some(&sess), None).await.unwrap().0, 204);
    assert_ne!(h.req("GET", &base("home", "portfolio"), Some(&tok), None).await.unwrap(), figures);
    stop(child);
    let (ok, out) = cli(&["restore", "--data", &d, "--from", &backup], None);
    assert!(ok, "{out}");
    check(&d);
    let (child, h) = serve(&d).await;
    let after = everything(&h, &tok).await;
    for (pl, recs) in &before {
        assert_eq!(after[pl], *recs, "[B17] the restored {pl} differ from the backed-up ones");
    }
    assert_eq!(h.req("GET", &base("home", "portfolio"), Some(&tok), None).await.unwrap(), figures, "[B17] the Summary differs after a restore");
    let old = h.req("GET", &base("home", &format!("changes?cursor={old_cursor}")), Some(&tok), None).await.unwrap();
    assert_eq!(old, (410, json!({"error": "resync"})), "[B17] an old cursor continued after a restore");
    // A fresh sync matches the listing.
    let mut synced: BTreeSet<String> = BTreeSet::new();
    let mut cursor = String::new();
    loop {
        let page = h.req("GET", &base("home", &format!("changes?limit=500{cursor}")), Some(&tok), None).await.unwrap().1;
        synced.extend(page["changed"].as_array().unwrap().iter().filter(|c| c["deleted"] == false).map(|c| c["ref"].as_str().unwrap().to_string()));
        cursor = format!("&cursor={}", page["next_cursor"].as_str().unwrap());
        if page["more"] != json!(true) {
            break;
        }
    }
    let listed: BTreeSet<String> = after.values().flat_map(|recs| recs.values().map(|r| r["ref"].as_str().unwrap().to_string())).collect();
    assert_eq!(synced, listed, "[B17] a fresh sync differs from the listing");
    stop(child);
    println!("[B17] {count} records restored");
    assert!(count >= 300, "[B19] only {count} records before the backup");
}

/// Kill -9 in the middle of assigning, selling, moving, undoing and importing, 200 times: what was
/// acknowledged is there, an import is there whole or not at all, and every rule of the data holds.
#[cfg(feature = "drills")]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn drill_kill_loop() {
    use common::export::{generated, Size};
    use process::*;
    use std::sync::{Arc, Mutex};
    const KILLS: usize = 200;
    let (tmp, tok, sess) = bootstrapped().await;
    let d = tmp.path().to_str().unwrap().to_string();
    let open = || rusqlite::Connection::open(tmp.path().join("nomoxcel.db")).unwrap();
    let keys = nostr::Keys::generate();
    let (z, want) = generated(&keys, 7, &Size { coins: 25, sales: 8, transfers: 5 });
    let (zip, whole_rows) = (z.zip(), want.rows.values().sum::<usize>());
    open().execute("INSERT INTO user_nostr_keys (pubkey, user_id, label, added_utc) SELECT ?1, id, 'drill', '2024-01-01T00:00:00Z' FROM users", [keys.public_key().to_hex()]).unwrap();
    let mut acked: BTreeMap<String, &'static str> = BTreeMap::new(); // id -> what must be true of it
    let (mut whole, mut none, mut answered, mut writes) = (0, 0, 0, 0);
    for k in 0..KILLS {
        let (child, h) = serve(&d).await;
        let h = Arc::new(h);
        // Each round imports into a household of its own, so that every import is a first one.
        let slug = format!("r{k}");
        let (code, v) = h.req("POST", "/api/v1/households", Some(&sess), Some(&json!({"title": slug, "slug": slug}))).await.unwrap();
        assert_eq!(code, 201, "{v}");
        let got: Arc<Mutex<Vec<(String, &'static str)>>> = Default::default();
        let mut tasks = vec![];
        for who in 0..2 {
            let (h, tok, got) = (h.clone(), tok.clone(), got.clone());
            tasks.push(tokio::spawn(async move {
                let post = |tail: String, body: Value| {
                    let (h, tok) = (h.clone(), tok.clone());
                    async move { h.req("POST", &base("home", &tail), Some(&tok), Some(&body)).await }
                };
                let say = |id: &str, what| got.lock().unwrap().push((id.to_string(), what));
                let Ok((201, w)) = post("wallets".into(), json!({"name": format!("K{k}-{who}")})).await else { return };
                for i in 0.. {
                    let Ok((201, p)) = post("purchases".into(), json!({"exchange": "E", "purchase_date": "2020-01-02", "amount_sats": 100_000, "price_usd_per_btc": "9999.99"})).await else { return };
                    say(&id(&p), "live");
                    let Ok((201, c)) = post("utxos/assign".into(), json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 90_000}], "fees_sats": 9, "wallet_id": w["id"]})).await else { return };
                    say(&id(&c), "held");
                    // The kill may come after a write and before its answer: until the next answer
                    // nothing is claimed of the coin.
                    say(&id(&c), "any");
                    if i % 2 == 0 {
                        let Ok((201, s)) = post("spends".into(), sale(&c, 5000 + i)).await else { return };
                        say(&id(&s), "live");
                        if i % 4 == 0 {
                            say(&id(&s), "any");
                            let Ok((200, _)) = post(format!("spends/{}/undo", id(&s)), json!({})).await else { return };
                            say(&id(&s), "gone");
                        }
                    } else {
                        let Ok((201, t)) = post("transfers".into(), json!({"inputs": [input(&c)], "destination": {"wallet_id": w["id"], "amount_sats": 1000}, "network_fees_sats": 7, "transfer_date": "2024-01-01"})).await else { return };
                        say(&id(&c), "moved");
                        say(&id(&t), "live");
                        if i % 4 == 1 {
                            say(&id(&t), "any");
                            say(&id(&c), "any");
                            let Ok((200, _)) = post(format!("transfers/{}/undo", id(&t)), json!({})).await else { return };
                            say(&id(&t), "gone");
                            say(&id(&c), "held");
                        }
                    }
                }
            }));
        }
        let importing = {
            let (h, sess, slug, zip) = (h.clone(), sess.clone(), slug.clone(), zip.clone());
            tokio::spawn(async move { h.import(&sess, &slug, &zip).await })
        };
        tokio::time::sleep(std::time::Duration::from_millis(15 + (k as u64 * 37) % 260)).await;
        stop(child);
        for t in tasks {
            let _ = t.await;
        }
        let said = importing.await.unwrap();
        writes += got.lock().unwrap().iter().filter(|(_, w)| *w != "any").count();
        acked.extend(got.lock().unwrap().drain(..));
        // What is on disk now.
        let c = open();
        assert_eq!(c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok", "[B18] kill {k}");
        assert!(!c.prepare("PRAGMA foreign_key_check").unwrap().exists([]).unwrap(), "[B18] kill {k}: a broken reference");
        for (id, what) in acked.iter().filter(|(_, w)| **w != "any") {
            let sql = match *what {
                "live" | "gone" => "SELECT (SELECT deleted_utc IS NULL FROM purchases WHERE id = ?1 UNION ALL SELECT deleted_utc IS NULL FROM spends WHERE id = ?1 UNION ALL SELECT deleted_utc IS NULL FROM transfers WHERE id = ?1)",
                _ => "SELECT (SELECT status FROM utxos WHERE id = ?1 AND deleted_utc IS NULL)",
            };
            let now: rusqlite::types::Value = c.prepare_cached(sql).unwrap().query_row([id], |r| r.get(0)).unwrap();
            let right = match *what {
                "live" => now == 1.into(),
                "gone" => now == 0.into(),
                status => now == status.to_string().into(),
            };
            assert!(right, "[B18] kill {k} lost an acknowledged write: {id} should be {what}, is {now:?}");
        }
        let rows: usize = TYPES.iter().map(|(t, _)| c.query_row(&format!("SELECT count(*) FROM {} WHERE household_id = (SELECT id FROM households WHERE slug = ?1)", table(t)), [&slug], |r| r.get::<_, usize>(0)).unwrap()).sum();
        let of = |sql: &str| c.query_row(&format!("SELECT count(*) FROM {sql} household_id = (SELECT id FROM households WHERE slug = ?1)"), [&slug], |r| r.get::<_, usize>(0)).unwrap();
        let (items, runs) = (of("import_items WHERE"), of("import_runs WHERE status = 'ok' AND"));
        assert!((rows, runs) == (0, 0) && items == 0 || (rows, runs) == (whole_rows, 1) && items > 0, "[B18] kill {k} left half an import: {items} items, {rows} rows of {whole_rows}, {runs} runs");
        if let Ok((code, rep)) = said {
            assert!(code == 200 && runs == 1, "[B18] kill {k}: an acknowledged import is missing: {code} {rep}");
            answered += 1;
        }
        if runs == 1 { whole += 1 } else { none += 1 }
        drop(c);
        // N3 to N5 over the whole database.
        check(&d);
    }
    println!("[B18] {KILLS} kills, {writes} acknowledged writes, imports: {whole} whole ({answered} answered), {none} not at all");
    assert!(writes > KILLS && whole >= 20 && none >= 20, "[B19] the kills missed the work: {writes} writes, {whole} whole, {none} none");
}
