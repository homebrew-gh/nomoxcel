//! Watching addresses (SCHEMA §6.2; rules N14, B2, B14), on a made-up chain served by
//! a pretend Mempool.

mod common;
use common::mempool::Mempool;
use common::*;
use nomoxcel::prices::Prices;

const X: &str = "bc1qmadeup0address1";
const Y: &str = "bc1qmadeup0address2";
const Z: &str = "bc1qmadeup0address3";
const FAR: &str = "bc1qmadeup0elsewhere";

struct Scene {
    w: World,
    m: Mempool,
    cold: String,
}
impl Scene {
    async fn new() -> Self {
        let m = Mempool::default();
        let w = world_with(nomoxcel::app_on(Prices::new(None, true), m.chain(Some("http://own.local:8999"))));
        let cold = wallet(&w.ts, b(&w.owner), "home", "household", "Cold").await;
        Scene { w, m, cold }
    }
    async fn coin_of(&self, who: &Person, visibility: &str, wallet: &str, sats: u64, address: Option<&str>, at: Option<&(String, u32)>) -> String {
        let p = buy(&self.w.ts, b(who), "home", visibility, sats, json!({})).await;
        let mut v = json!({"purchases": [{"purchase_id": p["id"], "gross_sats": sats}], "fees_sats": 0, "wallet_id": wallet, "address": address, "received_date": "2020-02-03", "label": "ZZMARKZZ"});
        if let Some((txid, vout)) = at {
            v["txid"] = json!(txid);
            v["vout"] = json!(vout);
        }
        id(&made(&self.w.ts, b(who), "home", "utxos/assign", v).await)
    }
    async fn coin(&self, sats: u64, address: Option<&str>, at: Option<&(String, u32)>) -> String {
        self.coin_of(&self.w.owner, "household", &self.cold, sats, address, at).await
    }
    async fn put(&self, who: &Person, on: bool) {
        assert_eq!(self.w.ts.send("PUT", &base("home", "watch"), b(who), Some(&json!({"on": on}))).await.code(), 204);
    }
    /// Watching is on, and the first check gone through.
    async fn on(&self) {
        self.put(&self.w.owner, true).await;
        self.w.ts.run_jobs().await;
        assert_eq!(self.w.ts.post(&base("home", "watch/reviewed"), b(&self.w.owner), &json!({})).await.code(), 204, "{}", self.seen().await);
        self.m.0.lock().unwrap().time = Some(self.w.ts.state.clock.unix() as u64);
    }
    /// The next check that is due, and what it found.
    async fn later(&self) -> Value {
        self.w.ts.advance(600);
        homebrew_server::jobs::scheduler_once(&self.w.ts.state).await.unwrap();
        self.w.ts.run_jobs().await;
        self.seen().await
    }
    async fn seen_by(&self, who: &Person) -> Value {
        get(&self.w.ts, b(who), "home", "watch").await
    }
    async fn seen(&self) -> Value {
        self.seen_by(&self.w.owner).await
    }
    /// An email channel for `who`, confirmed.
    async fn channel(&self, who: &Person) {
        let ts = &self.w.ts;
        let r = ts.post("/api/v1/me/notifications/channels", b(who), &json!({"kind": "email", "label": "Mail", "config": {"address": format!("{}@example.com", who.username)}})).await;
        assert_eq!(r.code(), 201, "{}", text(&r));
        let mail = self.mail().pop().unwrap();
        let code: String = mail.chars().filter(char::is_ascii_digit).collect::<String>();
        let code = &code[code.len() - 6..];
        let r = ts.post(&format!("/api/v1/me/notifications/channels/{}/verify", id(&r.json)), b(who), &json!({"code": code})).await;
        assert_eq!(r.code(), 200, "{mail}: {}", text(&r));
    }
    /// Emails since the last call. An hour goes by, so that none is held back by the crate's cap.
    fn mail(&self) -> Vec<String> {
        std::mem::take(&mut *self.w.ts.mail.lock().unwrap()).into_iter().map(|m| format!("{} {} {}", m.to, m.subject, m.body)).collect()
    }
    /// The notices that were to be sent, and to how many events.
    fn notices(&self) -> Vec<String> {
        self.w.ts.sql(|c| {
            let mut q = c.prepare("SELECT payload_json FROM jobs WHERE kind = 'notify' ORDER BY rowid").unwrap();
            let v = q.query_map([], |r| r.get::<_, String>(0)).unwrap().map(|p| serde_json::from_str::<Value>(&p.unwrap()).unwrap()["event"].as_str().unwrap().to_string()).collect();
            v
        })
    }
}
fn mark<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["coins"].as_array().unwrap().iter().find(|c| c["utxo_id"] == id).unwrap_or(&Value::Null)
}
fn states(v: &Value, ids: &[&String]) -> Vec<String> {
    ids.iter().map(|i| mark(v, i)["state"].as_str().unwrap_or("-").to_string()).collect()
}

/// The first check is one summary, without notices; what happens after it is told once.
#[tokio::test(flavor = "multi_thread")]
async fn a_move_and_a_payment_are_noticed_once() {
    let s = Scene::new().await;
    let ts = &s.w.ts;
    let (p, q, r) = (s.m.pays(X, 50_000), s.m.pays(Y, 70_000), s.m.pays(Z, 90_000));
    let gone = s.m.pays("bc1qmadeup0address4", 11_000);
    s.m.tx(&[(&gone, "bc1qmadeup0address4", 11_000)], &[(FAR, 10_000)]);
    let old = s.m.pays(X, 4_000);
    let (a, c, d) = (s.coin(50_000, Some(X), Some(&p)).await, s.coin(70_000, Some(Y), None).await, s.coin(91_000, Some(Z), Some(&r)).await);
    let (e, none) = (s.coin(11_000, Some("bc1qmadeup0address4"), Some(&gone)).await, s.coin(1_000, None, None).await);
    s.channel(&s.w.owner).await;

    // Off until turned on: nobody is asked.
    assert_eq!(s.later().await["on"], false);
    assert!(s.m.asked().is_empty());
    s.put(&s.w.owner, true).await;
    assert_eq!(s.seen().await["checking"], true);
    ts.run_jobs().await;
    let v = s.seen().await;
    assert_eq!((&v["on"], &v["reviewed"], &v["checking"], &v["trouble"]), (&json!(true), &json!(false), &json!(false), &Value::Null));
    assert_eq!(states(&v, &[&a, &c, &d, &e]), ["ok", "ok", "differs", "moved"]);
    assert_eq!(mark(&v, &d)["seen_sats"], 90_000);
    assert_eq!((&v["unwatched"], &v["unchecked"]), (&json!([none]), &json!([])));
    assert_eq!(v["payments"].as_array().unwrap().len(), 1);
    assert_eq!((&v["payments"][0]["txid"], &v["payments"][0]["amount_sats"], &v["payments"][0]["address"]), (&json!(old.0), &json!(4_000), &json!(X)));
    s.later().await;
    assert_eq!(s.notices(), Vec::<String>::new(), "the first check is no news");
    assert_eq!(ts.post(&base("home", "watch/reviewed"), b(&s.w.owner), &json!({})).await.code(), 204);
    s.later().await;
    assert_eq!(s.notices(), Vec::<String>::new(), "nor is what it already showed");
    let _ = s.mail();

    // Two coins spent together count at once, and are one event.
    let t = s.m.unconfirmed(&[(&p, X, 50_000), (&q, Y, 70_000)], &[(FAR, 119_000)]);
    let v = s.later().await;
    for (i, sats) in [(&a, 50_000), (&c, 70_000)] {
        assert_eq!((&mark(&v, i)["state"], &mark(&v, i)["confirmed"], &mark(&v, i)["seen_txid"], &mark(&v, i)["seen_sats"]), (&json!("moved"), &json!(false), &json!(t), &json!(sats)));
    }
    assert_eq!(s.notices(), ["coin_moved"]);
    s.m.0.lock().unwrap().time = Some(ts.state.clock.unix() as u64);
    s.m.mine(&t);
    assert_eq!(mark(&s.later().await, &a)["confirmed"], true);
    let new = s.m.pays(Z, 5_000);
    let v = s.later().await;
    assert_eq!(v["payments"][0]["txid"], json!(new.0));
    s.later().await;
    assert_eq!(s.notices(), ["coin_moved", "coin_received"]);
    let mail = s.mail();
    assert_eq!(mail.len(), 2, "{mail:?}");

    // A payment stays listed until it is recorded or taken off the list.
    let url = |p: &(String, u32)| base("home", &format!("watch/payments/{}/{}", p.0, p.1));
    assert_eq!(ts.delete(&url(&old), b(&s.w.member)).await.code(), 404);
    assert_eq!(ts.delete(&url(&old), b(&s.w.owner)).await.code(), 204);
    assert_eq!(ts.delete(&url(&old), b(&s.w.owner)).await.code(), 404);
    s.coin(5_000, Some(Z), Some(&new)).await;
    assert_eq!(s.seen().await["payments"], json!([]), "recorded, without waiting for a check");
    assert_eq!(s.later().await["payments"], json!([]));
    assert_eq!(s.notices().len(), 2);
}

/// A spend that is replaced stays one event; one that goes takes its mark along.
#[tokio::test(flavor = "multi_thread")]
async fn a_spend_that_disappears_is_unmarked() {
    let s = Scene::new().await;
    let p = s.m.pays(X, 50_000);
    let a = s.coin(50_000, Some(X), Some(&p)).await;
    s.on().await;
    let t = s.m.unconfirmed(&[(&p, X, 50_000)], &[(FAR, 49_000)]);
    assert_eq!(mark(&s.later().await, &a)["seen_txid"], json!(t));
    s.m.drop(&t);
    let u = s.m.unconfirmed(&[(&p, X, 50_000)], &[(FAR, 48_000)]);
    assert_eq!(mark(&s.later().await, &a)["seen_txid"], json!(u));
    assert_eq!(s.notices(), ["coin_moved"]);
    s.m.drop(&u);
    let v = s.later().await;
    assert_eq!((&mark(&v, &a)["state"], &mark(&v, &a)["seen_txid"]), (&json!("ok"), &json!(p.0)));
    // Weeks later it does move: that is another event.
    s.w.ts.advance(10 * 86_400);
    s.m.0.lock().unwrap().time = Some(s.w.ts.state.clock.unix() as u64);
    s.m.tx(&[(&p, X, 50_000)], &[(FAR, 49_000)]);
    assert_eq!(states(&s.later().await, &[&a]), ["moved"]);
    assert_eq!(s.notices().iter().filter(|n| *n == "coin_moved").count(), 2);
}

/// [N14] A failed, partial or late answer changes nothing but when it was last tried.
#[tokio::test(flavor = "multi_thread")]
async fn watch_failure_is_not_a_move() {
    let s = Scene::new().await;
    let (p, q) = (s.m.pays(X, 50_000), s.m.pays(Y, 70_000));
    let (a, c) = (s.coin(50_000, Some(X), Some(&p)).await, s.coin(70_000, Some(Y), None).await);
    s.on().await;
    let t = s.m.tx(&[(&q, Y, 70_000)], &[(FAR, 69_000)]);
    let good = s.later().await;
    assert_eq!(states(&good, &[&a, &c]), ["ok", "moved"]);
    let notices = s.notices();
    // What the screen shows apart from the time of the last try.
    let rest = |v: &Value| {
        let mut v = v.clone();
        for k in ["tried_utc", "trouble"] {
            v.as_object_mut().unwrap().remove(k);
        }
        v
    };
    let set = |f: &dyn Fn(&mut common::mempool::Inside)| f(&mut s.m.0.lock().unwrap());
    let all = s.m.0.lock().unwrap().txs.clone();
    let mut tried = good["tried_utc"].clone();
    type Break<'a> = &'a dyn Fn(&mut common::mempool::Inside);
    let (x, y) = (X.to_string(), Y.to_string());
    let (now, spent) = (s.w.ts.state.clock.unix() as u64, t.clone());
    let breaks: [(&str, Break, &str); 3] = [
        ("down", &|m| m.down = true, "unreachable"),
        ("fallen behind", &|m| m.tip = Some(now - 86_400), "behind"),
        ("broken for both addresses", &|m| m.fails = [(x.clone(), 500), (y.clone(), 502)].into(), "unreachable"),
    ];
    for (what, broken, why) in breaks {
        set(broken);
        let v = s.later().await;
        assert_eq!(rest(&v), rest(&good), "[N14] {what}");
        assert!(v["trouble"] == why && v["tried_utc"] != tried, "{what}: {v}");
        tried = v["tried_utc"].clone();
        set(&|m| (m.down, m.tip, m.fails) = (false, None, Default::default()));
    }
    // An address list that hasn't caught up, while the transactions are known: neither the coin's own
    // nor the one that spent the other counts as gone.
    set(&|m| m.late = vec![p.0.clone(), spent.clone()]);
    let v = s.later().await;
    assert_eq!((states(&v, &[&a, &c]), &v["trouble"]), (vec!["ok".to_string(), "moved".into()], &json!("behind")), "[N14] late");
    set(&|m| m.late = vec![]);
    // One address without an answer leaves the others checked.
    set(&|m| m.fails = [(x.clone(), 500)].into());
    let v = s.later().await;
    assert_eq!(states(&v, &[&a, &c]), ["ok", "moved"]);
    assert!(mark(&v, &c)["checked_utc"].as_str() > mark(&v, &a)["checked_utc"].as_str());
    set(&|m| m.fails.clear());
    // The coin's own transaction isn't there at all: not found, which is not a move.
    s.m.drop(&p.0);
    let v = s.later().await;
    assert_eq!((states(&v, &[&a]), &v["trouble"]), (vec!["not_found".to_string()], &Value::Null));
    assert_eq!(s.notices(), notices, "[N14] a failure sent a notice");
    set(&|m| m.txs = all.clone());
    assert_eq!(rest(&s.later().await)["coins"][0]["state"], "ok");
}

/// [N14] Whatever is found, no record changes, and nothing is queued for sync.
#[tokio::test(flavor = "multi_thread")]
async fn watch_writes_no_records() {
    let s = Scene::new().await;
    let ts = &s.w.ts;
    let (p, q) = (s.m.pays(X, 50_000), s.m.pays(Y, 70_000));
    s.coin(50_000, Some(X), Some(&p)).await;
    s.coin(70_000, Some(Y), Some(&q)).await;
    make_all(ts, b(&s.w.owner), "home", "household", 1).await;
    let seq = || ts.count("SELECT CAST(value AS INTEGER) FROM server_meta WHERE key = 'change_seq'");
    let (before, at) = (dump(ts, &[]), seq());
    s.on().await;
    let t = s.m.tx(&[(&p, X, 50_000)], &[(FAR, 49_000)]);
    s.m.pays(Y, 1_234);
    s.m.0.lock().unwrap().txs[1]["vout"][1]["value"] = json!(q.1 + 69_000);
    let v = s.later().await;
    assert!(v["payments"].as_array().unwrap().len() == 1 && s.notices().len() == 2, "[B19] {v}");
    let r = ts.get(&base("home", &format!("watch/moves/{t}")), b(&s.w.owner)).await;
    assert_eq!(r.code(), 200);
    s.m.0.lock().unwrap().down = true;
    s.later().await;
    s.put(&s.w.owner, false).await;
    assert_eq!((dump(ts, &[]), seq()), (before, at), "[N14] watching wrote a record");
    assert_eq!(problems(ts), Vec::<String>::new());
}

/// [N14] A notice says that something happened, and nothing of what.
#[tokio::test(flavor = "multi_thread")]
async fn watch_notices_hold_no_holdings() {
    let s = Scene::new().await;
    s.channel(&s.w.owner).await;
    s.channel(&s.w.member).await;
    let p = s.m.pays(X, 731_946_285);
    s.coin_of(&s.w.owner, "private", &wallet(&s.w.ts, b(&s.w.owner), "home", "private", "ZZMARKZZ").await, 731_946_285, Some(X), Some(&p)).await;
    s.on().await;
    s.mail();
    let t = s.m.tx(&[(&p, X, 731_946_285)], &[(X, 621_845_174), (FAR, 1_000)]);
    s.later().await;
    let mail = s.mail();
    assert_eq!(mail.len(), 2, "{mail:?}");
    for m in &mail {
        for hidden in ["731", "621", X, FAR, &t, &t[56..], "ZZMARKZZ", "Cold", "sats", "BTC"] {
            assert!(!m.contains(hidden), "[N14] a notice holds {hidden}: {m}");
        }
        assert!(m.starts_with("olive@") && m.contains(homebrew_server::testkit::PUBLIC_URL), "{m}");
    }
}

/// [N14, B1] Each person's own coins only, and a private one is no one else's to learn of.
#[tokio::test(flavor = "multi_thread")]
async fn watching_is_each_persons_own() {
    let s = Scene::new().await;
    let ts = &s.w.ts;
    let secret = wallet(ts, b(&s.w.owner), "home", "private", "Secret").await;
    let (p, q, r) = (s.m.pays(X, 50_000), s.m.pays(Y, 70_000), s.m.pays(Z, 90_000));
    let hidden = s.coin_of(&s.w.owner, "private", &secret, 50_000, Some(X), Some(&p)).await;
    let shared = s.coin(70_000, Some(Y), Some(&q)).await;
    let theirs = s.coin_of(&s.w.member, "household", &s.cold, 90_000, Some(Z), Some(&r)).await;
    s.on().await;
    let asked = s.m.asked().join(" ");
    assert!(asked.contains(X) && asked.contains(Y) && !asked.contains(Z), "[N14] a coin of someone who didn't turn it on was asked about");
    let paid = s.m.pays(X, 1_000);
    let t = s.m.tx(&[(&p, X, 50_000), (&q, Y, 70_000), (&r, Z, 90_000)], &[(FAR, 200_000)]);
    let v = s.later().await;
    assert_eq!(states(&v, &[&hidden, &shared, &theirs]), ["moved", "moved", "-"]);
    // The other sees the mark of the coin they share, and nothing of the hidden one.
    let v = s.seen_by(&s.w.member).await;
    assert_eq!((&v["on"], &v["payments"], &v["unwatched"], &v["unchecked"]), (&json!(false), &json!([]), &json!([]), &json!([])));
    assert_eq!(states(&v, &[&hidden, &shared]), ["-", "moved"]);
    assert_eq!(v["coins"].as_array().unwrap().len(), 1, "[N14] a count");
    for (m, tail, body) in [("GET", format!("watch/moves/{t}"), None), ("POST", "watch/check".into(), Some(json!({}))), ("POST", "watch/reviewed".into(), Some(json!({})))] {
        assert_eq!(ts.send(m, &base("home", &tail), b(&s.w.member), body.as_ref()).await.code(), 404, "{tail}");
    }
    let no = txid();
    for (m, theirs, missing) in [("GET", format!("moves/{t}"), format!("moves/{no}")), ("DELETE", format!("payments/{}/{}", paid.0, paid.1), format!("payments/{no}/0"))] {
        let (x, y) = (ts.send(m, &base("home", &format!("watch/{theirs}")), b(&s.w.member), None).await, ts.send(m, &base("home", &format!("watch/{missing}")), b(&s.w.member), None).await);
        assert_eq!((x.code(), text(&x)), (404, text(&y)), "[B1] {m} {theirs}");
    }
    assert_eq!(ts.get(&base("home", "watch"), b(&s.w.stranger)).await.code(), 404);
    let (_, token) = ts.mint(&s.w.owner, "api", &["read", "write"], &["*"], &["private", "household"]);
    assert!(ts.get(&base("home", "watch"), Cred::Bearer(&token)).await.code() >= 400, "a token sees it");
    // Turning it on tells the other nothing of what went before either.
    s.put(&s.w.member, true).await;
    ts.run_jobs().await;
    let v = s.seen_by(&s.w.member).await;
    assert_eq!((states(&v, &[&hidden, &theirs]), &v["payments"]), (vec!["-".to_string(), "moved".into()], &json!([])));
    // Someone who leaves the household is watched for no longer.
    let body = json!({"current_password": homebrew_server::testkit::PASSWORD});
    let r = ts.send("DELETE", &format!("/api/v1/households/home/members/{}", s.w.member.id), b(&s.w.owner), Some(&body)).await;
    assert_eq!(r.code() / 100, 2, "{}", text(&r));
    assert_eq!(ts.count("SELECT count(*) FROM watchers"), 1);
}

/// [N14] Off means off at once: nothing more is asked, also by a check under way, and nothing is kept.
#[tokio::test(flavor = "multi_thread")]
async fn turning_it_off_stops_it() {
    let s = Scene::new().await;
    let ts = &s.w.ts;
    for n in 0..30 {
        let a = format!("bc1qmadeup0many{n}");
        let p = s.m.pays(&a, 1_000 + n);
        s.coin(1_000 + n, Some(&a), Some(&p)).await;
    }
    s.on().await;
    s.m.asked();
    s.later().await;
    let whole = s.m.asked().len();
    ts.advance(600);
    homebrew_server::jobs::scheduler_once(&ts.state).await.unwrap();
    s.m.0.lock().unwrap().slow = 30;
    tokio::join!(ts.run_jobs(), async {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        s.put(&s.w.owner, false).await;
    });
    let asked = s.m.asked().len();
    assert!(asked > 0 && asked < whole / 2, "[N14] {asked} of {whole} asked");
    for t in ["watchers", "coin_watch", "watch_payments"] {
        assert_eq!(ts.count(&format!("SELECT count(*) FROM {t}")), 0, "[N14] {t}");
    }
    assert_eq!(s.later().await["on"], false);
    assert!(s.m.asked().is_empty());
}

/// A coin that changed is not what was checked; a moved one can be recorded from what was found.
#[tokio::test(flavor = "multi_thread")]
async fn a_moved_coin_is_recorded_from_what_was_found() {
    let s = Scene::new().await;
    let ts = &s.w.ts;
    let hot = wallet(ts, b(&s.w.owner), "home", "household", "Hot").await;
    let (p, q) = (s.m.pays(X, 50_000), s.m.pays(Y, 70_000));
    let (a, c) = (s.coin(50_000, Some(X), Some(&p)).await, s.coin(70_000, Some(Y), Some(&q)).await);
    s.on().await;
    let t = s.m.tx(&[(&p, X, 50_000), (&q, Y, 70_000)], &[(FAR, 119_000)]);
    s.later().await;
    let r = get(ts, b(&s.w.owner), "home", &format!("watch/moves/{t}")).await;
    let m = &r["move"];
    assert_eq!((&r["status"], &m["txid"], &m["network_fees_sats"]), (&json!("ok"), &json!(t), &json!(1_000)));
    assert_eq!((&m["inputs"][0]["utxo_id"], &m["inputs"][1]["utxo_id"], &m["unsure"]), (&json!(a), &json!(c), &json!(["unknown_output"])));
    assert_eq!(ts.get(&base("home", &format!("watch/moves/{}", p.0)), b(&s.w.owner)).await.code(), 404, "[B14] only what was found is asked about");
    // Nothing is recorded until the person says so.
    let me = &s.w.owner;
    let of = |i: String| async move { get(ts, b(me), "home", &format!("utxos/{i}")).await };
    assert_eq!(of(a.clone()).await["status"], "held");
    let body = json!({"inputs": [input(&of(a.clone()).await), input(&of(c.clone()).await)], "destination": {"vout": 0, "wallet_id": hot}});
    let r = ts.post(&base("home", &format!("catch-up/{t}")), b(&s.w.owner), &body).await;
    assert_eq!(r.code(), 201, "{}", text(&r));
    assert_eq!(s.seen().await["coins"], json!([]), "a coin that is gone has no mark");
    let notices = s.notices().len();
    // The new coin is watched where it went, and its own payment isn't news.
    let v = s.later().await;
    assert_eq!((v["coins"].as_array().unwrap().len(), &v["coins"][0]["state"], &v["payments"]), (1, &json!("ok"), &json!([])));
    assert_eq!(s.notices().len(), notices);
    // Another address on a coin: the old mark is about something else.
    let d = v["coins"][0]["utxo_id"].as_str().unwrap().to_string();
    let r = ts.patch(&url("home", "utxo", &d), b(&s.w.owner), &json!({"address": Z, "expected_version": of(d.clone()).await["version"]})).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    let v = s.seen().await;
    assert_eq!((&v["coins"], &v["unchecked"]), (&json!([]), &json!([d])));
    assert_eq!(states(&s.later().await, &[&d]), ["not_found"]);
    // A coin entered later that moved long before the watching began has a mark, and no notice.
    s.m.0.lock().unwrap().time = None;
    let old = s.m.pays("bc1qmadeup0address9", 8_000);
    s.m.tx(&[(&old, "bc1qmadeup0address9", 8_000)], &[(FAR, 7_000)]);
    let e = s.coin(8_000, Some("bc1qmadeup0address9"), Some(&old)).await;
    assert_eq!(states(&s.later().await, &[&e]), ["moved"]);
    assert_eq!(s.notices().len(), notices);
}

/// [B14] Everything watching asks goes to the household's own Mempool, about its own coins, and a
/// quiet check asks one small question of each address.
#[tokio::test(flavor = "multi_thread")]
async fn inv_watching_asks_only_the_own_mempool() {
    let s = Scene::new().await;
    let p = s.m.pays(X, 50_000);
    s.coin(50_000, Some(X), Some(&p)).await;
    s.on().await;
    let asked = s.m.asked();
    assert!(asked.len() >= 3 && asked.iter().all(|u| u.starts_with("http://own.local:8999/api/")), "[B14] {asked:?}");
    assert!(asked.iter().all(|u| !u.contains(FAR) && !u.contains(Y)));
    s.later().await;
    assert_eq!(s.m.asked(), ["http://own.local:8999/api/v1/blocks".to_string(), format!("http://own.local:8999/api/v1/address/{X}")]);
    // Without a Mempool it says so and asks nobody.
    let w = world_with(nomoxcel::app_on(Prices::new(None, true), s.m.chain(None)));
    assert_eq!(w.ts.send("PUT", &base("home", "watch"), b(&w.owner), Some(&json!({"on": true}))).await.code(), 204);
    w.ts.run_jobs().await;
    assert_eq!(get(&w.ts, b(&w.owner), "home", "watch").await["trouble"], "no_mempool");
    assert!(s.m.asked().is_empty());
}

/// 500 addresses, answered as slowly as a busy small server may (20 ms each): the first check and a
/// quiet one, what they ask, and what the app's own requests take meanwhile.
#[tokio::test(flavor = "multi_thread")]
async fn five_hundred_addresses() {
    use std::time::{Duration, Instant};
    let s = Scene::new().await;
    let ts = &s.w.ts;
    let first = s.coin(1_000, Some("bc1qmadeup0first"), Some(&s.m.pays("bc1qmadeup0first", 1_000))).await;
    let p = buy(ts, b(&s.w.owner), "home", "household", 499 * 1_000, json!({})).await;
    for n in 0..499 {
        let a = format!("bc1qmadeup0many{n}");
        let at = s.m.pays(&a, 1_000);
        let v = json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 1_000}], "fees_sats": 0, "wallet_id": s.cold, "address": a, "txid": at.0, "vout": at.1});
        made(ts, b(&s.w.owner), "home", "utxos/assign", v).await;
    }
    s.m.0.lock().unwrap().slow = 20;
    s.put(&s.w.owner, true).await;
    let mut took = vec![];
    for (what, most) in [("first", 2 * 500 + 10), ("quiet", 500 + 1)] {
        ts.advance(600);
        homebrew_server::jobs::scheduler_once(&ts.state).await.unwrap();
        s.m.asked();
        let started = Instant::now();
        let busy = std::sync::atomic::AtomicBool::new(true);
        let (whole, slowest) = tokio::join!(
            async {
                ts.run_jobs().await;
                busy.store(false, std::sync::atomic::Ordering::SeqCst);
                started.elapsed()
            },
            async {
                let mut slowest = Duration::ZERO;
                while busy.load(std::sync::atomic::Ordering::SeqCst) {
                    let t = Instant::now();
                    get(ts, b(&s.w.owner), "home", "portfolio").await;
                    slowest = slowest.max(t.elapsed());
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                slowest
            }
        );
        let asked = s.m.asked().len();
        println!("{what}: {asked} requests in {whole:?}; the slowest page {slowest:?}");
        assert!(asked <= if what == "first" { most * 2 } else { most }, "{what}: {asked} requests");
        assert!(whole < Duration::from_secs(60) && slowest < Duration::from_secs(1), "{what}: {whole:?}, {slowest:?}");
        took.push(asked);
    }
    let v = s.seen().await;
    assert_eq!((v["coins"].as_array().unwrap().len(), states(&v, &[&first]), &v["trouble"]), (500, vec!["ok".to_string()], &Value::Null));
}
