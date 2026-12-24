//! [B1] Hidden is the same as missing, over every route, record type and caller kind; [B2] derived
//! data follows its source; [B3] external ids don't cross owners.

mod common;
use common::*;
use homebrew_server::testkit::{hidden_equals_missing_sweep, HiddenWorld};

/// List filters that take an id, and the type each names.
const ID_FILTERS: &[(&str, &str, &str)] = &[
    ("allocations", "purchase_group_id", "purchase_group"),
    ("allocations", "purchase_id", "purchase"),
    ("utxos", "wallet_id", "wallet"),
    ("utxos", "fund_id", "fund"),
    ("spend-inputs", "spend_id", "spend"),
    ("spend-inputs", "utxo_id", "utxo"),
    ("spend-lots", "spend_id", "spend"),
    ("spend-lots", "purchase_id", "purchase"),
    ("transfer-inputs", "transfer_id", "transfer"),
    ("transfer-inputs", "utxo_id", "utxo"),
    ("transfer-outputs", "transfer_id", "transfer"),
    ("transfer-outputs", "utxo_id", "utxo"),
];

async fn same(ts: &TestServer, cred: Cred<'_>, what: &str, m: &str, (a, abody): (&str, Option<&Value>), (z, zbody): (&str, Option<&Value>)) -> usize {
    let x = ts.send(m, a, cred, abody).await;
    let y = ts.send(m, z, cred, zbody).await;
    assert_eq!((x.code(), text(&x)), (y.code(), text(&y)), "[B1] {what}: {m} {a} tells a hidden record from a missing one");
    1
}

/// Delete everything `make_all` made, as far as it can go, the way a person would.
async fn delete_all(ts: &TestServer, who: Cred<'_>, made: &[(&'static str, String)]) {
    for (t, tail) in [("spend", "spends"), ("transfer", "transfers")] {
        let r = ts.post(&base("home", &format!("{tail}/{}/undo", of(made, t))), who, &json!({})).await;
        assert_eq!(r.code(), 200, "{}", text(&r));
    }
    let coins: Vec<String> = get(ts, who, "home", "utxos?limit=200&owner=me").await["utxos"].as_array().unwrap().iter().map(id).collect();
    let goals = [url("home", "savings_goal", &of(made, "savings_goal"))];
    let coins = coins.iter().map(|c| url("home", "utxo", c));
    let rest = ["purchase", "wallet", "fund"].map(|t| url("home", t, &of(made, t)));
    for u in goals.into_iter().chain(coins).chain(rest) {
        assert_eq!(ts.delete(&u, who).await.code(), 204, "delete {u}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn inv_hidden_equals_missing() {
    let w = world();
    let ts = &w.ts;
    // Hidden kind 3: soft-deleted household records, seen by a member who may not restore them.
    let deleted = make_all(ts, b(&w.owner), "home", "household", 2).await;
    delete_all(ts, b(&w.owner), &deleted).await;
    // Hidden kind 1: another member's private records. Kind 2: another household's.
    let private = make_all(ts, b(&w.owner), "home", "private", 1).await;
    let away = make_all(ts, b(&w.stranger), "away", "household", 1).await;
    let mut n = 0;
    for viewer in [&w.member, &w.reader] {
        for set in [&private, &deleted] {
            let hidden = set.iter().map(|(t, i)| (*t, plural(t), i.clone(), of(&away, t))).collect();
            let hw = HiddenWorld { slug: "home".into(), other_slug: "away".into(), viewer: viewer.clone(), owner: w.owner.clone(), admin: w.admin.clone(), hidden };
            n += hidden_equals_missing_sweep(ts, &hw).await;
        }
    }
    // Hidden kind 4: household records seen through their owner's own token that allows only
    // private ones.
    let extra = ts.person("extra", false);
    ts.join(&w.home, &extra, "contributor");
    let visible = make_all(ts, b(&extra), "home", "household", 3).await;
    let missing = homebrew_server::util::new_id();
    let (_, narrow) = ts.mint(&extra, "api", &["read", "draft", "write"], &["*"], &["private"]);
    let (_, peer) = ts.mint(&extra, "peer_app", &["read"], &["*"], &["private"]);
    for (t, i) in visible.iter().filter(|(t, _)| *t != "tax_profile") {
        for (what, tok) in [("private-only token", &narrow), ("private-only peer token", &peer)] {
            for p in [url("home", t, "ID"), format!("/api/v1/cards/nomoxcel:{t}:ID"), format!("/api/v1/records/nomoxcel:{t}:ID"), format!("/api/v1/links?ref=nomoxcel:{t}:ID")] {
                n += same(ts, Cred::Bearer(tok), what, "GET", (&p.replace("ID", i), None), (&p.replace("ID", &missing), None)).await;
            }
        }
    }
    // NoMoXcel's own routes, filters and operations, for every hidden kind and caller.
    let cold = wallet(ts, b(&w.member), "home", "household", "Mine").await;
    let mine = coin(ts, b(&w.member), "home", "household", &cold, &[9000], 0).await;
    let api = ts.mint(&w.member, "api", &["read", "draft", "write"], &["*"], &["private", "household"]).1;
    let mcp_tok = ts.mint(&w.member, "mcp", &["read", "draft"], &["*"], &["private", "household"]).1;
    let callers = [("member", w.member.session.clone()), ("reader", w.reader.session.clone()), ("admin", w.admin.session.clone()), ("member api", api), ("member mcp", mcp_tok.clone())];
    for (who, tok) in &callers {
        let cred = Cred::Bearer(tok);
        for (set, slug) in [(&private, "home"), (&deleted, "home"), (&away, "away"), (&away, "home")] {
            for (pl, key, t) in ID_FILTERS {
                let p = |i: &str| base(slug, &format!("{pl}?{key}={i}"));
                n += same(ts, cred, who, "GET", (&p(&of(set, t)), None), (&p(&missing), None)).await;
            }
            for (key, t) in [("wallet_id", "wallet"), ("fund_id", "fund"), ("owner", "wallet")] {
                let p = |i: &str| base(slug, &format!("portfolio?{key}={i}"));
                n += same(ts, cred, who, "GET", (&p(&of(set, t)), None), (&p(&missing), None)).await;
            }
            // Naming a hidden record in a write, and operations on one.
            let purchase = |i: &str| json!({"purchases": [{"purchase_id": i, "gross_sats": 1}], "wallet_id": cold});
            let to_wallet = |i: &str| json!({"inputs": [input(&mine)], "destination": {"wallet_id": i}, "network_fees_sats": 1, "transfer_date": "2024-01-01"});
            let to_fund = |i: &str| json!({"inputs": [input(&mine)], "destination": {"wallet_id": cold, "fund_id": i}, "network_fees_sats": 1, "transfer_date": "2024-01-01"});
            let from = |i: &str| json!({"inputs": [{"utxo_id": i, "expected_version": 1}], "destination": {"wallet_id": cold}, "network_fees_sats": 1, "transfer_date": "2024-01-01"});
            let sell = |i: &str| json!({"inputs": [{"utxo_id": i, "sats": 1, "expected_version": 1}], "sell_price_usd_per_btc": "1", "exchange_vendor": "x"});
            let share = |i: &str| json!({"visibility": "household", "ids": [i]});
            let goal = |i: &str| json!({"name": "x", "scope": "wallet", "wallet_id": i, "target_unit": "usd", "target_value": "1"});
            type Body<'a> = &'a dyn Fn(&str) -> Value;
            let bodies: [(&str, &str, Body); 7] = [
                ("utxos/assign", "purchase", &purchase),
                ("transfers", "wallet", &to_wallet),
                ("transfers", "fund", &to_fund),
                ("transfers", "utxo", &from),
                ("spends", "utxo", &sell),
                ("share", "purchase", &share),
                ("savings-goals", "wallet", &goal),
            ];
            for (tail, t, body) in bodies {
                let (x, y) = (body(&of(set, t)), body(&missing));
                let r = ts.post(&base("home", tail), cred, &x).await;
                assert!(r.code() >= 400, "[B1] {who}: {tail} took a hidden {t}");
                n += same(ts, cred, who, "POST", (&base("home", tail), Some(&x)), (&base("home", tail), Some(&y))).await;
            }
            for (t, act) in [("utxo", "link"), ("spend", "undo"), ("transfer", "undo")] {
                let body = if act == "link" { json!({"txid": null, "expected_version": 1}) } else { json!({"expected_version": 1}) };
                let p = |i: &str| format!("{}/{act}", url(slug, t, i));
                n += same(ts, cred, who, "POST", (&p(&of(set, t)), Some(&body)), (&p(&missing), Some(&body))).await;
            }
            let fix = json!({"amount_sats": 1, "expected_version": 1});
            let p = |i: &str| format!("{}/correct-amount", url(slug, "utxo", i));
            n += same(ts, cred, who, "POST", (&p(&of(set, "utxo")), Some(&fix)), (&p(&missing), Some(&fix))).await;
            let parts = json!({"parts": [{"amount_sats": 1}, {"amount_sats": 1}], "expected_version": 1});
            let p = |i: &str| format!("{}/split", url(slug, "utxo", i));
            n += same(ts, cred, who, "POST", (&p(&of(set, "utxo")), Some(&parts)), (&p(&missing), Some(&parts))).await;
            let text = json!({"text": "x"});
            for (m, tail, body) in [("POST", "setup/preview", Some(&text)), ("PUT", "setup", Some(&text)), ("DELETE", "setup", None)] {
                let p = |i: &str| format!("{}/{tail}", url(slug, "wallet", i));
                n += same(ts, cred, who, m, (&p(&of(set, "wallet")), body), (&p(&missing), body)).await;
            }
            for t in ["wallet", "fund", "purchase", "utxo"] {
                let p = |i: &str| format!("{}?hard=true", url(slug, t, i));
                n += same(ts, cred, who, "DELETE", (&p(&of(set, t)), None), (&p(&missing), None)).await;
            }
        }
    }
    // MCP tools.
    for (set, slug) in [(&private, "home"), (&away, "away"), (&deleted, "home")] {
        for (t, i) in set {
            let of_ref = |i: &str| json!({"ref": format!("nomoxcel:{t}:{i}")});
            for tool in ["get", "get_card", "list_links"] {
                assert_eq!(mcp(ts, &mcp_tok, tool, of_ref(i)).await, mcp(ts, &mcp_tok, tool, of_ref(&missing)).await, "[B1] mcp {tool} on a hidden {t}");
                n += 1;
            }
        }
        for (pl, key, t) in ID_FILTERS {
            let ty = TYPES.iter().find(|(_, p)| p == pl).unwrap().0;
            let ask = |i: &str| json!({"household": slug, "type": ty, "filters": {*key: i}});
            assert_eq!(mcp(ts, &mcp_tok, "list_records", ask(&of(set, t))).await, mcp(ts, &mcp_tok, "list_records", ask(&missing)).await, "[B1] mcp list_records");
            n += 1;
        }
        let ask = |i: &str| json!({"household": slug, "wallet_id": i});
        assert_eq!(mcp(ts, &mcp_tok, "portfolio", ask(&of(set, "wallet"))).await, mcp(ts, &mcp_tok, "portfolio", ask(&missing)).await, "[B1] mcp portfolio");
        n += 1;
    }
    println!("[B1] {n} comparisons");
    assert!(n >= 3000, "[B19] the sweep made only {n} comparisons");
}

/// Routes with an id that the sweep doesn't drive, each with why it can't touch a NoMoXcel record.
const EXCLUDED: &[&str] = &[
    "/api/v1/households/{slug}/members/{user_id}",
    "/api/v1/households/{slug}/invitations/{id}",
    "/api/v1/households/{slug}/drafts/{id}",
    "/api/v1/households/{slug}/drafts/{id}/done",
    // Its own person's only: `import_is_for_the_owner_and_their_own_key` compares it with a missing one.
    "/api/v1/households/{slug}/import/runs/{id}",
    // Names a transaction, not a record. `approving_names_no_hidden_record` has the records in its body.
    "/api/v1/households/{slug}/catch-up/{txid}",
    // Their own person's findings only: `watching_is_each_persons_own` compares them with missing ones.
    "/api/v1/households/{slug}/watch/payments/{txid}/{vout}",
    "/api/v1/households/{slug}/watch/moves/{txid}",
    "/api/v1/auth/tokens/{id}",
    "/api/v1/me/devices/{id}",
    "/api/v1/me/nostr-keys/{pubkey}",
    "/api/v1/me/notifications/channels/{id}",
    "/api/v1/me/notifications/channels/{id}/test",
    "/api/v1/me/notifications/channels/{id}/verify",
    "/api/v1/me/peer-tokens/{id}",
    "/api/v1/admin/credentials/{id}",
];

#[tokio::test]
async fn the_sweep_covers_every_route_and_type() {
    let w = world();
    let mut driven = 0;
    for e in &w.ts.routes {
        let p = e.path.as_str();
        if p.matches('{').count() == p.matches("{slug}").count() || EXCLUDED.contains(&p) {
            continue;
        }
        assert!(TYPES.iter().any(|(_, pl)| p.contains(&format!("/{pl}/{{id}}"))) || p.contains("{ref}"), "[B1] the sweep doesn't drive {} {p}", e.method);
        driven += 1;
    }
    assert!(driven >= 60, "[B19] the sweep drives only {driven} routes");
    for x in EXCLUDED {
        assert!(w.ts.routes.iter().any(|e| e.path == *x), "stale exclusion {x}");
    }
    let app = nomoxcel::app();
    let registered: Vec<(&str, &str)> = app.records.iter().map(|r| (r.name, r.plural)).collect();
    assert_eq!(registered, TYPES, "[B1] the type list is out of date");
    // Every id a list can be filtered by is compared, and the MCP tool knows the same filters.
    for r in &app.records {
        let mut ids: Vec<&str> = r.filters.iter().copied().filter(|f| f.ends_with("_id")).chain(r.parent.as_ref().map(|p| p.field)).collect();
        ids.sort();
        ids.dedup();
        let mut have: Vec<&str> = ID_FILTERS.iter().filter(|(pl, _, _)| *pl == r.plural).map(|(_, k, _)| *k).collect();
        have.sort();
        assert_eq!(ids, have, "[B1] filters of {}", r.name);
        let tool = nomoxcel::mcp::LIST_FILTERS.iter().find(|(n, _, _)| *n == r.name).unwrap();
        assert_eq!(tool.1, r.plural);
        assert!(r.filters.iter().all(|f| tool.2.contains(f)), "list_records lacks a filter of {}", r.name);
    }
}

#[tokio::test]
async fn inv_outpoint_no_oracle() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let (hers, his) = (wallet(ts, me, "home", "private", "A").await, wallet(ts, max, "home", "household", "B").await);
    let hidden = coin(ts, me, "home", "private", &hers, &[5000], 0).await;
    let at = json!({"txid": txid(), "vout": 1, "expected_version": hidden["version"]});
    assert_eq!(ts.post(&base("home", &format!("utxos/{}/link", id(&hidden))), me, &at).await.code(), 200);
    // The member links and assigns a coin at the same outpoint: just as with one nobody has.
    let mut answers = vec![];
    for t in [at["txid"].clone(), json!(txid())] {
        let c = coin(ts, max, "home", "household", &his, &[700], 0).await;
        let r = ts.post(&base("home", &format!("utxos/{}/link", id(&c))), max, &json!({"txid": t, "vout": 1, "expected_version": c["version"]})).await;
        let p = buy(ts, max, "home", "household", 900, json!({})).await;
        let q = ts.post(&base("home", "utxos/assign"), max, &json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 9}], "wallet_id": his, "txid": t, "vout": 1})).await;
        answers.push((r.code(), q.code()));
    }
    assert_eq!(answers[0], answers[1], "[B1] an outpoint in use told of a hidden coin");
    assert_eq!(answers[0], (200, 409), "their own coin is a duplicate");
    // The owner's own shared coin at the outpoint of a private one, linked by the member: the same.
    let shared = wallet(ts, me, "home", "household", "C").await;
    let mut codes = vec![];
    for t in [at["txid"].clone(), json!(txid())] {
        let c = coin(ts, me, "home", "household", &shared, &[700], 0).await;
        codes.push(ts.post(&base("home", &format!("utxos/{}/link", id(&c))), max, &json!({"txid": t, "vout": 1, "expected_version": c["version"]})).await.code());
    }
    assert_eq!(codes, [200, 200], "[B1]");
}

const SECRET: &str = "ZZSECRETZZ";

/// Everything a member derives from the household, as one comparable list.
async fn derived(ts: &TestServer, cred: Cred<'_>, made: &[(&'static str, String)]) -> Vec<(String, String)> {
    let mut paths: Vec<String> = ["portfolio", "portfolio?owner=me", "portfolio?year=2020", "portfolio?fund_id=none", &format!("search?q={SECRET}"), "search?q=Exchange", "purchases?unassigned=true", "utxos?without_txid=true&include_archived=true"]
        .iter()
        .map(|t| base("home", t))
        .collect();
    for (t, i) in made {
        paths.extend([format!("/api/v1/cards/nomoxcel:{t}:{i}"), format!("/api/v1/links?ref=nomoxcel:{t}:{i}"), format!("/api/v1/records/nomoxcel:{t}:{i}")]);
    }
    paths.extend(TYPES.iter().map(|(_, pl)| base("home", &format!("{pl}?include_archived=true"))));
    let mut out = vec![];
    for p in paths {
        let r = ts.get(&p, cred).await;
        assert!(r.code() == 200 || r.code() == 404, "{p}: {}", text(&r));
        out.push((p, format!("{} {}", r.code(), text(&r))));
    }
    out.push(("feed".into(), json!(ts.feed_all(cred, "home", 500).await.0).to_string()));
    out
}

#[tokio::test]
async fn inv_derived_follows_source() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let made = make_all(ts, me, "home", "household", 1).await;
    let (_, narrow) = ts.mint(&w.owner, "api", &["read"], &["*"], &["household"]);
    let views = [("member", b(&w.member)), ("household-only token", Cred::Bearer(&narrow)), ("owner", me)];
    let mut before = vec![];
    for (_, cred) in views {
        before.push(derived(ts, cred, &made).await);
    }
    // Private coins in a private wallet and in the shared one, with a sale, a move and a goal.
    let hidden_wallet = wallet(ts, me, "home", "private", SECRET).await;
    let shared_wallet = of(&made, "wallet");
    let mut hidden = vec![hidden_wallet.clone()];
    for w in [&hidden_wallet, &shared_wallet] {
        let c = coin(ts, me, "home", "private", w, &[1_234_567], 0).await;
        let r = ts.patch(&url("home", "utxo", &id(&c)), me, &json!({"label": SECRET, "fund_id": of(&made, "fund"), "expected_version": c["version"], "links": [{"ref": format!("nomoxcel:wallet:{shared_wallet}")}]})).await;
        assert_eq!(r.code(), 200, "{}", text(&r));
        hidden.push(id(&c));
        let c = coin(ts, me, "home", "private", w, &[1_234_567], 0).await;
        hidden.push(id(&made_one(ts, me, "spends", sale(&c, 1_000_000)).await));
        let c = coin(ts, me, "home", "private", w, &[1_234_567], 0).await;
        hidden.push(id(&made_one(ts, me, "transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": w, "amount_sats": 5}, "network_fees_sats": 5, "transfer_date": "2024-01-01", "label": SECRET})).await));
    }
    let goal = json!({"name": SECRET, "scope": "wallet", "wallet_id": shared_wallet, "target_unit": "usd", "target_value": "77", "visibility": "private"});
    hidden.push(id(&made_one(ts, me, "savings-goals", goal).await));
    let mut checked = 0;
    for ((who, cred), before) in views.into_iter().zip(&before) {
        let after = derived(ts, cred, &made).await;
        if who == "owner" {
            // The owner sees the difference in each kind of derived data: the test has teeth.
            for needle in ["portfolio", "portfolio?owner", "portfolio?year", "q=ZZ", "q=Exchange", "without_txid", "cards/nomoxcel:wallet", "cards/nomoxcel:fund", "links?ref=nomoxcel:wallet", "/utxos?", "feed"] {
                assert!(before.iter().zip(&after).any(|((p, a), (_, z))| p.contains(needle) && a != z), "[B19] the owner's {needle} didn't change");
            }
            continue;
        }
        for ((p, a), (_, z)) in before.iter().zip(&after) {
            assert!(!z.contains(SECRET) && !hidden.iter().any(|h| z.contains(h)), "[B2] {who}: {p} names a hidden record: {z}");
            assert_eq!(a, z, "[B2] {who}: {p} changed because of records it can't see");
            checked += 1;
        }
    }
    assert!(checked >= 2 * 60, "[B19] only {checked} views were compared");
    // A feed follower sees a coin's cost change with its purchase's price.
    let start = ts.feed_all(b(&w.member), "home", 500).await.1;
    let p = of(&made, "purchase");
    let r = ts.patch(&url("home", "purchase", &p), me, &json!({"price_usd_per_btc": "20000", "expected_version": version(ts, "purchase", &p)})).await;
    assert_eq!(r.code(), 200);
    let news = json!(ts.feed_from(b(&w.member), "home", 500, Some(start)).await.0).to_string();
    assert!(news.contains(&of(&made, "utxo")), "[B2] the coin kept its old cost in the feed: {news}");
}

async fn made_one(ts: &TestServer, who: Cred<'_>, tail: &str, body: Value) -> Value {
    made(ts, who, "home", tail, body).await
}

#[tokio::test]
async fn inv_external_id_no_cross_owner() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let mut n = 0;
    for t in ["wallet", "fund", "purchase", "savings_goal", "tax_profile"] {
        let mut body = body_for(t, 1).unwrap();
        body["external_id"] = json!("old:1");
        let mut ids = vec![];
        for who in [me, max] {
            let r = ts.post(&base("home", plural(t)), who, &body).await;
            assert_eq!(r.code(), 201, "[B3] {t}: {}", text(&r));
            ids.push(id(&r.json));
        }
        assert_ne!(ids[0], ids[1], "[B3] {t}");
        n += 1;
    }
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    for who in [me, max] {
        let p = buy(ts, who, "home", "household", 900, json!({})).await;
        for (tail, extra) in [("utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 900}], "wallet_id": cold}))] {
            let mut body = extra;
            body["external_id"] = json!("old:2");
            let r = ts.post(&base("home", tail), who, &body).await;
            assert_eq!(r.code(), 201, "[B3] {}", text(&r));
            let c = r.json;
            let mut s = sale(&c, 5);
            s["external_id"] = json!("old:3");
            let s = ts.post(&base("home", "spends"), who, &s).await;
            assert_eq!(s.code(), 201, "[B3] {}", text(&s));
            let c = get(ts, who, "home", &format!("utxos/{}", id(&c))).await;
            let t = ts.post(&base("home", "transfers"), who, &json!({"inputs": [input(&c)], "destination": {"wallet_id": cold}, "network_fees_sats": 1, "transfer_date": "2024-01-01", "external_id": "old:4"})).await;
            assert_eq!(t.code(), 201, "[B3] {}", text(&t));
            n += 3;
        }
    }
    assert_eq!(n, 11, "[B19]");
    // Whoever asks again gets their own.
    let again = |who| {
        let mut body = body_for("wallet", 1).unwrap();
        body["external_id"] = json!("old:1");
        async move { ts.post(&base("home", "wallets"), who, &body).await }
    };
    assert_ne!(id(&again(me).await.json), id(&again(max).await.json));
}
