//! Bitcoin prices, now and in the past (SCHEMA §6; INVARIANTS B13, B14), from a pretend network.

mod common;
use common::*;
use homebrew_server::bitcoin::{Fetch, Source};
use homebrew_server::jobs::scheduler_once;
use nomoxcel::prices::Prices;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

const OWN: &str = "own.local";
const PUBLIC: &str = "mempool.space";
const NOW: &str = "/api/v1/prices";
const PAST: &str = "/api/v1/historical-price";
/// The first day the bundled prices don't reach: 9 April 2026.
const FROM: u64 = 20_552;

type Answers = HashMap<(String, String), String>;

/// Answers by host and path; every request it got, as sent.
#[derive(Clone, Default)]
struct Fake(Arc<Mutex<(Answers, Vec<String>)>>);
impl Fake {
    fn says(&self, host: &str, path: &str, body: impl Into<String>) {
        self.0.lock().unwrap().0.insert((host.into(), path.into()), body.into());
    }
    fn down(&self) {
        self.0.lock().unwrap().0.clear();
    }
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap().1)
    }
    fn fetch(&self) -> Fetch {
        let f = self.clone();
        Arc::new(move |_: &homebrew_server::State, s: &Source, _| {
            let mut g = f.0.lock().unwrap();
            g.1.push(s.url.to_string());
            let a = g.0.get(&(s.url.host_str().unwrap().into(), s.url.path().into())).cloned().map(String::into_bytes);
            Box::pin(async move { a })
        })
    }
    fn prices(&self) -> Prices {
        Prices::new(Some("http://own.local:8999"), false).with_fetch(self.fetch())
    }
}

/// A world whose server starts tomorrow at `hour`, and that day's number since 1970. (The test clock
/// starts now and only goes forward.)
fn at(prices: Prices, hour: u64) -> (World, u64) {
    let clock = homebrew_server::clock::Clock::fake();
    let day = clock.unix() as u64 / 86_400 + 1;
    clock.advance(std::time::Duration::from_secs(day * 86_400 + hour * 3600 - clock.unix() as u64));
    let mut cfg = homebrew_server::config::Config::for_app("nomoxcel");
    cfg.public_url = homebrew_server::testkit::PUBLIC_URL.into();
    cfg.timezone = "UTC".into();
    let ts = TestServer::start(nomoxcel::app_with(prices), cfg, homebrew_server::testkit::TempDir::new("prices"), clock).map_err(|e| e.0).unwrap();
    (world_on(ts), day)
}
async fn pass(w: &World) {
    scheduler_once(&w.ts.state).await.unwrap();
    w.ts.run_jobs().await;
}
fn date(day: u64) -> String {
    nomoxcel::import::map::utc(day * 86_400)[..10].into()
}
/// Mempool's answer: three prices a day, the last one `day + 0.23`, newest first as sent.
fn hourly(days: impl Iterator<Item = u64>) -> String {
    let mut v: Vec<Value> = days.flat_map(|d| [0, 12, 23].into_iter().map(move |h| json!({"time": d * 86_400 + h * 3600, "USD": format!("{d}.{h:02}").parse::<f64>().unwrap()}))).collect();
    v.reverse();
    json!({"prices": v, "exchangeRates": {"USDEUR": 0.9}}).to_string()
}
async fn history_as(w: &World, cred: Cred<'_>, q: &str) -> Vec<(String, String)> {
    let r = w.ts.get(&format!("/api/v1/btc/history{q}"), cred).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    r.json["days"].as_array().unwrap().iter().map(|d| (d["date"].as_str().unwrap().into(), d["usd"].as_str().unwrap().into())).collect()
}
async fn history(w: &World, q: &str) -> Vec<(String, String)> {
    history_as(w, b(&w.owner), q).await
}
async fn price(w: &World) -> (u16, Value) {
    let r = w.ts.get("/api/v1/btc/price", b(&w.owner)).await;
    (r.code(), r.json)
}
async fn something(w: &World) -> Value {
    let c = wallet(&w.ts, b(&w.owner), "home", "household", "Cold").await;
    coin(&w.ts, b(&w.owner), "home", "household", &c, &[50_000_000], 0).await
}

#[tokio::test(flavor = "multi_thread")]
async fn price_from_own_mempool_then_public() {
    let f = Fake::default();
    let (w, _) = at(f.prices(), 5);
    pass(&w).await;
    assert_eq!(f.asked(), Vec::<String>::new(), "[B14] asked before there was anything to value");
    something(&w).await;
    assert_eq!(price(&w).await.0, 404);
    f.says(PUBLIC, NOW, r#"{"USD":90000}"#);
    pass(&w).await;
    assert_eq!(price(&w).await.1["source"], "mempool.space");
    f.says(OWN, NOW, r#"{"USD":100000.129}"#);
    w.ts.advance(3600);
    let then = w.ts.state.now();
    pass(&w).await;
    let own = json!({"usd": "100000.13", "as_of_utc": then, "source": "your mempool"});
    assert_eq!(price(&w).await, (200, own.clone()));
    // Counted with every digit, shown to the cent.
    let p = get(&w.ts, b(&w.owner), "home", "portfolio").await;
    let cost: f64 = p["invested_usd"].as_str().unwrap().parse().unwrap();
    assert_eq!((&p["price"], &p["value_usd"], &p["unrealized_usd"]), (&own, &json!("50000.06"), &json!(format!("{:.2}", 50_000.064_5 - cost))));
    let year = get(&w.ts, b(&w.owner), "home", "portfolio?year=1999").await;
    assert_eq!((&year["value_usd"], &year["unrealized_usd"]), (&json!("0.00"), &json!("0.00")));
    let c = p["by_wallet"][0]["wallet_id"].as_str().unwrap();
    let card = w.ts.get(&format!("/api/v1/cards/nomoxcel:wallet:{c}"), b(&w.owner)).await.json;
    assert!(card.to_string().contains("50,000.06"), "{card}");
    let tok = w.ts.mint(&w.owner, "mcp", &["read"], &["*"], &["household"]).1;
    assert!(mcp(&w.ts, &tok, "btc_price", json!({})).await.1.contains("100000.13"));
    // Everyone down: the last price stays, with its time, and nothing else breaks.
    f.down();
    w.ts.advance(90_000);
    pass(&w).await;
    assert_eq!(price(&w).await, (200, own.clone()), "[B13]");
    assert_eq!(get(&w.ts, b(&w.owner), "home", "portfolio").await, p);
}

#[tokio::test(flavor = "multi_thread")]
async fn prices_off_asks_nobody() {
    let f = Fake::default();
    f.says(PUBLIC, NOW, r#"{"USD":1}"#);
    let (w, _) = at(Prices::new(Some("http://own.local"), true).with_fetch(f.fetch()), 5);
    something(&w).await;
    pass(&w).await;
    for kind in ["btc_price", "btc_daily"] {
        w.ts.enqueue(kind, json!({}));
    }
    w.ts.run_jobs().await;
    assert_eq!(f.asked(), Vec::<String>::new(), "[B14]");
    assert_eq!(price(&w).await.0, 404);
    assert!(history(&w, "").await.len() > 1400, "the bundled prices need nobody");
}

/// A year, day by day, with both sources down now and then: no gap and no day twice.
#[tokio::test(flavor = "multi_thread")]
async fn history_has_no_gap_over_a_year() {
    let f = Fake::default();
    let (w, start) = at(f.prices(), 5);
    let reader = w.ts.mint(&w.owner, "api", &["read"], &["*"], &["household"]).1;
    something(&w).await;
    let end = start + 365;
    for day in start..end {
        f.down();
        // Mempool's answers reach back over everything, the own one only over what it was on for.
        match day % 7 {
            0 | 1 => {}
            2 => f.says(OWN, PAST, r#"{"prices":[]}"#),
            3 => f.says(OWN, PAST, hourly(day - 1..day + 1)),
            _ => f.says(OWN, PAST, hourly((FROM..day + 1).filter(|d| d % 5 != 0))),
        }
        if day % 7 > 1 {
            f.says(PUBLIC, PAST, hourly(FROM - 3..day + 1));
        }
        pass(&w).await;
        w.ts.advance(86_400);
    }
    // The last days had an answer.
    f.says(PUBLIC, PAST, hourly(FROM - 3..end + 1));
    pass(&w).await;
    let got = history_as(&w, Cred::Bearer(&reader), &format!("?from={}", date(FROM))).await;
    let want: Vec<(String, String)> = (FROM..end).map(|d| (date(d), format!("{d}.23"))).collect();
    assert_eq!(got, want);
    // Days that ship with the app stay as they are; ones between them come in.
    let before = history_as(&w, Cred::Bearer(&reader), "?from=2026-04-04").await;
    assert_eq!((before[0].clone(), before[1].clone()), (("2026-04-04".into(), "66931.75".into()), (date(FROM - 3), format!("{}.23", FROM - 3))));
    assert_eq!(before.iter().find(|d| d.0 == "2026-04-08").unwrap().1, "71949.58");
    let all = history_as(&w, Cred::Bearer(&reader), "").await;
    assert!(all.windows(2).all(|w| w[0].0 < w[1].0) && all[0].0 == "2010-08-18");
    assert!(w.ts.count("SELECT count(*) FROM btc_daily_prices WHERE source = 'your mempool'") > 100);
}

/// Once every day is there, nobody is asked again; today is never one of them.
#[tokio::test(flavor = "multi_thread")]
async fn history_asks_once_a_day_and_waits_for_the_close() {
    let f = Fake::default();
    let (w, day) = at(f.prices(), 1);
    something(&w).await;
    f.says(OWN, NOW, r#"{"USD":5}"#);
    // Behind: its last day may not be over there.
    f.says(OWN, PAST, hourly(FROM..day));
    f.says(PUBLIC, PAST, hourly(FROM..day + 1));
    pass(&w).await;
    assert!(f.asked().iter().all(|u| u.ends_with(NOW)), "before two in the morning");
    w.ts.advance(3600);
    pass(&w).await;
    let asked: Vec<String> = f.asked().into_iter().filter(|u| !u.ends_with(NOW)).collect();
    assert_eq!(asked, ["http://own.local:8999/api/v1/historical-price?currency=USD", "https://mempool.space/api/v1/historical-price?currency=USD"], "[B14]");
    let days = history(&w, &format!("?from={}", date(FROM))).await;
    assert_eq!((days.len() as u64, days.last().cloned()), (day - FROM, Some((date(day - 1), format!("{}.23", day - 1)))));
    w.ts.advance(3600);
    pass(&w).await;
    w.ts.enqueue("btc_daily", json!({}));
    w.ts.run_jobs().await;
    assert!(f.asked().iter().all(|u| u.ends_with(NOW)), "asked again for days it has");
}

#[tokio::test(flavor = "multi_thread")]
async fn history_ignores_nonsense() {
    let f = Fake::default();
    let (w, day) = at(f.prices(), 5);
    let first = day - 4;
    something(&w).await;
    f.says(OWN, PAST, "<html>not found</html>");
    let t = |d: u64, usd: Value| json!({"time": (first + d) * 86_400, "USD": usd});
    f.says(PUBLIC, PAST, json!({"prices": [t(0, json!(-1)), t(1, json!(0)), t(2, json!("x")), t(3, json!(7)), {"USD": 3}, {"time": u64::MAX, "USD": 3}, {"time": -5, "USD": 3}, null, t(4, json!(8))]}).to_string());
    pass(&w).await;
    assert_eq!(history(&w, &format!("?from={}", date(first))).await, [(date(first + 3), "7".to_string())]);
    for q in ["?from=", "?from=x", "?from=2026-02-30", "?from=2026-01-01T00:00:00Z", "?from=%27"] {
        assert_eq!(w.ts.get(&format!("/api/v1/btc/history{q}"), b(&w.owner)).await.code(), 400, "{q}");
    }
}

/// [B13] A worker that lost its lease keeps neither price.
#[tokio::test(flavor = "multi_thread")]
async fn inv_jobs_fenced() {
    let f = Fake::default();
    f.says(OWN, NOW, r#"{"USD":5}"#);
    f.says(OWN, PAST, hourly(FROM..FROM + 20_000));
    // Another worker takes the job over while the answer is on its way.
    let slot: Arc<Mutex<Option<homebrew_server::State>>> = Default::default();
    let (inner, held) = (f.fetch(), slot.clone());
    let thief: Fetch = Arc::new(move |st, s, n| {
        if let Some(st) = held.lock().unwrap().as_ref() {
            st.db.with_conn(|c| c.execute("UPDATE jobs SET leased_by = 'another' WHERE status = 'running'", []).unwrap());
        }
        inner(st, s, n)
    });
    let (w, day) = at(Prices::new(Some("http://own.local"), false).with_fetch(thief), 5);
    something(&w).await;
    *slot.lock().unwrap() = Some(w.ts.state.clone());
    pass(&w).await;
    assert_eq!(f.asked().len(), 2, "[B19] the jobs didn't run");
    assert_eq!((price(&w).await.0, history(&w, &format!("?from={}", date(FROM))).await.len()), (404, 0), "[B13]");
    // The one that took over finishes the work.
    *slot.lock().unwrap() = None;
    w.ts.advance(600);
    pass(&w).await;
    assert_eq!((price(&w).await.0, history(&w, &format!("?from={}", date(FROM))).await.len()), (200, (day - FROM) as usize), "[B13]");
    *slot.lock().unwrap() = None;
}

/// [B14] However full the database, the requests are the same two, to the same two places.
#[tokio::test(flavor = "multi_thread")]
async fn inv_outbound_only_where_allowed() {
    use common::export::{generated, Size};
    let f = Fake::default();
    let (w, _) = at(f.prices(), 5);
    make_all(&w.ts, b(&w.owner), "home", "private", 1).await;
    let z = generated(&w.member.keys, 3, &Size { coins: 8, sales: 2, transfers: 2 }).0;
    w.ts.sql(|c| c.execute("UPDATE household_members SET role = 'owner'", []).unwrap());
    assert_eq!(import(&w.ts, &w.member, &z.zip(), "").await.json["status"], "ok");
    let mut asked = std::collections::BTreeSet::new();
    for _ in 0..50 {
        pass(&w).await;
        asked.extend(f.asked());
        w.ts.advance(3600);
    }
    let want = ["http://own.local:8999", "https://mempool.space"].iter().flat_map(|h| [NOW.to_string(), format!("{PAST}?currency=USD")].map(|p| format!("{h}{p}"))).collect();
    assert_eq!(asked, want, "[B14]");
}
