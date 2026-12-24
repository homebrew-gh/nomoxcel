//! Finding transaction ids on the person's own Mempool, and nobody else's (SCHEMA §6.1; INVARIANTS
//! B14), from a pretend Mempool. Addresses and txids are made up.

mod common;
use common::*;
use homebrew_server::testkit::TempDir;
use nomoxcel::chain::{Chain, Fetch};
use nomoxcel::prices::Prices;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

const OWN: &str = "http://own.local:8999";
const ADDRESS: &str = "bc1qmadeup0address";

/// Answers by path (with the query); every request it got, as sent.
#[derive(Clone, Default)]
struct Fake(Arc<Mutex<(Answers, Vec<String>)>>);
type Answers = HashMap<String, (u16, String)>;
impl Fake {
    fn says(&self, path: &str, status: u16, body: impl ToString) {
        self.0.lock().unwrap().0.insert(path.into(), (status, body.to_string()));
    }
    fn down(&self) {
        self.0.lock().unwrap().0.clear();
    }
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap().1)
    }
    /// Like Mempool on Electrum: ten transactions at a time, the rest by `after_txid`.
    fn pays(&self, address: &str, txs: &[Value]) {
        let path = format!("/api/v1/address/{address}/txs");
        self.says(&path, 200, json!(txs[..txs.len().min(10)]));
        for (i, t) in txs.iter().enumerate() {
            let rest = &txs[i + 1..];
            self.says(&format!("{path}?after_txid={}", t["txid"].as_str().unwrap()), 200, json!(rest[..rest.len().min(10)]));
        }
    }
    fn chain(&self, url: Option<&str>) -> Chain {
        let f = self.clone();
        let fetch: Fetch = Arc::new(move |_: &homebrew_server::State, url| {
            let mut g = f.0.lock().unwrap();
            g.1.push(url.to_string());
            let path = url.query().map_or(url.path().to_string(), |q| format!("{}?{q}", url.path()));
            let empty = g.0.is_empty();
            let a = if empty { Err("unreachable") } else { Ok(g.0.get(&path).cloned().map_or((404, vec![]), |(s, b)| (s, b.into_bytes()))) };
            Box::pin(async move { a })
        });
        Chain::new(url, &[]).with_fetch(fetch)
    }
}

/// A transaction with these outputs, on 3 February 2020.
fn tx(id: &str, outputs: &[(&str, u64)]) -> Value {
    let vout: Vec<Value> = outputs.iter().map(|(a, v)| json!({"scriptpubkey_address": a, "value": v, "scriptpubkey_type": "v0_p2wpkh"})).collect();
    json!({"txid": id, "vin": [], "vout": vout, "status": {"confirmed": true, "block_height": 615_000, "block_time": 1_580_731_200}})
}
fn on(chain: Chain) -> World {
    world_with(nomoxcel::app_on(Prices::new(None, true), chain))
}
async fn coin_at(w: &World, who: &Person, vis: &str, sats: u64, address: Option<&str>) -> Value {
    let c = wallet(&w.ts, b(who), "home", vis, "Cold").await;
    let p = buy(&w.ts, b(who), "home", vis, sats, json!({})).await;
    made(&w.ts, b(who), "home", "utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": sats}], "wallet_id": c, "address": address})).await
}
async fn look(w: &World, coin: &Value) -> Value {
    get(&w.ts, b(&w.owner), "home", &format!("utxos/{}/txid-suggestions", id(coin))).await
}
async fn check(w: &World, coin: &Value) -> Value {
    get(&w.ts, b(&w.owner), "home", &format!("utxos/{}/txid-check", id(coin))).await
}
async fn link(w: &World, coin: &Value, at: &str, vout: u32) {
    made(&w.ts, b(&w.owner), "home", &format!("utxos/{}/link", id(coin)), json!({"txid": at, "vout": vout, "expected_version": coin["version"]})).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_payment_of_the_same_amount_is_exact() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    let (a, z) = (txid(), txid());
    f.pays(ADDRESS, &[tx(&z, &[(ADDRESS, 7000)]), tx(&a, &[("bc1qother", 5000), (ADDRESS, 5000)])]);
    let tail = format!("utxos/{}", id(&c));
    let before = get(&w.ts, b(&w.owner), "home", &tail).await;
    let got = look(&w, &c).await;
    assert_eq!(got["status"], "ok");
    assert_eq!(got["complete"], true);
    assert_eq!(got["matches"], json!([
        {"txid": a, "vout": 1, "amount_sats": 5000, "date": "2020-02-03", "exact": true, "in_use": false},
        {"txid": z, "vout": 0, "amount_sats": 7000, "date": "2020-02-03", "exact": false, "in_use": false},
    ]));
    // Nothing is saved by looking.
    assert_eq!((get(&w.ts, b(&w.owner), "home", &tail).await, w.ts.count("SELECT count(*) FROM utxos WHERE txid IS NOT NULL")), (before, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reused_address_is_shown_for_what_it_is() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let one = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    let two = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    let (a, z) = (txid(), txid());
    f.pays(ADDRESS, &[tx(&a, &[(ADDRESS, 5000)]), tx(&z, &[(ADDRESS, 5000)])]);
    let exact = |v: &Value| v["matches"].as_array().unwrap().iter().filter(|m| m["exact"] == true).count();
    let both = look(&w, &one).await;
    assert_eq!((both["matches"].as_array().unwrap().len(), exact(&both)), (2, 0), "either could be it");
    // Once the other coin has one of them, only the other is left.
    link(&w, &two, &a, 0).await;
    let left = look(&w, &one).await;
    assert_eq!((&left["matches"][0]["txid"], &left["matches"][0]["exact"]), (&json!(z), &json!(true)));
    assert_eq!((&left["matches"][1]["in_use"], &left["matches"][1]["exact"]), (&json!(true), &json!(false)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_private_coin_that_has_it_is_not_given_away() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let hidden = coin_at(&w, &w.member, "private", 5000, Some(ADDRESS)).await;
    let mine = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    let a = txid();
    f.pays(ADDRESS, &[tx(&a, &[(ADDRESS, 5000)])]);
    made(&w.ts, b(&w.member), "home", &format!("utxos/{}/link", id(&hidden)), json!({"txid": a, "vout": 0, "expected_version": hidden["version"]})).await;
    assert_eq!(look(&w, &mine).await["matches"][0]["in_use"], false, "[B1]");
    f.asked();
    for tail in ["txid-suggestions", "txid-check"] {
        let r = w.ts.get(&base("home", &format!("utxos/{}/{tail}", id(&hidden))), b(&w.owner)).await;
        let none = w.ts.get(&base("home", &format!("utxos/{}/{tail}", "00000000-0000-4000-8000-000000000000")), b(&w.owner)).await;
        assert_eq!((r.code(), text(&r)), (none.code(), text(&none)), "[B1]");
        assert_eq!(r.code(), 404);
    }
    assert_eq!(f.asked(), Vec::<String>::new(), "[B14]");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_person_who_may_edit_the_coin_may_look() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    f.pays(ADDRESS, &[tx(&txid(), &[(ADDRESS, 5000)])]);
    let token = w.ts.mint(&w.owner, "api", &["read", "write"], &["*"], &["household"]).1;
    for tail in ["txid-suggestions", "txid-check"] {
        let url = base("home", &format!("utxos/{}/{tail}", id(&c)));
        assert_eq!(w.ts.get(&url, b(&w.member)).await.code(), 200);
        f.asked();
        assert_eq!(w.ts.get(&url, b(&w.reader)).await.code(), 403);
        assert_eq!(w.ts.get(&url, b(&w.stranger)).await.code(), 404);
        assert_eq!(w.ts.get(&url, Cred::None).await.code(), 401);
        assert!([401, 403].contains(&w.ts.get(&url, Cred::Bearer(&token)).await.code()));
        assert_eq!(f.asked(), Vec::<String>::new(), "[B14]");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn every_page_is_read_up_to_a_limit() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    // The one that fits is the oldest of 30, so exactly at the end of a page.
    let mut txs: Vec<Value> = (0..29).map(|i| tx(&txid(), &[(ADDRESS, 6000 + i)])).collect();
    let a = txid();
    txs.push(tx(&a, &[(ADDRESS, 5000)]));
    f.pays(ADDRESS, &txs);
    let got = look(&w, &c).await;
    assert_eq!((got["matches"].as_array().unwrap().len(), &got["complete"]), (30, &json!(true)));
    assert_eq!((&got["matches"][0]["txid"], &got["matches"][0]["exact"]), (&json!(a), &json!(true)));
    // Too many to read: nothing is called exact, because the rest might hold another.
    let many: Vec<Value> = [tx(&a, &[(ADDRESS, 5000)])].into_iter().chain((0..400).map(|i| tx(&txid(), &[(ADDRESS, 6000 + i)]))).collect();
    f.pays(ADDRESS, &many);
    f.asked();
    let got = look(&w, &c).await;
    assert_eq!((&got["complete"], &got["matches"][0]["txid"], &got["matches"][0]["exact"]), (&json!(false), &json!(a), &json!(false)));
    assert!(f.asked().len() <= 20);
    // One that ignores `after_txid` and says the same again.
    let page = json!(txs[..10]);
    f.down();
    f.says(&format!("/api/v1/address/{ADDRESS}/txs"), 200, &page);
    f.says(&format!("/api/v1/address/{ADDRESS}/txs?after_txid={}", txs[9]["txid"].as_str().unwrap()), 200, &page);
    let got = look(&w, &c).await;
    assert_eq!((got["matches"].as_array().unwrap().len(), &got["complete"]), (10, &json!(false)));
}

#[tokio::test(flavor = "multi_thread")]
async fn each_way_it_can_fail_has_its_own_answer() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    let path = format!("/api/v1/address/{ADDRESS}/txs");
    let other = format!("/api/address/{ADDRESS}/txs");
    assert_eq!(look(&w, &c).await["status"], "unreachable");
    for (status, body, want) in [
        (405, "Address lookups cannot be used with bitcoind as backend.", "unsupported"),
        (400, "Invalid Bitcoin address", "not_an_address"),
        (413, "too long", "too_many"),
        (500, "Failed", "unreachable"),
        (302, "", "unreachable"),
        (200, "<html>", "unreachable"),
        (200, "{}", "unreachable"),
        (404, "", "unsupported"),
    ] {
        f.says(&path, status, body);
        let got = look(&w, &c).await;
        assert_eq!((&got["status"], &got["matches"]), (&json!(want), &json!([])), "{status} {body}");
    }
    // A Mempool that keeps address lookups at the other path.
    let a = txid();
    f.says(&other, 200, json!([tx(&a, &[(ADDRESS, 5000)])]));
    assert_eq!(look(&w, &c).await["matches"][0]["txid"], json!(a));
    f.says(&path, 200, "[]");
    let none = look(&w, &c).await;
    assert_eq!((&none["status"], &none["matches"], &none["complete"]), (&json!("ok"), &json!([]), &json!(true)));
    // Nonsense among the transactions is passed over.
    let half = json!([null, {"txid": "short", "vout": [{"scriptpubkey_address": ADDRESS, "value": 5000}]}, {"txid": a, "vout": [{"value": -1, "scriptpubkey_address": ADDRESS}, {"scriptpubkey_address": ADDRESS, "value": 5000}]}]);
    f.says(&path, 200, half);
    let got = look(&w, &c).await;
    assert_eq!(got["matches"], json!([{"txid": a, "vout": 1, "amount_sats": 5000, "date": null, "exact": true, "in_use": false}]));
    f.asked();
    for (address, want) in [(None, "no_address"), (Some("../../tx/1"), "not_an_address"), (Some("my old wallet"), "not_an_address")] {
        let c = coin_at(&w, &w.owner, "household", 100, address).await;
        assert_eq!(look(&w, &c).await["status"], want);
    }
    assert_eq!(f.asked(), Vec::<String>::new(), "[B14]");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_capital_address_is_the_same_address() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(&format!(" {} ", ADDRESS.to_uppercase()))).await;
    f.pays(ADDRESS, &[tx(&txid(), &[(ADDRESS, 5000)])]);
    assert_eq!(look(&w, &c).await["matches"][0]["exact"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_saved_txid_can_be_checked() {
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    assert_eq!(check(&w, &c).await["status"], "no_txid");
    assert_eq!(f.asked(), Vec::<String>::new());
    let a = txid();
    link(&w, &c, &a, 1).await;
    assert_eq!(check(&w, &c).await["status"], "unreachable");
    let path = format!("/api/v1/tx/{a}");
    f.says(&path, 200, tx(&a, &[("bc1qother", 1), (ADDRESS, 5000)]));
    assert_eq!(check(&w, &c).await, json!({"status": "ok", "date": "2020-02-03", "confirmed": true, "amount_sats": 5000, "same_amount": true, "same_address": true}));
    f.says(&path, 200, tx(&a, &[("bc1qother", 1), ("bc1qother", 4999)]));
    let got = check(&w, &c).await;
    assert_eq!((&got["same_amount"], &got["same_address"], &got["amount_sats"]), (&json!(false), &json!(false), &json!(4999)));
    f.says(&path, 200, tx(&a, &[(ADDRESS, 5000)]));
    assert_eq!(check(&w, &c).await["status"], "no_output");
    f.says(&path, 404, "No such mempool or blockchain transaction");
    assert_eq!(check(&w, &c).await["status"], "not_found");
    let bare = coin_at(&w, &w.owner, "household", 10, None).await;
    let z = txid();
    link(&w, &bare, &z, 0).await;
    f.says(&format!("/api/v1/tx/{z}"), 200, tx(&z, &[(ADDRESS, 10)]));
    assert_eq!(check(&w, &bare).await["same_address"], Value::Null);
}

/// [B14] Whatever happens, a lookup goes to the own Mempool or nowhere.
#[tokio::test(flavor = "multi_thread")]
async fn inv_lookups_only_to_own_mempool() {
    let f = Fake::default();
    let w = on(f.chain(None));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    link(&w, &c, &txid(), 0).await;
    assert_eq!((look(&w, &c).await["status"].clone(), check(&w, &c).await["status"].clone()), (json!("no_mempool"), json!("no_mempool")));
    assert_eq!(f.asked(), Vec::<String>::new(), "[B14] with none set, nobody is asked");
    let f = Fake::default();
    let w = on(f.chain(Some(OWN)));
    let c = coin_at(&w, &w.owner, "household", 5000, Some(ADDRESS)).await;
    link(&w, &c, &txid(), 0).await;
    let mut asked = vec![];
    for status in [0, 404, 405, 500, 302] {
        if status > 0 {
            f.says(&format!("/api/v1/address/{ADDRESS}/txs"), status, "https://mempool.space/");
        }
        look(&w, &c).await;
        check(&w, &c).await;
        asked.extend(f.asked());
    }
    assert!(asked.len() >= 10, "[B19]");
    assert!(asked.iter().all(|u| u.starts_with(&format!("{OWN}/"))), "[B14] {asked:?}");
}

fn real(url: &str, allow: &[&str]) -> World {
    let mut cfg = homebrew_server::config::Config::for_app("nomoxcel");
    cfg.public_url = homebrew_server::testkit::PUBLIC_URL.into();
    cfg.timezone = "UTC".into();
    cfg.outbound_allow = allow.iter().map(|s| s.to_string()).collect();
    let app = nomoxcel::app_on(Prices::new(None, true), Chain::new(Some(url), &[]));
    world_on(TestServer::start(app, cfg, TempDir::new("lookups"), homebrew_server::clock::Clock::fake()).map_err(|e| e.0).unwrap())
}

/// [B14] The real client: only a local address that is allowed, and never on to where that one points.
#[tokio::test(flavor = "multi_thread")]
async fn inv_real_lookups_stay_on_the_own_network() {
    use axum::response::{IntoResponse, Redirect};
    let hits = Arc::new(Mutex::new(vec![]));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = l.local_addr().unwrap();
    let seen = hits.clone();
    let a = txid();
    let answer = tx(&a, &[(ADDRESS, 5000)]);
    let app = axum::Router::new().fallback(move |uri: axum::http::Uri| {
        seen.lock().unwrap().push(uri.to_string());
        let answer = answer.clone();
        async move {
            if uri.path().contains("elsewhere") {
                Redirect::temporary(&format!("http://{at}/api/v1/address/{ADDRESS}/txs")).into_response()
            } else {
                axum::Json(json!([answer])).into_response()
            }
        }
    });
    tokio::spawn(async move { axum::serve(l, app).await });
    let port = at.port();
    for (url, allow, address, want, asked) in [
        (format!("http://127.0.0.1:{port}"), vec!["127.0.0.1"], ADDRESS, "ok", 1),
        (format!("http://localhost:{port}/"), vec!["localhost"], ADDRESS, "ok", 1),
        (format!("http://127.0.0.1:{port}"), vec![], ADDRESS, "not_local", 0),
        (format!("http://localhost:{port}"), vec!["other.local"], ADDRESS, "not_local", 0),
        // Followed, this would have found it.
        (format!("http://127.0.0.1:{port}"), vec!["127.0.0.1"], "elsewhereelsewhere", "unreachable", 1),
        // Public addresses, allowed or not. Nothing is sent.
        ("https://1.1.1.1".into(), vec!["1.1.1.1"], ADDRESS, "not_local", 0),
        ("http://[2606:4700:4700::1111]".into(), vec!["2606:4700:4700::1111"], ADDRESS, "not_local", 0),
        ("ftp://127.0.0.1".into(), vec!["127.0.0.1"], ADDRESS, "no_mempool", 0),
    ] {
        let w = real(&url, &allow);
        let c = coin_at(&w, &w.owner, "household", 5000, Some(address)).await;
        assert_eq!(look(&w, &c).await["status"], want, "{url} {allow:?} {address}");
        assert_eq!(std::mem::take(&mut *hits.lock().unwrap()).len(), asked, "{url} {allow:?} {address}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_learns_where_to_open_a_transaction() {
    let at = |url: Option<&str>, web: &[&str]| {
        let web: Vec<String> = web.iter().map(|s| s.to_string()).collect();
        on(Chain::new(url, &web))
    };
    for (url, web, want) in [
        (None, vec![], json!({"lookups": false, "web_urls": []})),
        (Some("http://192.168.1.5:4080/"), vec![], json!({"lookups": true, "web_urls": ["http://192.168.1.5:4080"]})),
        // The name one package has for another means nothing to a browser.
        (Some("http://mempool.startos:8080"), vec![], json!({"lookups": true, "web_urls": []})),
        (Some("http://mempool.startos:8080"), vec!["https://box.local:4443/", "https://mempool.space", "https://x.mempool.space", "javascript:alert(1)", "nonsense"], json!({"lookups": true, "web_urls": ["https://box.local:4443"]})),
        (Some("https://mempool.space"), vec![], json!({"lookups": true, "web_urls": []})),
    ] {
        let w = at(url, &web);
        assert_eq!(w.ts.get("/api/v1/btc/mempool", b(&w.reader)).await.json, want, "{url:?} {web:?}");
        assert_eq!(w.ts.get("/api/v1/btc/mempool", Cred::None).await.code(), 401);
    }
}
