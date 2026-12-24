//! `docs/openapi.json` lists every route with its credential, and fails when it and the server's
//! routes drift (B §6, SCHEMA §3). After changing routes, rewrite it with:
//! `NOMOXCEL_WRITE_OPENAPI=1 cargo test --test openapi`.

mod common;
use common::*;
use homebrew_server::testkit::{openapi_doc, openapi_drift};

/// A one-line summary for each route.
fn describe(m: &str, path: &str) -> String {
    let rest = path.trim_start_matches("/api/v1");
    let parts: Vec<&str> = rest.trim_start_matches('/').split('/').collect();
    if parts.first() == Some(&"households") && parts.len() >= 3 {
        if let Some((t, _)) = TYPES.iter().find(|(_, p)| *p == parts[2]) {
            let t = t.replace('_', " ");
            return match (m, &parts[3..]) {
                ("GET", []) => format!("List {}, with the type's filters and paging", parts[2].replace('-', " ")),
                ("POST", []) if t == "spend" => "Sell coins, whole or in part: records the sale, its lots and their cost".into(),
                ("POST", []) if t == "transfer" => "Move coins between the person's own wallets, with change and a network fee".into(),
                ("POST", []) => format!("Create a {t} (a repeated external_id returns the existing one)"),
                ("GET", ["{id}"]) => format!("Read a {t}"),
                ("PATCH", ["{id}"]) => format!("Edit a {t}; expected_version must match, else 409"),
                ("DELETE", ["{id}"]) => format!("Delete a {t}: soft by default, ?hard=true removes it for good (people only); 409 while something uses it"),
                ("POST", ["{id}", "restore"]) => format!("Restore a soft-deleted {t}"),
                ("POST", ["{id}", "links"]) => format!("Link a {t} to another record"),
                ("DELETE", ["{id}", "links"]) => format!("Remove a link from a {t}"),
                ("POST", ["assign"]) => "Assign sats of one or more purchases to a new coin".into(),
                ("GET", ["{id}", "txid-suggestions"]) => "Payments to the coin's address, from the household's own Mempool only; saves nothing (people only)".into(),
                ("GET", ["{id}", "txid-check"]) => "Look up the coin's saved txid on the household's own Mempool only (people only)".into(),
                ("POST", ["{id}", "link"]) => "Set, correct or clear a coin's txid and output number".into(),
                ("POST", ["{id}", "correct-amount"]) => "Put a coin's amount right by changing the fee its purchases paid; 409 once it was in a sale or transfer".into(),
                ("POST", ["{id}", "split"]) => "Replace a coin that is really several with those, each taking a share of every purchase; 409 once it was in a sale or transfer, or has a txid".into(),
                ("POST", ["{id}", "setup", "preview"]) => "Read a wallet configuration, descriptor or extended public key and answer its first addresses; saves nothing (people only)".into(),
                ("PUT", ["{id}", "setup"]) => "Keep the wallet's public setup, sealed; no route ever answers it (people only, with current_password)".into(),
                ("DELETE", ["{id}", "setup"]) => "Forget the wallet's setup (people only)".into(),
                ("POST", ["{id}", "undo"]) => format!("Undo a {t}: everything as it was, or 409 when something happened to its coins since"),
                ("POST", ["batch"]) => "Create up to 1,000 purchases, all or none".into(),
                _ => String::new(),
            };
        }
    }
    let known: &[(&str, &str, &str)] = &[
        ("GET", "/health", "Liveness"),
        ("GET", "/btc/price", "The last bitcoin price in USD, with its time and source"),
        ("GET", "/btc/mempool", "Whether lookups can be asked for, and where a browser opens the household's own Mempool"),
        ("GET", "/btc/history", "The bitcoin price each past day closed at, in USD"),
        ("GET", "/households/{slug}/wallet-setups", "Which wallets the caller has kept a setup for, never what it says (people only)"),
        ("POST", "/households/{slug}/catch-up", "Moves of recorded coins that aren't recorded yet, from the household's own Mempool only; saves nothing (people only)"),
        ("POST", "/households/{slug}/catch-up/{txid}", "Record one of those moves as a transfer, with the transaction's own amounts, fee and date (people only)"),
        ("GET", "/households/{slug}/watch", "Whether the caller has watching on, when it last checked, the marks on coins they can see and new payments (people only)"),
        ("PUT", "/households/{slug}/watch", "Turn watching the addresses of the caller's own held coins on or off; off forgets what was found (people only)"),
        ("POST", "/households/{slug}/watch/check", "Check now instead of at the next ten minutes (people only)"),
        ("POST", "/households/{slug}/watch/reviewed", "The first check was gone through: notices start; 409 before there was one (people only)"),
        ("DELETE", "/households/{slug}/watch/payments/{txid}/{vout}", "Take a new payment off the list; changes no record (people only)"),
        ("GET", "/households/{slug}/watch/moves/{txid}", "The transaction that spent a watched coin, matched to the records as catch-up does, from the household's own Mempool only; saves nothing (people only)"),
        ("GET", "/households", "The caller's households"),
        ("POST", "/households", "Create a household"),
        ("GET", "/households/{slug}/members", "A household's members and roles"),
        ("PATCH", "/households/{slug}/members/{user_id}", "Change a member's role (owner only)"),
        ("DELETE", "/households/{slug}/members/{user_id}", "Remove a member, or leave"),
        ("GET", "/households/{slug}/invitations", "Open invitations (owner only)"),
        ("POST", "/households/{slug}/invitations", "Invite someone (owner only)"),
        ("DELETE", "/households/{slug}/invitations/{id}", "Withdraw an invitation"),
        ("POST", "/invitations/accept", "Accept an invitation"),
        ("GET", "/households/{slug}/preferences", "The household's shared settings"),
        ("PUT", "/households/{slug}/preferences", "Replace the household's shared settings"),
        ("POST", "/auth/nostr/challenge", "A sign-in challenge for a Nostr key"),
        ("POST", "/auth/nostr/verify", "Sign in with a signed Nostr challenge"),
        ("POST", "/auth/login", "Sign in with a password"),
        ("POST", "/auth/logout", "Sign out"),
        ("POST", "/auth/password-reset", "Ask for a password reset email (always the same answer)"),
        ("POST", "/auth/password-reset/confirm", "Set a new password from a reset link"),
        ("POST", "/auth/email-verify/confirm", "Confirm an email address"),
        ("POST", "/auth/device/authorize", "Start pairing a device"),
        ("POST", "/auth/device/approve", "Approve a device pairing (signed in)"),
        ("POST", "/auth/device/token", "A paired device collects its token"),
        ("GET", "/auth/tokens", "The caller's API, MCP and peer tokens"),
        ("POST", "/auth/tokens", "Mint a token"),
        ("PATCH", "/auth/tokens/{id}", "Rename or narrow a token"),
        ("DELETE", "/auth/tokens/{id}", "Revoke a token"),
        ("GET", "/me/profile", "The caller's profile"),
        ("PATCH", "/me/profile", "Edit the caller's profile (credential changes need step-up)"),
        ("GET", "/me/nostr-keys", "The caller's Nostr keys"),
        ("POST", "/me/nostr-keys", "Add a Nostr key (step-up)"),
        ("DELETE", "/me/nostr-keys/{pubkey}", "Remove a Nostr key (step-up)"),
        ("GET", "/me/devices", "Trusted devices"),
        ("DELETE", "/me/devices/{id}", "Forget a trusted device"),
        ("GET", "/households/{slug}/search", "Search the records the caller can see"),
        ("GET", "/records/{ref}", "Read any record by its ref"),
        ("GET", "/households/{slug}/changes", "The change feed for sync, from a cursor (410 means resync)"),
        ("GET", "/households/{slug}/drafts", "The caller's drafts"),
        ("POST", "/households/{slug}/drafts", "Propose a create or an edit (agents only draft)"),
        ("PUT", "/households/{slug}/drafts/{id}", "Change a draft"),
        ("DELETE", "/households/{slug}/drafts/{id}", "Discard a draft"),
        ("POST", "/households/{slug}/drafts/{id}/done", "Approve a draft: a person applies it"),
        ("GET", "/cards/{ref}", "A record's card"),
        ("POST", "/cards", "Cards for many refs; hidden ones are left out"),
        ("GET", "/links", "A record's links and the records that link to it"),
        ("POST", "/backlinks", "Another suite app says one of its records links here"),
        ("GET", "/peer-cards", "Cards from the suite's other apps"),
        ("GET", "/me/peer-tokens", "Tokens for reaching the suite's other apps"),
        ("POST", "/me/peer-tokens", "Store a token for another suite app"),
        ("DELETE", "/me/peer-tokens/{id}", "Forget a peer token"),
        ("GET", "/me/notifications/channels", "Notification channels"),
        ("POST", "/me/notifications/channels", "Add a notification channel"),
        ("PATCH", "/me/notifications/channels/{id}", "Change a channel's events or label"),
        ("DELETE", "/me/notifications/channels/{id}", "Remove a channel"),
        ("POST", "/me/notifications/channels/{id}/test", "Send a test notice"),
        ("POST", "/me/notifications/channels/{id}/verify", "Confirm a channel with its test code"),
        ("GET", "/notifications/nostr-sender", "The server's notification key"),
        ("GET", "/admin/credentials", "Server credentials (admin)"),
        ("POST", "/admin/credentials", "Add a server credential (admin)"),
        ("PUT", "/admin/credentials/{id}", "Replace a server credential (admin)"),
        ("DELETE", "/admin/credentials/{id}", "Remove a server credential (admin)"),
        ("POST", "/households/{slug}/share", "Share or unshare many of the caller's own records at once"),
        ("POST", "/households/{slug}/files", "Upload a file (the shared crate's; no NoMoXcel record takes one)"),
        ("POST", "/households/{slug}/import/export-zip", "Import the old app's Export everything zip (household owner, signed in): ?dry_run=true writes nothing; ?accept_missing=<d tag>, repeated, goes on without a missing part"),
        ("GET", "/households/{slug}/import/runs", "The caller's own imports, newest first"),
        ("GET", "/households/{slug}/import/runs/{id}", "One of the caller's own imports, with its report"),
        ("GET", "/households/{slug}/portfolio", "Held sats, coins, cost and coins without a txid: in total, by wallet, fund and person (?wallet_id, ?fund_id or none, ?year, ?owner)"),
        ("GET", "/wallet-totals", "The sats held in each wallet the key's person can see, for another app's key only"),
    ];
    if path == "/mcp" {
        return "MCP over HTTP (JSON-RPC), for MCP tokens only".into();
    }
    known.iter().find(|(km, kp, _)| *km == m && *kp == rest).map(|(_, _, s)| s.to_string()).unwrap_or_default()
}

fn file() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/openapi.json")
}

#[tokio::test]
async fn openapi_matches_routes() {
    let w = world();
    let app = nomoxcel::app();
    let doc = openapi_doc(&app, &w.ts.routes, describe);
    if std::env::var("NOMOXCEL_WRITE_OPENAPI").is_ok() {
        std::fs::write(file(), serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
    }
    let stored: Value = serde_json::from_str(&std::fs::read_to_string(file()).expect("docs/openapi.json is missing")).expect("docs/openapi.json isn't JSON");
    let drift = openapi_drift(&stored, &w.ts.routes);
    assert!(drift.is_empty(), "docs/openapi.json and the routes drift:\n{}", drift.join("\n"));
    // Every operation says what it does.
    let mut n = 0;
    for (p, ops) in stored["paths"].as_object().unwrap() {
        for (m, op) in ops.as_object().unwrap() {
            assert!(op["summary"].as_str().is_some_and(|s| !s.is_empty() && !s.starts_with(&m.to_uppercase())), "{m} {p} has no summary");
            n += 1;
        }
    }
    assert_eq!(n, w.ts.routes.len());
    // The drift check notices a missing route, an extra one, and a changed credential.
    let mut broken = stored.clone();
    broken["paths"].as_object_mut().unwrap().remove("/api/v1/households/{slug}/wallets");
    broken["paths"]["/api/v1/nosuch"] = json!({"get": {"x-access": "public"}});
    broken["paths"]["/api/v1/households/{slug}/portfolio"]["get"]["x-access"] = json!("public");
    assert_eq!(openapi_drift(&broken, &w.ts.routes).len(), 2 + 2 + 1);
}
