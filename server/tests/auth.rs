//! [B6] Tokens can't become people, [B7] every route is classified, [B11] cookie writes need
//! Origin and JSON.

mod common;
use common::*;
use homebrew_server::routes::{Access, Scope};
use homebrew_server::testkit::{fill, route_class_sweep, ORIGIN};

/// The routes anyone may call (the crate's). Any other public route is a mistake.
const PUBLIC: &[&str] = &[
    "POST /api/v1/auth/nostr/challenge",
    "POST /api/v1/auth/nostr/verify",
    "POST /api/v1/auth/login",
    "POST /api/v1/auth/logout",
    "POST /api/v1/auth/password-reset",
    "POST /api/v1/auth/password-reset/confirm",
    "POST /api/v1/auth/email-verify/confirm",
    "POST /api/v1/auth/device/authorize",
    "POST /api/v1/auth/device/token",
    "POST /api/v1/invitations/accept",
    "GET /api/v1/health",
    "GET /api/v1/meta",
    "GET /api/v1/openapi.json",
];

/// What each type answers beyond list, read and links (SCHEMA §1.5): create, edit, delete with
/// restore.
fn answers(t: &str) -> (bool, bool, bool) {
    match t {
        "wallet" | "fund" | "purchase" | "savings_goal" | "tax_profile" | "spend" | "transfer" => (true, true, !["spend", "transfer"].contains(&t)),
        "utxo" => (false, true, true),
        _ => (false, false, false),
    }
}

/// NoMoXcel's operations and reads (SCHEMA §3.2, §3.3).
const OWN: &[(&str, Access)] = &[
    ("POST /api/v1/households/{slug}/utxos/assign", Access::Token(Scope::Write)),
    ("POST /api/v1/households/{slug}/utxos/{id}/link", Access::Token(Scope::Write)),
    ("POST /api/v1/households/{slug}/utxos/{id}/correct-amount", Access::Token(Scope::Write)),
    ("POST /api/v1/households/{slug}/utxos/{id}/split", Access::Token(Scope::Write)),
    ("POST /api/v1/households/{slug}/spends/{id}/undo", Access::Token(Scope::Write)),
    ("POST /api/v1/households/{slug}/transfers/{id}/undo", Access::Token(Scope::Write)),
    ("POST /api/v1/households/{slug}/purchases/batch", Access::Token(Scope::Write)),
    ("GET /api/v1/households/{slug}/portfolio", Access::Token(Scope::Read)),
    // Only a key made for another app reads this, and that key reads nothing else.
    ("GET /api/v1/wallet-totals", Access::Token(Scope::Peer)),
    ("GET /api/v1/btc/price", Access::Token(Scope::Read)),
    ("GET /api/v1/btc/history", Access::Token(Scope::Read)),
    // Lookups name an address or a transaction, so only a person asks for one.
    ("GET /api/v1/households/{slug}/utxos/{id}/txid-suggestions", Access::Session),
    ("GET /api/v1/households/{slug}/utxos/{id}/txid-check", Access::Session),
    ("GET /api/v1/btc/mempool", Access::Session),
    // A wallet's setup shows all of it, and catching up works from those setups.
    ("GET /api/v1/households/{slug}/wallet-setups", Access::Session),
    ("POST /api/v1/households/{slug}/wallets/{id}/setup/preview", Access::Session),
    ("PUT /api/v1/households/{slug}/wallets/{id}/setup", Access::Session),
    ("DELETE /api/v1/households/{slug}/wallets/{id}/setup", Access::Session),
    ("POST /api/v1/households/{slug}/catch-up", Access::Session),
    ("POST /api/v1/households/{slug}/catch-up/{txid}", Access::Session),
    // Bulk sharing is a person's act: no token reaches it.
    ("POST /api/v1/households/{slug}/share", Access::Session),
    // So is an import, and its report holds amounts.
    ("POST /api/v1/households/{slug}/import/export-zip", Access::Session),
    ("GET /api/v1/households/{slug}/import/runs", Access::Session),
    ("GET /api/v1/households/{slug}/import/runs/{id}", Access::Session),
];

#[tokio::test]
async fn inv_every_route_classified() {
    let w = world();
    let ts = &w.ts;
    let mut seen = std::collections::HashSet::new();
    for e in &ts.routes {
        let key = format!("{} {}", e.method, e.path);
        assert!(seen.insert(key.clone()), "[B7] {key} is registered twice");
        if matches!(e.access, Access::Public | Access::PublicCookieWrite) {
            assert!(PUBLIC.contains(&key.as_str()), "[B7] {key} is public but not on the public list");
        }
    }
    let class = |key: &str| ts.routes.iter().find(|e| format!("{} {}", e.method, e.path) == key).map(|e| e.access);
    let mut expected: std::collections::BTreeSet<String> = OWN.iter().map(|(k, _)| k.to_string()).collect();
    for (t, pl) in TYPES {
        let (create, edit, delete) = answers(t);
        for (m, p, scope, open) in [
            ("GET", "", Scope::Read, true),
            ("GET", "/{id}", Scope::Read, true),
            ("POST", "", Scope::Write, create),
            ("PATCH", "/{id}", Scope::Write, edit),
            ("DELETE", "/{id}", Scope::Write, delete),
            ("POST", "/{id}/restore", Scope::Write, delete),
        ] {
            let key = format!("{m} /api/v1/households/{{slug}}/{pl}{p}");
            assert_eq!(class(&key), open.then_some(Access::Token(scope)), "[B7] {key}");
            if open {
                expected.insert(key);
            }
        }
    }
    for (key, want) in OWN {
        assert_eq!(class(key), Some(*want), "[B7] {key}");
    }
    // And nothing on a type beyond that, links aside.
    for e in ts.routes.iter().filter(|e| TYPES.iter().any(|(_, pl)| e.path.starts_with(&format!("/api/v1/households/{{slug}}/{pl}")))) {
        let key = format!("{} {}", e.method, e.path);
        assert!(expected.contains(&key) || e.path.ends_with("/links"), "[B7] {key} isn't in the spec");
    }
    for (m, p) in [("GET", "/api/v1/nosuch"), ("POST", "/api/v1/households/home/nosuch"), ("DELETE", "/api/v1/households/home/wallets"), ("GET", "/api/v1/households/home/share"), ("POST", "/api/v1/households/home/utxos")] {
        let r = ts.send(m, p, b(&w.owner), None).await;
        assert!(r.code() == 404 || r.code() == 405, "[B7] {m} {p} answered {}", r.code());
    }
    let n = route_class_sweep(ts, "home", &w.member, &w.admin).await;
    println!("[B7] {n} checks over {} routes", ts.routes.len());
    assert!(n >= 300, "[B19] the route-class sweep made only {n} checks");
}

#[tokio::test]
async fn inv_tokens_cant_become_people() {
    let w = world();
    let ts = &w.ts;
    let made = make_all(ts, b(&w.owner), "home", "household", 1).await;
    let ops = operations(ts, b(&w.owner), "home").await;
    let (_, api) = ts.mint(&w.owner, "api", &["read", "draft", "write"], &["*"], &["private", "household"]);
    let (_, agent) = ts.mint(&w.owner, "mcp", &["read", "draft"], &["*"], &["private", "household"]);
    let (_, peer) = ts.mint(&w.owner, "peer_app", &["read"], &["*"], &["private", "household"]);
    let mut n = 0;
    for e in ts.routes.iter().filter(|e| matches!(e.access, Access::Session | Access::Admin)) {
        let body = (e.method != "GET" && e.method != "DELETE").then(|| json!({}));
        for (who, tok) in [("api", &api), ("mcp", &agent), ("peer_app", &peer)] {
            let r = ts.send(e.method.as_str(), &fill(&e.path, &[("slug", "home")]), Cred::Bearer(tok), body.as_ref()).await;
            assert!(r.code() == 401 || r.code() == 403, "[B6] a {who} token reached {} {}: {}", e.method, e.path, r.code());
            n += 1;
        }
    }
    // Agents only draft: every write that would work for a person is refused.
    let before = tally(ts);
    let mut writes: Vec<(&str, String, Option<Value>)> = ops.iter().map(|(_, p, body)| ("POST", base("home", p), Some(body.clone()))).collect();
    for (t, i) in &made {
        let one = url("home", t, i);
        writes.extend(body_for(t, 9).map(|v| ("POST", base("home", plural(t)), Some(v))));
        if let Some(mut v) = edit_for(t) {
            v["expected_version"] = json!(version(ts, t, i));
            writes.push(("PATCH", one.clone(), Some(v)));
        }
        if answers(t).2 {
            writes.push(("DELETE", one.clone(), None));
            writes.push(("DELETE", format!("{one}?hard=true"), None));
            writes.push(("POST", format!("{one}/restore"), Some(json!({}))));
        }
        writes.push(("POST", format!("{one}/links"), Some(json!({"ref": "cypherlog:item:1"}))));
    }
    for (m, p, body) in &writes {
        for (who, tok) in [("mcp", &agent), ("peer_app", &peer)] {
            let r = ts.send(m, p, Cred::Bearer(tok), body.as_ref()).await;
            assert_eq!(r.code(), 403, "[B6] a {who} token {m} {p}: {}", text(&r));
            n += 1;
        }
    }
    // It may draft what people create and edit, and can't approve it.
    let mut drafted = 0;
    for (t, i) in &made {
        for v in [body_for(t, 10).filter(|_| *t != "tax_profile").map(|c| json!({"record_type": t, "content": c})), edit_for(t).map(|c| json!({"record_type": t, "target_id": i, "content": c}))].into_iter().flatten() {
            let r = ts.post(&base("home", "drafts"), Cred::Bearer(&agent), &v).await;
            assert_eq!(r.code(), 201, "[B6] mcp draft {v}: {}", text(&r));
            let r = ts.post(&base("home", &format!("drafts/{}/done", id(&r.json))), Cred::Bearer(&agent), &json!({})).await;
            assert_eq!(r.code(), 403, "[B6] an mcp token approved its own {t} draft");
            drafted += 1;
        }
    }
    assert_eq!(drafted, 4 + 8);
    assert_eq!(tally(ts), before, "[B6] an agent token changed a record");
    // Over MCP, NoMoXcel's tools only read.
    let list = ts.post("/mcp", Cred::Bearer(&agent), &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})).await;
    let tools: Vec<&str> = list.json["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(["list_records", "portfolio", "create_draft"].iter().all(|t| tools.contains(t)), "{tools:?}");
    assert!(!tools.iter().any(|t| *t != "create_draft" && ["create", "update", "edit", "set", "delete", "assign", "spend", "transfer", "undo", "share", "import", "approve"].iter().any(|v| t.contains(v))), "[B6] {tools:?}");
    let (bad, out) = mcp(ts, &agent, "list_records", json!({"household": "home", "type": "utxo", "filters": {"status": "moved"}})).await;
    assert!(!bad && out.contains("\"moved\""), "{out}");
    let (bad, out) = mcp(ts, &agent, "portfolio", json!({"household": "home"})).await;
    assert!(!bad && out.contains("held_sats"), "{out}");
    // A key with write can write, and can't delete for good unless a person: the refusals are about
    // the kind of key.
    for (_, p, body) in &ops {
        let r = ts.post(&base("home", p), Cred::Bearer(&api), body).await;
        assert!(r.code() < 300, "{p}: {}", text(&r));
    }
    println!("[B6] {n} checks");
    assert!(n >= 150, "[B19] only {n} token checks ran");
}

#[tokio::test]
async fn inv_cookie_writes_need_origin() {
    let w = world();
    let ts = &w.ts;
    let made = make_all(ts, b(&w.owner), "home", "household", 1).await;
    let ck = format!("{}={}", ts.state.cfg.session_cookie(), w.owner.session);
    let mut writes: Vec<(&str, String, Value)> = operations(ts, b(&w.owner), "home").await.into_iter().map(|(_, p, v)| ("POST", base("home", &p), v)).collect();
    let ops = writes.clone();
    for (t, i) in &made {
        let one = url("home", t, i);
        writes.extend(body_for(t, 5).map(|v| ("POST", base("home", plural(t)), v)));
        if edit_for(t).is_some() {
            writes.push(("PATCH", one.clone(), json!({"expected_version": 1})));
        }
        if answers(t).2 {
            writes.push(("DELETE", one.clone(), json!({})));
            writes.push(("POST", format!("{one}/restore"), json!({})));
        }
        writes.push(("POST", format!("{one}/links"), json!({"ref": "cypherlog:item:1"})));
        writes.push(("DELETE", format!("{one}/links?ref=cypherlog:item:1"), json!({})));
    }
    writes.push(("POST", base("home", "share"), json!({"visibility": "private", "types": ["savings_goal"]})));
    let bad: [(&str, &str, Option<&str>); 5] = [
        ("no Origin", "application/json", None),
        ("a foreign Origin", "application/json", Some("https://evil.example")),
        ("Origin null", "application/json", Some("null")),
        ("text/plain", "text/plain", Some(ORIGIN)),
        ("a form", "application/x-www-form-urlencoded", Some(ORIGIN)),
    ];
    let before = tally(ts);
    let send = |m: &'static str, p: String, body: Value, kind: String, origin: Option<String>| {
        let ck = ck.clone();
        async move {
            let mut headers = vec![("cookie", ck.as_str()), ("content-type", kind.as_str())];
            headers.extend(origin.as_deref().map(|o| ("origin", o)));
            ts.send_with(m, &p, &headers, Some(body.to_string().as_bytes())).await
        }
    };
    let mut n = 0;
    for (m, p, body) in &writes {
        for (what, kind, origin) in bad {
            let r = send(m, p.clone(), body.clone(), kind.into(), origin.map(str::to_string)).await;
            assert_eq!(r.code(), 403, "[B11] a cookie {m} {p} with {what} answered {}", r.code());
            n += 1;
        }
    }
    assert_eq!(tally(ts), before, "[B11] a refused cookie write changed a record");
    // Done right, each operation works.
    for (m, p, body) in ops {
        let r = send(m, p.clone(), body, "application/json".into(), Some(ORIGIN.into())).await;
        assert!(r.code() < 300, "{p}: {}", text(&r));
    }
    println!("[B11] {n} refused");
    assert!(n >= 250, "[B19] only {n} cookie writes were tried");
}
