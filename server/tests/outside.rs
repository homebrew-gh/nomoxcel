//! [B14] The server's own code reaches out to nobody but for prices, through the shared crate, and for lookups on the
//! person's own Mempool; and the agent tools work over stdio (SCHEMA §5).

mod common;
use common::*;

#[test]
fn no_code_reaches_out() {
    let mut left = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
    let mut files = 0;
    while let Some(p) = left.pop() {
        if p.is_dir() {
            left.extend(std::fs::read_dir(p).unwrap().flatten().map(|f| f.path()));
            continue;
        }
        let mut text = std::fs::read_to_string(&p).unwrap();
        if p.ends_with("import/zip.rs") {
            // The importer checks what kind of event an export's lines are.
            text = text.replacen("const KIND: u16 = 30078;", "", 1);
        }
        if p.ends_with("src/chain.rs") {
            // The one exception: lookups on the person's own Mempool, whose requests are in
            // `tests/lookups.rs`. One client, one request, only to a checked address, no redirects.
            for (part, times) in [
                ("reqwest::Client::", 1),
                (".send()", 1),
                ("client.get(url)", 1),
                (".redirect(reqwest::redirect::Policy::none())", 1),
                (".resolve_to_addrs(&host, &at)", 1),
                (".no_proxy()", 1),
                ("!ip_allowed(ip) && (allow", 1),
                ("e.without_url()", 1),
                ("state.outbound", 0),
                ("st.outbound", 0),
            ] {
                assert_eq!(text.matches(part).count(), times, "[B14] chain.rs: {part}");
            }
            text = text.replace("reqwest", "").replace("outbound", "");
        }
        if p.ends_with("src/setup.rs") {
            // The bitcoin library works out addresses there; it has no network code.
            for line in ["use bitcoin::secp256k1::{Secp256k1, VerifyOnly};", "use bitcoin::{base58, Network};"] {
                assert_eq!(text.matches(line).count(), 1, "[B14] setup.rs: {line}");
                text = text.replace(line, "");
            }
        }
        if p.ends_with("src/prices.rs") {
            // Prices are asked for through the crate, which names the hosts; `tests/prices.rs` has the
            // requests. This file adds one path, which no one's data goes into.
            assert_eq!(text.matches("prices.ask(").count(), 1, "[B14] another request");
            assert!(text.contains(r#"const HISTORY: &str = "/api/v1/historical-price?currency=USD";"#) && text.contains("prices.mempools(HISTORY)"), "[B14]");
        } else if !p.ends_with("src/lib.rs") {
            assert!(!text.contains("bitcoin::") && !text.contains("Prices"), "[B14] {} could ask for more than prices", p.display());
        }
        for word in ["http://", "https://", "ws://", "wss://", "TcpStream", "reqwest", "EventBuilder", "outbound", "30078"] {
            assert!(!text.contains(word), "[B14] {} mentions {word}", p.display());
        }
        files += 1;
    }
    assert!(files >= 20, "[B19] only {files} files read");
}

/// An import works from the zip alone: it asks no relay and no other server, now or later.
#[tokio::test(flavor = "multi_thread")]
async fn inv_import_makes_no_requests() {
    use common::export::{generated, odd, Size};
    let w = world();
    let mut z = generated(&w.owner.keys, 41, &Size { coins: 10, sales: 3, transfers: 2 }).0;
    odd(&mut z);
    for q in ["?dry_run=true", "", ""] {
        assert_eq!(import(&w.ts, &w.owner, &z.zip(), q).await.json["status"], json!("ok"));
    }
    // `no_code_reaches_out` reads the importer's source too; what is left is work queued for later.
    assert_eq!(w.ts.count("SELECT count(*) FROM jobs"), 0, "[B14] an import queued a job");
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_tools_work_over_stdio() {
    use std::io::Write;
    use std::process::Stdio;
    let w = world();
    make_all(&w.ts, b(&w.owner), "home", "household", 1).await;
    assert_eq!(w.ts.count("SELECT count(*) FROM jobs"), 0, "[B14] a record write queued a job");
    let (_, tok) = w.ts.mint(&w.owner, "mcp", &["read", "draft"], &["*"], &["private", "household"]);
    let (_, _, dir) = w.ts.stop();
    let mut c = std::process::Command::new(env!("CARGO_BIN_EXE_nomoxcel"))
        .args(["mcp", "--data", dir.path().to_str().unwrap()])
        .env("NOMOXCEL_MCP_TOKEN", &tok)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let calls = [
        ("list_records", json!({"household": "home", "type": "utxo", "filters": {"status": "moved"}}), "\\\"status\\\":\\\"moved\\\""),
        ("portfolio", json!({"household": "home"}), "\\\"held_sats\\\":229700"),
    ];
    let mut stdin = c.stdin.take().unwrap();
    for (n, (tool, args, _)) in calls.iter().enumerate() {
        writeln!(stdin, "{}", json!({"jsonrpc": "2.0", "id": n, "method": "tools/call", "params": {"name": tool, "arguments": args}})).unwrap();
    }
    drop(stdin);
    let out = c.wait_with_output().unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), calls.len(), "{text} {}", String::from_utf8_lossy(&out.stderr));
    for (l, (tool, _, want)) in lines.iter().zip(&calls) {
        assert!(l.contains(want) && !l.contains("\"isError\":true"), "{tool}: {l}");
    }
}
