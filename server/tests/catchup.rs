//! Catching up after moves (SCHEMA §6.3, §6.4), on a made-up chain served by a
//! pretend Mempool. The wallets are published test keys (Caravan's fixtures, BIPs 84 and 86); nobody
//! has coins there.

mod common;
use common::mempool::Mempool;
use common::*;
use homebrew_server::testkit::PASSWORD;
use nomoxcel::prices::Prices;
use nomoxcel::setup::{self, Setup};
use std::collections::BTreeMap;

const A2: &str = "xpub6DcqYQxnbefzFkaRBK63FSE2GzNuNnNhFGw1xV9RioVG7av6r3JDf1aELqBSq5gt5487CtNxvVtaiJjQU2HQWzgG5NzLyTPbYav6otW8qEc";
const B2: &str = "xpub6EwJjKaiocGvqSuM2jRZSuQ9HEddiFUFu9RdjE47zG7kXVNDQpJ3GyvskwYiLmvU4SBTNZyv8UH53QcmFEE23YwozE61V3dwzZJEFQr6H2b";
const ZPUB: &str = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const XPUB86: &str = "xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ";

fn vault_file() -> String {
    json!({
        "name": "Test vault", "addressType": "P2WSH", "network": "mainnet", "quorum": {"requiredSigners": 2, "totalSigners": 2}, "startingAddressIndex": 0,
        "extendedPublicKeys": [{"name": "one", "bip32Path": "m/48'/0'/100'/2'", "xpub": A2, "xfp": "f57ec65d"}, {"name": "two", "bip32Path": "Unknown", "xpub": B2}],
    })
    .to_string()
}
fn body(text: &str) -> Value {
    json!({"text": text, "current_password": PASSWORD})
}

struct Scene {
    w: World,
    m: Mempool,
}
impl Scene {
    fn new() -> Self {
        let m = Mempool::default();
        Scene { w: world_with(nomoxcel::app_on(Prices::new(None, true), m.chain(Some("http://own.local:8999")))), m }
    }
    fn me(&self) -> Cred<'_> {
        b(&self.w.owner)
    }
    async fn wallet(&self, name: &str) -> String {
        wallet(&self.w.ts, self.me(), "home", "household", name).await
    }
    async fn setup(&self, wallet: &str, text: &str) -> Resp {
        self.w.ts.send("PUT", &base("home", &format!("wallets/{wallet}/setup")), self.me(), Some(&body(text))).await
    }
    async fn vault(&self) -> String {
        let v = self.wallet("Vault").await;
        assert_eq!(self.setup(&v, &vault_file()).await.code(), 200);
        v
    }
    /// A purchase of `gross`, held as a coin of `gross - fee` at this address.
    async fn coin(&self, wallet: &str, gross: u64, fee: u64, address: Option<&str>, more: Value) -> Value {
        let p = buy(&self.w.ts, self.me(), "home", "household", gross, json!({"price_usd_per_btc": "43210.98"})).await;
        let mut b = json!({"purchases": [{"purchase_id": p["id"], "gross_sats": gross}], "fees_sats": fee, "wallet_id": wallet, "address": address, "received_date": "2020-02-03"});
        b.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        made(&self.w.ts, self.me(), "home", "utxos/assign", b).await
    }
    async fn look(&self) -> Value {
        self.look_as(json!({"again": true})).await
    }
    async fn look_as(&self, body: Value) -> Value {
        let r = self.w.ts.post(&base("home", "catch-up"), self.me(), &body).await;
        assert_eq!(r.code(), 200, "{}", text(&r));
        r.json
    }
    async fn fresh(&self, id: &str) -> Value {
        get(&self.w.ts, self.me(), "home", &format!("utxos/{id}")).await
    }
    /// The request the app makes of a move as it was offered, with `wallet` for outputs in no known one.
    async fn plan(&self, mv: &Value, wallet: &str) -> Value {
        let mut inputs = vec![];
        for i in mv["inputs"].as_array().unwrap() {
            inputs.push(match i["utxo_id"].as_str() {
                Some(id) => input(&self.fresh(id).await),
                None => Value::Null,
            });
        }
        let side = |role: &str| mv["outputs"].as_array().unwrap().iter().find(|o| o["role"] == role).map(|o| json!({"vout": o["vout"], "wallet_id": o["wallet_id"].as_str().unwrap_or(wallet)}));
        json!({"inputs": inputs, "destination": side("destination"), "change": side("change")})
    }
    async fn approve(&self, txid: &str, body: &Value) -> Resp {
        self.w.ts.post(&base("home", &format!("catch-up/{txid}")), self.me(), body).await
    }
    async fn held(&self) -> Vec<Value> {
        get(&self.w.ts, self.me(), "home", "utxos?limit=200").await["utxos"].as_array().unwrap().iter().filter(|u| u["status"] == "held").cloned().collect()
    }
    async fn totals(&self) -> Value {
        get(&self.w.ts, self.me(), "home", "portfolio").await
    }
}
fn at(s: &Setup, branch: usize, i: u32) -> String {
    s.address(branch, i).unwrap()
}
fn lots(coins: &[Value]) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    for l in coins.iter().flat_map(|c| c["lots"].as_array().unwrap()) {
        *out.entry(l["purchase_id"].as_str().unwrap().to_string()).or_default() += l["sats"].as_u64().unwrap() + l["fees_sats"].as_u64().unwrap_or(0);
    }
    out
}

/// Two moves in a row: two wallets combined into a third, then on to a multisig vault. With
/// only the vault's setup, and with everyone's.
#[tokio::test(flavor = "multi_thread")]
async fn two_wallets_into_one_into_a_vault() {
    for everyone in [false, true] {
        let s = Scene::new();
        let (za, zb, zs, zv) = (setup::read(ZPUB, None).unwrap(), setup::read(XPUB86, Some("taproot")).unwrap(), setup::read(XPUB86, Some("segwit")).unwrap(), setup::read(&vault_file(), None).unwrap());
        let (a, z, single) = (s.wallet("A").await, s.wallet("B").await, s.wallet("Single").await);
        let mut took = vec![];
        for i in 0..26u32 {
            let (w, x) = if i % 2 == 0 { (&a, at(&za, 0, i)) } else { (&z, at(&zb, 0, i)) };
            let sats = 100_000 + u64::from(i) * 7;
            s.coin(w, sats + 300, 300, Some(&x), json!({})).await;
            took.push((s.m.pays(&x, sats), x, sats));
        }
        let total: u64 = took.iter().map(|t| t.2).sum();
        let ins: Vec<(&(String, u32), &str, u64)> = took.iter().map(|(o, x, v)| (o, x.as_str(), *v)).collect();
        let join = s.m.tx(&ins, &[(&at(&zs, 0, 0), total - 4000)]);
        let up = s.m.tx(&[(&(join.clone(), 0), &at(&zs, 0, 0), total - 4000)], &[(&at(&zv, 0, 0), total - 4600)]);
        let vault = s.vault().await;
        if everyone {
            assert_eq!(s.setup(&a, ZPUB).await.code(), 200);
            for (w, kind) in [(&z, "taproot"), (&single, "segwit")] {
                let mut b = body(XPUB86);
                b["address_type"] = json!(kind);
                assert_eq!(s.w.ts.send("PUT", &base("home", &format!("wallets/{w}/setup")), s.me(), Some(&b)).await.code(), 200);
            }
        }
        let (before, basis, bought) = (s.held().await, s.totals().await, lots(&s.held().await));
        let seen = s.look().await;
        assert_eq!((&seen["status"], &seen["complete"]), (&json!("ok"), &json!(true)));
        let moves = seen["moves"].as_array().unwrap();
        assert_eq!(moves.iter().map(|m| m["txid"].as_str().unwrap()).collect::<Vec<_>>(), [&join, &up]);
        assert_eq!((&moves[0]["unsure"], moves[0]["inputs"].as_array().unwrap().len()), (&json!([]), 26));
        assert_eq!(moves[1]["unsure"], json!(["waits"]));
        assert_eq!(moves[0]["outputs"][0]["wallet_id"], if everyone { json!(single) } else { Value::Null });
        assert_eq!((&seen["unexplained"], seen["wallets"].as_array().unwrap().iter().find(|x| x["wallet_id"] == json!(vault)).unwrap()["sats"].as_u64()), (&json!([]), Some(total - 4600)));
        assert_eq!(s.held().await, before, "looking saves nothing");

        // The second can't go first.
        assert!(s.approve(&up, &s.plan(&moves[1], &vault).await).await.code() >= 400);
        let plan = s.plan(&moves[0], &single).await;
        let r = s.approve(&join, &plan).await;
        assert_eq!(r.code(), 201, "{}", text(&r));
        // [N10] Twice is once.
        let again = s.approve(&join, &plan).await;
        assert_eq!((again.code(), &again.json["transfer"]["id"]), (200, &r.json["transfer"]["id"]));
        let next = s.look_as(json!({})).await;
        let moves = next["moves"].as_array().unwrap();
        assert_eq!((moves.len(), &moves[0]["unsure"], &moves[0]["inputs"][0]["match"]), (1, &json!([]), &json!("outpoint")));
        assert_eq!(s.approve(&up, &s.plan(&moves[0], &single).await).await.code(), 201);
        assert_eq!(s.look_as(json!({})).await["moves"], json!([]));

        let held = s.held().await;
        assert_eq!((held.len(), &held[0]["txid"], &held[0]["vout"], &held[0]["wallet_id"], &held[0]["amount_sats"]), (1, &json!(up), &json!(0), &json!(vault), &json!(total - 4600)));
        assert_eq!((held[0]["address"].as_str().unwrap(), &held[0]["received_date"]), (at(&zv, 0, 0).as_str(), &json!("2026-01-01")));
        // [N3, N6] Every purchase is still behind it, and it cost what it cost.
        assert_eq!(lots(&held).keys().collect::<Vec<_>>(), bought.keys().collect::<Vec<_>>());
        let after = s.totals().await;
        // The fee's sats take their own cost with them, as in every recorded transfer (N6). M12's bar
        // says the total basis stays exactly what it was: a known difference, left as it is.
        let cost = |sats: u64| format!("{:.2}", sats as f64 * 43_210.98 / 1e8);
        assert_eq!((&basis["invested_usd"], &after["invested_usd"]), (&json!(cost(total)), &json!(cost(total - 4600))));
        assert_eq!(after["held_sats"].as_u64(), Some(total - 4600));
        assert_eq!(s.w.ts.count("SELECT count(*) FROM utxos WHERE txid IS NULL"), 0, "[N13] each coin that went in has its proof");
        assert_eq!(problems(&s.w.ts), Vec::<String>::new());

        // [N4] Undone, the last first, it is as it was, and can be approved again.
        for t in [&up, &join] {
            let id: String = s.w.ts.sql(|c| c.query_row("SELECT id FROM transfers WHERE external_id = ?1 AND deleted_utc IS NULL", [format!("catch-up:{t}")], |r| r.get(0)).unwrap());
            assert_eq!(s.w.ts.post(&base("home", &format!("transfers/{id}/undo")), s.me(), &json!({})).await.code(), 200);
        }
        assert_eq!((s.held().await.len(), lots(&s.held().await)), (26, bought));
        let seen = s.look_as(json!({})).await;
        assert_eq!(seen["moves"].as_array().unwrap().len(), 2);
        let r = s.approve(&join, &s.plan(&seen["moves"][0], &single).await).await;
        assert_eq!(r.code(), 201, "{}", text(&r));
        assert_eq!(problems(&s.w.ts), Vec::<String>::new());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn change_funds_and_unknown_outputs_are_the_persons_to_settle() {
    let s = Scene::new();
    let (old, zv) = (s.wallet("Old").await, setup::read(&vault_file(), None).unwrap());
    let vault = s.vault().await;
    let fund = id(&made(&s.w.ts, s.me(), "home", "funds", json!({"name": "F", "visibility": "household"})).await);
    let (x, y) = ("bc1qmadeup0address1", "bc1qmadeup0address2");
    let c = s.coin(&old, 50_000, 0, Some(x), json!({"fund_id": fund})).await;
    let d = s.coin(&old, 70_000, 0, Some(y), json!({})).await;
    let (p, q) = (s.m.pays(x, 50_000), s.m.pays(y, 70_000));
    let t = s.m.tx(&[(&p, x, 50_000), (&q, y, 70_000)], &[(&at(&zv, 0, 2), 90_000), ("bc1qmadeup0address3", 29_000)]);
    let mv = s.look().await["moves"][0].clone();
    assert_eq!((&mv["txid"], &mv["unsure"], &mv["network_fees_sats"]), (&json!(t), &json!(["unknown_output", "funds_differ"]), &json!(1000)));
    let plan = s.plan(&mv, &old).await;
    let refused = |r: Resp, field: &str| assert_eq!((r.code(), text(&r)), (400, format!("{{\"error\":\"validation error: {field}\"}}")));
    refused(s.approve(&t, &plan).await, "fund_id");
    let mut good = plan.clone();
    good["destination"]["fund_id"] = json!(fund);
    good["change"]["fund_id"] = Value::Null;
    let mut bad = good.clone();
    bad["change"] = Value::Null;
    refused(s.approve(&t, &bad).await, "change");
    let mut bad = good.clone();
    bad["change"]["vout"] = json!(0);
    refused(s.approve(&t, &bad).await, "vout");
    let mut bad = good.clone();
    bad["inputs"].as_array_mut().unwrap().pop();
    refused(s.approve(&t, &bad).await, "inputs");
    // The two coins the wrong way round.
    let mut bad = good.clone();
    bad["inputs"].as_array_mut().unwrap().reverse();
    refused(s.approve(&t, &bad).await, "amount_sats");
    let mut bad = good.clone();
    bad["inputs"][0]["expected_version"] = json!(99);
    assert_eq!(s.approve(&t, &bad).await.code(), 409);
    // Nothing of a refused one stayed, not even the txids.
    assert_eq!((s.fresh(&id(&c)).await, s.fresh(&id(&d)).await), (c, d));
    let r = s.approve(&t, &good).await;
    assert_eq!(r.code(), 201, "{}", text(&r));
    let t = &r.json["transfer"];
    assert_eq!((&t["destination"]["wallet_id"], &t["destination"]["fund_id"], &t["destination"]["amount_sats"], &t["destination"]["vout"]), (&json!(vault), &json!(fund), &json!(90_000), &json!(0)));
    assert_eq!((&t["change"]["wallet_id"], &t["change"]["fund_id"], &t["change"]["amount_sats"], &t["change"]["vout"]), (&json!(old), &Value::Null, &json!(29_000), &json!(1)));
    assert_eq!(problems(&s.w.ts), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_amount_a_little_off_is_corrected_first() {
    let s = Scene::new();
    let (old, zv) = (s.wallet("Old").await, setup::read(&vault_file(), None).unwrap());
    s.vault().await;
    let x = "bc1qmadeup0address1";
    let c = s.coin(&old, 50_000, 200, Some(x), json!({})).await;
    let p = s.m.pays(x, 49_500);
    let t = s.m.tx(&[(&p, x, 49_500)], &[(&at(&zv, 0, 0), 49_000)]);
    let mv = s.look().await["moves"][0].clone();
    assert_eq!((&mv["unsure"], &mv["inputs"][0]["amount_sats"]), (&json!(["amount_differs"]), &json!(49_500)));
    assert_eq!(text(&s.approve(&t, &s.plan(&mv, &old).await).await), r#"{"error":"validation error: amount_sats"}"#);
    let fix = |sats: u64, v: &Value| (base("home", &format!("utxos/{}/correct-amount", v["id"].as_str().unwrap())), json!({"amount_sats": sats, "expected_version": v["version"]}));
    let (u, b1) = fix(50_001, &c);
    assert_eq!(s.w.ts.post(&u, s.me(), &b1).await.code(), 400, "more than was bought");
    assert_eq!(s.w.ts.post(&u, b(&s.w.reader), &fix(49_500, &c).1).await.code(), 403);
    let (u, b1) = fix(49_500, &c);
    let r = s.w.ts.post(&u, s.me(), &b1).await;
    assert_eq!((r.code(), &r.json["amount_sats"], &r.json["fees_sats"], &r.json["lots"][0]["sats"]), (200, &json!(49_500), &json!(500), &json!(49_500)));
    assert_eq!(s.w.ts.post(&u, s.me(), &b1).await.code(), 409);
    assert_eq!(problems(&s.w.ts), Vec::<String>::new());
    let mv = s.look_as(json!({})).await["moves"][0].clone();
    assert_eq!(mv["unsure"], json!([]));
    let r = s.approve(&t, &s.plan(&mv, &old).await).await;
    assert_eq!(r.code(), 201);
    // A coin in a move stays as it is.
    let new = &r.json["transfer"]["destination"];
    let (u, b1) = fix(48_000, new);
    assert_eq!(s.w.ts.post(&u, s.me(), &b1).await.code(), 409);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_coin_with_another_txid_is_not_taken() {
    let s = Scene::new();
    let (old, zv) = (s.wallet("Old").await, setup::read(&vault_file(), None).unwrap());
    s.vault().await;
    let c = s.coin(&old, 50_000, 0, None, json!({"txid": txid(), "vout": 0})).await;
    let p = s.m.pays("bc1qmadeup0address1", 50_000);
    let t = s.m.tx(&[(&p, "bc1qmadeup0address1", 50_000)], &[(&at(&zv, 0, 0), 49_000)]);
    let seen = s.look().await;
    assert_eq!(seen["moves"], json!([]));
    assert_eq!((&seen["unexplained"][0]["txid"], &seen["unexplained"][0]["amount_sats"]), (&json!(t), &json!(49_000)), "shown, as nothing here explains it");
    let r = s.approve(&t, &json!({"inputs": [input(&c)], "destination": {"vout": 0, "wallet_id": old}})).await;
    assert_eq!(text(&r), r#"{"error":"validation error: txid"}"#);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_long_look_goes_on_where_it_left_off() {
    let s = Scene::new();
    let zv = setup::read(&vault_file(), None).unwrap();
    s.vault().await;
    // Payments whose own past takes more questions than one look may ask.
    for i in 0..40 {
        let ins: Vec<(String, u32)> = (0..50).map(|_| (s.m.pays("bc1qstranger", 1000).0, 1)).collect();
        let ins: Vec<(&(String, u32), &str, u64)> = ins.iter().map(|o| (o, "bc1qstranger", 1000)).collect();
        s.m.tx(&ins, &[(&at(&zv, 0, i), 49_000)]);
    }
    let first = s.look().await;
    assert_eq!((&first["status"], &first["complete"]), (&json!("ok"), &json!(false)));
    let n = s.m.asked().len();
    assert!(n < 1_800, "{n}");
    let mut looks = 1;
    while s.look_as(json!({})).await["complete"] == false {
        looks += 1;
        assert!(looks < 10);
    }
    s.m.asked();
    let last = s.look_as(json!({})).await;
    assert_eq!((last["wallets"][0]["sats"].as_u64(), last["wallets"][0]["coins"].as_u64()), (Some(49_000 * 40), Some(40)));
}

#[tokio::test(flavor = "multi_thread")]
async fn each_way_a_look_can_fail_has_its_own_answer() {
    let s = Scene::new();
    assert_eq!(s.look().await["status"], "no_setup");
    s.vault().await;
    s.m.0.lock().unwrap().down = true;
    assert_eq!(s.look().await["status"], "unreachable");
    let t = txid();
    let r = s.approve(&t, &json!({"inputs": [], "destination": {}})).await;
    assert_eq!((r.code(), &r.json["status"]), (200, &json!("unreachable")));
    s.m.0.lock().unwrap().down = false;
    assert_eq!(s.approve(&t, &json!({"inputs": [], "destination": {}})).await.json["status"], "not_found");
    // [B14] Always and only their own Mempool.
    let asked = s.m.asked();
    assert!(asked.len() > 2 && asked.iter().all(|u| u.starts_with("http://own.local:8999/")), "[B14]");
    let m = Mempool::default();
    let s = Scene { w: world_with(nomoxcel::app_on(Prices::new(None, true), m.chain(None))), m };
    s.vault().await;
    assert_eq!((s.look().await["status"].clone(), s.m.asked()), (json!("no_mempool"), vec![]), "[B14]");
}

/// [B12] Once kept, a setup is sealed and nothing tells it: not the keys, not the addresses.
#[tokio::test(flavor = "multi_thread")]
async fn inv_wallet_config_never_shown() {
    let s = Scene::new();
    let zv = setup::read(&vault_file(), None).unwrap();
    let v = s.wallet("Vault").await;
    let url = base("home", &format!("wallets/{v}/setup"));
    let preview = |text: String| { let u = format!("{url}/preview"); let ts = &s.w.ts; let me = s.me(); async move { ts.post(&u, me, &json!({"text": text})).await } };
    let p = preview(vault_file()).await;
    assert_eq!(p.json, json!({"status": "ok", "kind": "2 of 2 multisig", "receive": [at(&zv, 0, 0), at(&zv, 0, 1), at(&zv, 0, 2)], "change": [at(&zv, 1, 0)]}));
    assert_eq!(preview("nonsense".into()).await.json, json!({"status": "not_recognized"}));
    assert_eq!(s.w.ts.count("SELECT count(*) FROM credentials"), 0, "a preview keeps nothing");
    // It takes the password, and only a public setup.
    for (b1, code) in [(json!({"text": vault_file()}), 403), (json!({"text": vault_file(), "current_password": "wrong"}), 403), (body("nonsense"), 400), (body(&format!("xprv{}", "9".repeat(107))), 400)] {
        let r = s.w.ts.send("PUT", &url, s.me(), Some(&b1)).await;
        assert_eq!(r.code(), code);
        assert!(!text(&r).contains("xp"), "[N11]");
    }
    let kept = s.setup(&v, &vault_file()).await;
    assert_eq!(kept.code(), 200);
    s.m.pays(&at(&zv, 0, 0), 1234);
    s.look().await;
    let list = get(&s.w.ts, s.me(), "home", "wallet-setups").await;
    assert_eq!((&list["wallet_setups"][0]["wallet_id"], &list["wallet_setups"][0]["kind"], &list["wallet_setups"][0]["readable"]), (&json!(v), &json!("2 of 2 multisig"), &json!(true)));
    let secret = [A2, B2, "sortedmulti", &at(&zv, 0, 0), &at(&zv, 0, 3), &at(&zv, 1, 0)].map(str::to_string);
    let mut answers = text(&kept) + &list.to_string();
    for tail in ["wallets", &format!("wallets/{v}"), "changes", "search?q=xpub", "search?q=Vault"] {
        answers += &text(&s.w.ts.get(&base("home", tail), s.me()).await);
    }
    answers += &text(&s.w.ts.get("/api/v1/admin/credentials", b(&s.w.admin)).await);
    s.w.ts.sql(|c| c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap());
    let (_, _, dir) = s.w.ts.stop();
    let mut files = 0;
    let mut left = vec![dir.path().to_path_buf()];
    while let Some(p) = left.pop() {
        if p.is_dir() {
            left.extend(std::fs::read_dir(&p).unwrap().flatten().map(|f| f.path()));
            continue;
        }
        let bytes = std::fs::read(&p).unwrap();
        for x in &secret {
            assert!(!bytes.windows(x.len()).any(|w| w == x.as_bytes()), "[B12] {} holds part of a setup", p.display());
        }
        files += 1;
    }
    assert!(files > 1, "[B19]");
    for x in &secret {
        assert!(!answers.contains(x.as_str()), "[B12] an answer holds part of a setup");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_setup_is_its_persons_own() {
    let s = Scene::new();
    let v = s.vault().await;
    let ts = &s.w.ts;
    let url = base("home", &format!("wallets/{v}/setup"));
    // [B1] Others in the household neither see that it is there nor use it.
    assert_eq!(get(ts, b(&s.w.member), "home", "wallet-setups").await, json!({"wallet_setups": []}));
    assert_eq!(ts.post(&base("home", "catch-up"), b(&s.w.member), &json!({})).await.json["status"], "no_setup");
    assert_eq!(ts.delete(&url, b(&s.w.member)).await.code(), 404);
    let private = wallet(ts, s.me(), "home", "private", "Mine").await;
    let missing = "00000000-0000-4000-8000-000000000000";
    for (m, tail, bod) in [("PUT", "setup", Some(body(&vault_file()))), ("POST", "setup/preview", Some(json!({"text": "x"}))), ("DELETE", "setup", None)] {
        let of = |i: &str| base("home", &format!("wallets/{i}/{tail}"));
        let (x, y) = (ts.send(m, &of(&private), b(&s.w.member), bod.as_ref()).await, ts.send(m, &of(missing), b(&s.w.member), bod.as_ref()).await);
        assert_eq!((x.code(), text(&x)), (404, text(&y)), "[B1] {m} {tail}");
        assert_eq!(ts.send(m, &of(&v), b(&s.w.reader), bod.as_ref()).await.code(), 403);
        assert_eq!(ts.send(m, &of(&v), b(&s.w.stranger), bod.as_ref()).await.code(), 404);
    }
    assert_eq!(ts.post(&base("home", "catch-up"), b(&s.w.reader), &json!({})).await.code(), 403);
    assert_eq!(ts.post(&base("home", &format!("catch-up/{}", txid())), b(&s.w.reader), &json!({"inputs": []})).await.code(), 403);
    // One set of addresses is one wallet; another may replace it, and it goes when told to.
    let other = s.wallet("Other").await;
    assert_eq!(s.setup(&other, &vault_file()).await.code(), 409);
    assert_eq!(s.setup(&v, ZPUB).await.code(), 200);
    assert_eq!(s.setup(&other, &vault_file()).await.code(), 200);
    assert_eq!(ts.count("SELECT count(*) FROM credentials"), 2, "the replaced one is gone");
    assert_eq!(ts.delete(&url, s.me()).await.code(), 204);
    assert_eq!(ts.count("SELECT count(*) FROM credentials"), 1);
    // One that can't be opened, as after a restore without its key, says so and isn't used.
    ts.sql(|c| c.execute("UPDATE credentials SET secret_encrypted = zeroblob(length(secret_encrypted))", []).unwrap());
    let list = get(ts, s.me(), "home", "wallet-setups").await;
    assert_eq!((&list["wallet_setups"][0]["readable"], &list["wallet_setups"][0]["kind"]), (&json!(false), &Value::Null));
    assert_eq!(s.look().await["status"], "unreadable_setup");
    // A wallet deleted for good takes its setup along.
    assert_eq!(ts.delete(&format!("{}?hard=true", url_of(&other)), s.me()).await.code(), 204);
    assert_eq!(ts.count("SELECT count(*) FROM credentials"), 0);
}

/// A small test payment first, then everything: the test's change and what it sent are both spent by
/// the big one. However the old coin was recorded.
#[tokio::test(flavor = "multi_thread")]
async fn a_test_payment_before_the_real_move() {
    let zv = setup::read(&vault_file(), None).unwrap();
    // (what the coin is recorded as, its address, whether change went back to the same address), then
    // whether the test is found as a move of its own, and what is unsure in the oldest move shown.
    for (what, sats, address, reused, found, unsure) in [
        ("whole", 500_000, Some("bc1qmadeup0old0"), false, true, json!([])),
        ("whole, address reused", 500_000, Some("bc1qmadeup0old0"), true, true, json!([])),
        ("whole, no address", 500_000, None, false, true, json!(["by_amount"])),
        ("a little off", 500_300, Some("bc1qmadeup0old0"), false, true, json!(["amount_differs"])),
        ("a little off, address reused", 500_300, Some("bc1qmadeup0old0"), true, true, json!(["choose"])),
        ("a little off, no address", 500_300, None, false, false, json!(["no_match"])),
        // Recorded with what the test left: what it sent is in no coin, so the person has to say.
        ("after the test", 490_000, Some("bc1qmadeup0back0"), false, false, json!(["no_match"])),
        ("after the test, address reused", 490_000, Some("bc1qmadeup0old0"), true, false, json!(["no_match"])),
    ] {
        let s = Scene::new();
        let old = s.wallet("Old").await;
        s.vault().await;
        s.coin(&old, sats + 200, 200, address, json!({})).await;
        s.coin(&old, 70_000, 0, Some("bc1qmadeup0other0"), json!({})).await;
        let back = if reused { "bc1qmadeup0old0" } else { "bc1qmadeup0back0" };
        let (p, q) = (s.m.pays("bc1qmadeup0old0", 500_000), s.m.pays("bc1qmadeup0other0", 70_000));
        let test = s.m.tx(&[(&p, "bc1qmadeup0old0", 500_000)], &[("bc1qmadeup0mid0", 8_800), (back, 490_000)]);
        let join = s.m.tx(&[(&(test.clone(), 1), back, 490_000), (&q, "bc1qmadeup0other0", 70_000), (&(test.clone(), 0), "bc1qmadeup0mid0", 8_800)], &[("bc1qmadeup0mid1", 568_500)]);
        s.m.tx(&[(&(join, 0), "bc1qmadeup0mid1", 568_500)], &[(&at(&zv, 0, 0), 568_000)]);
        let seen = s.look().await;
        let moves = seen["moves"].as_array().unwrap();
        assert_eq!((moves.len(), moves[0]["txid"] == json!(test), &moves[0]["unsure"]), (if found { 3 } else { 2 }, found, &unsure), "{what}");
        if sats == 490_000 {
            let how: Vec<&str> = moves[0]["inputs"].as_array().unwrap().iter().map(|i| i["match"].as_str().unwrap()).collect();
            assert_eq!(how, ["address", "address", "none"], "{what}");
        }
    }
}

/// [B5] Whichever write of an approved move fails, nothing of it stays.
#[tokio::test(flavor = "multi_thread")]
async fn a_move_is_recorded_whole_or_not_at_all() {
    let s = Scene::new();
    let ts = &s.w.ts;
    let old = s.wallet("Old").await;
    let (x, y) = ("bc1qmadeup0address1", "bc1qmadeup0address2");
    let (c, d) = (s.coin(&old, 50_000, 10, Some(x), json!({})).await, s.coin(&old, 70_000, 0, Some(y), json!({})).await);
    let (p, q) = (s.m.pays(x, 49_990), s.m.pays(y, 70_000));
    let t = s.m.tx(&[(&p, x, 49_990), (&q, y, 70_000)], &[("bc1qmadeup0address3", 90_000), ("bc1qmadeup0address4", 29_000)]);
    let body = json!({"inputs": [input(&c), input(&d)], "destination": {"vout": 0, "wallet_id": old}, "change": {"vout": 1, "wallet_id": old}});
    let tables = ["utxos", "purchases", "allocations", "purchase_groups", "transfers", "transfer_inputs", "transfer_outputs"];
    let state = || {
        ts.sql(|c| {
            let rows = |t: &&str| {
                let mut q = c.prepare(&format!("SELECT * FROM {t} ORDER BY id")).unwrap();
                let n = q.column_count();
                q.query_map([], |r| Ok((0..n).map(|k| format!("{:?}", r.get_ref(k).unwrap())).collect::<String>())).unwrap().collect::<Result<Vec<_>, _>>().unwrap()
            };
            tables.iter().map(rows).collect::<Vec<_>>()
        })
    };
    let before = state();
    ts.sql(|c| {
        c.execute_batch("CREATE TABLE _left (n INTEGER NOT NULL); INSERT INTO _left VALUES (0);").unwrap();
        for t in tables {
            for op in ["INSERT", "UPDATE"] {
                c.execute_batch(&format!("CREATE TRIGGER f_{t}_{op} AFTER {op} ON {t} BEGIN UPDATE _left SET n = n - 1; SELECT RAISE(ABORT, 'injected') WHERE (SELECT n FROM _left) = 0; END;")).unwrap();
            }
        }
    });
    let mut failed = 0;
    loop {
        ts.sql(|c| c.execute("UPDATE _left SET n = ?1", [failed + 1]).unwrap());
        let r = s.approve(&t, &body).await;
        if r.code() == 201 {
            break;
        }
        assert!(r.code() >= 400 && !text(&r).contains("injected") && failed < 200, "{failed}: {}", text(&r));
        assert_eq!(state(), before, "[B5] write {failed} left something");
        failed += 1;
    }
    assert!(failed > 15, "[B19] only {failed} writes were failed");
    assert_eq!(problems(ts), Vec::<String>::new());
}

/// [B1] A hidden coin or wallet in the request is refused just as one that isn't there.
#[tokio::test(flavor = "multi_thread")]
async fn approving_names_no_hidden_record() {
    let s = Scene::new();
    let ts = &s.w.ts;
    let x = "bc1qmadeup0address1";
    let p = s.m.pays(x, 50_000);
    let t = s.m.tx(&[(&p, x, 50_000)], &[("bc1qmadeup0address2", 49_000)]);
    let theirs = wallet(ts, b(&s.w.member), "home", "household", "Theirs").await;
    let mine = coin(ts, b(&s.w.member), "home", "household", &theirs, &[50_000], 0).await;
    let hidden_wallet = wallet(ts, s.me(), "home", "private", "Hidden").await;
    let hidden = coin(ts, s.me(), "home", "private", &hidden_wallet, &[50_000], 0).await;
    let missing = "00000000-0000-4000-8000-000000000000";
    let url = base("home", &format!("catch-up/{t}"));
    for (coins, places) in [([id(&hidden), missing.into()], [theirs.clone(), theirs.clone()]), ([id(&mine), id(&mine)], [hidden_wallet.clone(), missing.to_string()])] {
        let mut answers = vec![];
        for (c, w) in coins.iter().zip(&places) {
            let r = ts.post(&url, b(&s.w.member), &json!({"inputs": [{"utxo_id": c, "expected_version": 1}], "destination": {"vout": 0, "wallet_id": w}})).await;
            assert!(r.code() >= 400);
            answers.push((r.code(), text(&r)));
        }
        assert_eq!(answers[0], answers[1], "[B1]");
    }
}

fn url_of(wallet: &str) -> String {
    url("home", "wallet", wallet)
}
