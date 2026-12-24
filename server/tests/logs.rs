//! [N11] No log line or error text holds a txid, address, amount, label or key. Alone in its own test
//! binary: it takes the process's log.

mod common;
use common::*;
use std::io::Write;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Sink(Arc<Mutex<Vec<u8>>>);
impl Write for Sink {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

const MARK: &str = "ZZMARKZZ";
/// An amount no other number contains.
const SATS: u64 = 731_946_285;

#[tokio::test(flavor = "multi_thread")]
async fn logs_hold_no_holdings() {
    let sink = Sink::default();
    let out = sink.clone();
    tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(move || out.clone()).init();
    tracing::info!("the log is on");
    // A Mempool to look things up on, which fails every second time.
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mempool = format!("http://{}", l.local_addr().unwrap());
    let n = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let asked = n.clone();
    let answer = move |uri: axum::http::Uri| {
        // For watching: a newest block, and an address whose payments are to be read.
        let good = if uri.path().ends_with("/blocks") { r#"[{"timestamp":4000000000}]"# } else if uri.path().ends_with("address") { "{}" } else { "[]" };
        let odd = asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst) % 2 == 1;
        async move { if odd { (axum::http::StatusCode::BAD_GATEWAY, MARK) } else { (axum::http::StatusCode::OK, good) } }
    };
    tokio::spawn(async move { axum::serve(l, axum::Router::new().fallback(answer)).await });
    let mut cfg = homebrew_server::config::Config::for_app("nomoxcel");
    cfg.public_url = homebrew_server::testkit::PUBLIC_URL.into();
    cfg.timezone = "UTC".into();
    cfg.outbound_allow = vec!["127.0.0.1".into()];
    let app = nomoxcel::app_on(nomoxcel::prices::Prices::new(None, true), nomoxcel::chain::Chain::new(Some(&mempool), &[]));
    let w = world_on(TestServer::start(app, cfg, homebrew_server::testkit::TempDir::new("logs"), homebrew_server::clock::Clock::fake()).map_err(|e| e.0).unwrap());
    let (ts, me) = (&w.ts, b(&w.owner));
    let cold = wallet(ts, me, "home", "household", &format!("{MARK} wallet")).await;
    let p = buy(ts, me, "home", "household", SATS, json!({"exchange": MARK, "reference_number": MARK})).await;
    let at = txid();
    let c = made(ts, me, "home", "utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": SATS}], "wallet_id": cold, "label": MARK, "address": MARK, "txid": at, "vout": 0})).await;
    // Refusals and conflicts, whose errors must not repeat what was sent.
    let mut errors = 0;
    for (m, tail, body) in [
        ("POST", "utxos/assign".to_string(), json!({"purchases": [{"purchase_id": p["id"], "gross_sats": SATS}], "wallet_id": cold, "label": MARK})),
        ("POST", format!("utxos/{}/link", id(&c)), json!({"txid": MARK, "vout": 1, "expected_version": 1})),
        ("POST", "spends".into(), sale(&c, SATS + 1)),
        ("PATCH", format!("utxos/{}", id(&c)), json!({"amount_sats": SATS - 1, "expected_version": 1})),
        ("PATCH", format!("utxos/{}", id(&c)), json!({"received_date": MARK, "expected_version": 1})),
        ("POST", "purchases".into(), json!({"exchange": "E", "purchase_date": MARK, "amount_sats": SATS, "price_usd_per_btc": MARK})),
        ("DELETE", format!("wallets/{cold}"), json!({})),
        ("GET", format!("portfolio?year={MARK}"), json!({})),
    ] {
        let r = ts.send(m, &base("home", &tail), me, (m != "GET").then_some(&body)).await;
        assert!(r.code() >= 400, "{m} {tail}: {}", r.code());
        for s in [MARK, &at, &SATS.to_string(), &(SATS - 1).to_string(), &(SATS + 1).to_string()] {
            assert!(!text(&r).contains(s), "[N11] {m} {tail} answers with what was sent: {}", text(&r));
        }
        errors += 1;
    }
    // A failure inside the server, too.
    ts.sql(|c| c.execute_batch("ALTER TABLE spend_lots RENAME TO broken").unwrap());
    let mut s = sale(&c, 1000);
    s["memo"] = json!(MARK);
    assert_eq!(ts.post(&base("home", "spends"), me, &s).await.code() / 100, 5);
    ts.sql(|c| c.execute_batch("ALTER TABLE broken RENAME TO spend_lots").unwrap());
    let s = made(ts, me, "home", "spends", s).await;
    assert_eq!(ts.post(&base("home", &format!("spends/{}/undo", id(&s))), me, &json!({})).await.code(), 200);
    let c = get(ts, me, "home", &format!("utxos/{}", id(&c))).await;
    let t = made(ts, me, "home", "transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": cold, "amount_sats": 1000, "label": MARK, "address": MARK}, "network_fees_sats": 1, "transfer_date": "2024-01-01", "label": MARK})).await;
    assert_eq!(ts.post(&base("home", &format!("transfers/{}/undo", id(&t))), me, &json!({})).await.code(), 200);
    for tail in ["portfolio", "utxos", &format!("search?q={MARK}")] {
        get(ts, me, "home", tail).await;
    }
    // A wallet's setup (a published test key), kept, refused and used.
    const KEY: &str = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
    let first = nomoxcel::setup::read(KEY, None).unwrap().address(0, 0).unwrap();
    for (key, code) in [(KEY.to_string(), 200), (format!("{KEY}{MARK}"), 400)] {
        let r = ts.send("PUT", &base("home", &format!("wallets/{cold}/setup")), me, Some(&json!({"text": key, "current_password": homebrew_server::testkit::PASSWORD}))).await;
        assert_eq!(r.code(), code);
        assert!(!text(&r).contains(&KEY[..12]), "[N11]");
    }
    for _ in 0..3 {
        assert_eq!(ts.post(&base("home", "catch-up"), me, &json!({"again": true})).await.code(), 200);
    }
    let before = n.load(std::sync::atomic::Ordering::SeqCst);
    assert!(before > 0, "[B19] the wallet wasn't looked up");
    // Looking up an address and a transaction, answered and not.
    let q = buy(ts, me, "home", "household", 10, json!({})).await;
    let seen = made(ts, me, "home", "utxos/assign", json!({"purchases": [{"purchase_id": q["id"], "gross_sats": 10}], "wallet_id": cold, "address": format!("{MARK}madeupaddress"), "txid": at, "vout": 9})).await;
    for tail in ["txid-suggestions", "txid-suggestions", "txid-check", "txid-check"] {
        get(ts, me, "home", &format!("utxos/{}/{tail}", id(&seen))).await;
    }
    assert_eq!(n.load(std::sync::atomic::Ordering::SeqCst) - before, 4, "[B19] nothing was looked up");
    // Watching it, answered and not.
    let before = n.load(std::sync::atomic::Ordering::SeqCst);
    assert_eq!(ts.send("PUT", &base("home", "watch"), me, Some(&json!({"on": true}))).await.code(), 204);
    for _ in 0..4 {
        ts.run_jobs().await;
        assert_eq!(ts.post(&base("home", "watch/check"), me, &json!({})).await.code(), 202);
    }
    get(ts, me, "home", "watch").await;
    assert!(n.load(std::sync::atomic::Ordering::SeqCst) - before > 4, "[B19] nothing was watched");
    // An import that works, one that is refused, and one that breaks part way.
    let entry = |name: &str, amount: u64| {
        let mut z = common::export::ExportZipBuilder::new(&w.owner.keys);
        z.list("wallets", [format!(r#"{{"id":"{name}","name":"{MARK}"}}"#)]);
        z.list("utxos", [format!(r#"{{"id":"{at}#{name}","txid":"{at}","vout":7,"amount_sats":{amount},"address":"{MARK}","wallet_id":"{name}"}}"#)]);
        z.zip()
    };
    assert_eq!(import(ts, &w.owner, &entry(" ", SATS), "").await.json["status"], json!("ok"));
    let mut two = common::export::ExportZipBuilder::new(&w.owner.keys);
    two.list("wallets", [format!(r#"{{"id":"{MARK}","name":"{MARK}\u0007"}}"#)]);
    assert_eq!(import(ts, &w.owner, &two.zip(), "").await.json["status"], json!("refused"));
    ts.sql(|c| c.execute_batch("ALTER TABLE import_items RENAME TO broken_items").unwrap());
    assert_eq!(import(ts, &w.owner, &entry(MARK, SATS - 1), "").await.code(), 500);
    ts.sql(|c| c.execute_batch("ALTER TABLE broken_items RENAME TO import_items").unwrap());
    homebrew_server::jobs::scheduler_once(&ts.state).await.unwrap();
    ts.run_jobs().await;
    let log = String::from_utf8_lossy(&sink.0.lock().unwrap()).into_owned();
    assert!(log.contains("the log is on") && log.contains("no such table"), "[B19] the log caught nothing: {log}");
    for s in [MARK, &at, &SATS.to_string(), &(SATS - 1000).to_string(), KEY, &KEY[..20], &first] {
        if let Some(line) = log.lines().find(|l| l.contains(s)) {
            panic!("[N11] the log holds {s}: {line}");
        }
    }
    assert_eq!(errors, 8);
}
