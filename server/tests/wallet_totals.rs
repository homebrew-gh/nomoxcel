//! What another app's key reads: each wallet's sats, for its own person, and nothing else
//! (SCHEMA §3.5).

mod common;
use common::*;

const PATH: &str = "/api/v1/wallet-totals";

#[tokio::test]
async fn a_key_reads_its_persons_wallet_totals_and_nothing_else() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let mine = wallet(ts, me, "home", "private", "Mine").await;
    let empty = wallet(ts, me, "home", "household", "Empty").await;
    coin(ts, me, "home", "household", &cold, &[400_000], 0).await;
    coin(ts, max, "home", "household", &cold, &[50_000], 0).await;
    coin(ts, me, "home", "private", &mine, &[7_000], 0).await;
    // A private coin in a shared wallet is its owner's alone.
    coin(ts, me, "home", "private", &cold, &[3_000], 0).await;

    let key = |who: &Person, scope: &str, vis: &[&str]| ts.mint(who, "peer_app", &[scope], &["*"], vis).1;
    let both = ["private", "household"];
    let (olive, theirs) = (key(&w.owner, "peer", &both), key(&w.member, "peer", &both));
    let read = |tok: String| async move {
        let r = ts.get(PATH, Cred::Bearer(&tok)).await;
        assert_eq!(r.code(), 200, "{}", text(&r));
        r.json["wallets"].as_array().unwrap().iter().map(|v| (v["name"].as_str().unwrap().to_string(), v["held_sats"].as_u64().unwrap())).collect::<Vec<_>>()
    };
    let named = |l: &[(&str, u64)]| l.iter().map(|(n, s)| (n.to_string(), *s)).collect::<Vec<_>>();
    assert_eq!(read(olive.clone()).await, named(&[("Cold", 453_000), ("Empty", 0), ("Mine", 7_000)]));
    assert_eq!(read(theirs).await, named(&[("Cold", 450_000), ("Empty", 0)]), "[B2]");
    assert_eq!(read(key(&w.owner, "peer", &["household"])).await, named(&[("Cold", 450_000), ("Empty", 0)]), "[B2] a key for shared records");

    // The same sats as NoMoXcel's own totals.
    let all = get(ts, me, "home", "portfolio").await;
    let own: Vec<_> = all["by_wallet"].as_array().unwrap().iter().map(|v| (v["name"].as_str().unwrap().to_string(), v["held_sats"].as_u64().unwrap())).collect();
    assert_eq!(own, named(&[("Cold", 453_000), ("Mine", 7_000)]));

    // Exactly these fields, so no address, transaction or cost gets out.
    let r = ts.get(PATH, Cred::Bearer(&olive)).await;
    let first = r.json["wallets"][0].as_object().unwrap();
    assert_eq!(first.keys().map(String::as_str).collect::<std::collections::BTreeSet<_>>(), ["archived", "held_sats", "name", "ref", "shared_sats", "url", "visibility"].into());
    assert_eq!((&first["ref"], &first["visibility"], &first["archived"]), (&json!(format!("nomoxcel:wallet:{cold}")), &json!("household"), &json!(false)));
    // What the rest of the household may be told: without the private coin in the shared wallet.
    assert_eq!((&first["held_sats"], &first["shared_sats"]), (&json!(453_000), &json!(450_000)), "[B2]");

    // The key opens this and no other read; no other kind of caller opens this.
    for p in [base("home", "wallets"), base("home", "portfolio"), base("home", "utxos"), "/api/v1/btc/price".into(), format!("/api/v1/cards/nomoxcel:wallet:{cold}")] {
        assert_eq!(ts.get(&p, Cred::Bearer(&olive)).await.code(), 403, "[B7] {p}");
    }
    assert_eq!(ts.get(PATH, me).await.code(), 403);
    assert_eq!(ts.get(PATH, Cred::Bearer(&key(&w.owner, "read", &both))).await.code(), 403);
    let api = ts.mint(&w.owner, "api", &["read", "write"], &["*"], &both).1;
    assert_eq!(ts.get(PATH, Cred::Bearer(&api)).await.code(), 403);

    // An archived wallet still counts, and says so; a deleted one is gone.
    let v = version(ts, "wallet", &cold);
    assert_eq!(ts.send("PATCH", &url("home", "wallet", &cold), me, Some(&json!({"is_archived": true, "expected_version": v}))).await.code(), 200);
    assert_eq!(ts.delete(&url("home", "wallet", &empty), me).await.code(), 204);
    let r = ts.get(PATH, Cred::Bearer(&olive)).await;
    assert_eq!((&r.json["wallets"][0]["archived"], &r.json["wallets"][0]["held_sats"]), (&json!(true), &json!(453_000)));
    assert_eq!(read(olive.clone()).await, named(&[("Cold", 453_000), ("Mine", 7_000)]));

    // Revoked, it stops at once.
    let list = ts.get("/api/v1/auth/tokens", me).await;
    for t in list.json["tokens"].as_array().unwrap().iter().filter(|t| t["kind"] == "peer_app") {
        assert!(ts.delete(&format!("/api/v1/auth/tokens/{}", id(t)), me).await.code() < 300);
    }
    assert_eq!(ts.get(PATH, Cred::Bearer(&olive)).await.code(), 401);
}
