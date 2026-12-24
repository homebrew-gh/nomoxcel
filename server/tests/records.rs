//! Every record type over HTTP: reading, editing, cards and each type's own rules (SCHEMA §1.5, §2,
//! §4), and keys and holdings kept out (INVARIANTS B4, N11, N12).

mod common;
use common::*;

#[tokio::test]
async fn every_type_round_trips() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let made = make_all(ts, me, "home", "household", 1).await;
    assert_eq!(made.len(), 14);
    for (t, i) in &made {
        let u = url("home", t, i);
        if *t == "tax_profile" {
            assert_eq!(ts.get(&u, max).await.code(), 404);
            assert_eq!(ts.get(&u, me).await.code(), 200);
            continue;
        }
        let r = ts.get(&u, max).await;
        assert_eq!(r.code(), 200, "{t}: {}", text(&r));
        assert_eq!((&r.json["ref"], &r.json["type"]), (&json!(format!("nomoxcel:{t}:{i}")), &json!(t)));
        let list = get(ts, max, "home", &format!("{}?limit=200", plural(t))).await;
        assert!(list[table(t)].as_array().unwrap().iter().any(|x| x["id"] == json!(i)), "{t} isn't in its list");
        let c = ts.get(&format!("/api/v1/cards/nomoxcel:{t}:{i}"), max).await;
        assert_eq!(c.code(), 200, "{t} card");
        assert!(!c.json["title"].as_str().unwrap().is_empty(), "{t} card has no title: {}", c.json);
        let v = r.json["version"].as_i64().unwrap();
        let mut body = edit_for(t).unwrap_or(json!({}));
        body["expected_version"] = json!(v);
        body["extra_field"] = json!({"kept": t});
        let e = ts.patch(&u, max, &body).await;
        if edit_for(t).is_none() {
            // Parts of a coin, sale or transfer have no edit of their own.
            assert!(e.code() == 404 || e.code() == 405, "{t}: {}", e.code());
            continue;
        }
        assert_eq!(e.code(), 200, "{t} edit by a contributor: {}", text(&e));
        assert_eq!(e.json["extensions"]["extra_field"], json!({"kept": t}), "[B4]");
        assert_eq!(ts.patch(&u, max, &body).await.code(), 409, "{t} stale edit");
        body["expected_version"] = json!(v + 1);
        assert_eq!(ts.patch(&u, b(&w.reader), &body).await.code(), 403, "{t} reader edit");
    }
}

#[tokio::test]
async fn cards_show_what_the_spec_says() {
    let w = world();
    let ts = &w.ts;
    let made = make_all(ts, b(&w.owner), "home", "household", 1).await;
    let mut cards = std::collections::HashMap::new();
    for (t, i) in made.iter().filter(|(t, _)| *t != "tax_profile") {
        let c = ts.get(&format!("/api/v1/cards/nomoxcel:{t}:{i}"), b(&w.member)).await.json;
        assert!(!c.to_string().contains("made-up-address"), "an address on a card: {c}");
        cards.insert(*t, c);
    }
    let figs = |t: &str| cards[t]["figures"].as_array().unwrap().iter().map(|f| format!("{}={}", f["label"].as_str().unwrap(), f["value"].as_str().unwrap())).collect::<Vec<_>>().join("; ");
    let head = |t: &str| (cards[t]["title"].as_str().unwrap().to_string(), cards[t]["summary"].as_str().unwrap_or("").to_string());
    let is = |a: &str, z: &str| (a.to_string(), z.to_string());
    // In the wallet: the held coin, the rest of the sold one, and both sides of the move.
    assert_eq!((head("wallet"), figs("wallet")), (is("Cold 1", "4 UTXOs"), "Sats=229,700; BTC=0.00229700; Cost basis=$22.97".into()));
    assert_eq!((head("fund"), figs("fund")), (is("Stack 1", "1 UTXO"), "Sats=109,900; BTC=0.00109900; Cost basis=$10.99".into()));
    assert_eq!(head("purchase"), is("Exchange 1", "bought 2020-01-02"));
    assert!(figs("purchase").ends_with("Price=$10,000.00; Unassigned=0"), "{}", figs("purchase"));
    assert_eq!((head("utxo"), figs("utxo")), (is("Held 1", "Cold 1"), "Sats=109,900; Cost basis=$10.99".into()));
    assert_eq!((head("spend"), figs("spend")), (is("Exchange 9", "sold 2024-05-06"), "Sats=30,000; Price=$60,000.00".into()));
    assert_eq!((head("transfer"), figs("transfer")), (is("Move 1", "from Cold 1 to Cold 1"), "Sats=40,000; Network fee=200".into()));
    assert_eq!((head("savings_goal"), figs("savings_goal")), (is("One coin 1", "Stack 1"), "Target=1 BTC".into()));
    // A part shows what it belongs to, and opens it.
    for (part, whole) in [("spend_input", "spend"), ("spend_lot", "spend"), ("transfer_input", "transfer"), ("transfer_output", "transfer"), ("purchase_group", "utxo"), ("allocation", "utxo")] {
        assert_eq!((&cards[part]["title"], &cards[part]["figures"]), (&cards[whole]["title"], &cards[whole]["figures"]), "{part}");
    }
    for (part, whole) in [("spend_lot", "spend"), ("transfer_output", "transfer"), ("spend", "spend")] {
        let end = format!("/{}/{}", plural(whole), of(&made, whole));
        assert!(cards[part]["url"].as_str().unwrap().ends_with(&end), "{part}: {}", cards[part]["url"]);
    }
}

#[tokio::test]
async fn type_rules() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let made = make_all(ts, me, "home", "household", 1).await;
    let (wal, fund) = (of(&made, "wallet"), of(&made, "fund"));
    let mut n = 0;
    for (tail, body, why) in [
        ("wallets", json!({"name": "  "}), "name"),
        ("purchases", json!({"exchange": "E", "purchase_date": "2020-13-01", "amount_sats": 1, "price_usd_per_btc": "1"}), "purchase_date"),
        ("purchases", json!({"exchange": "E", "purchase_date": "2020-01-01", "amount_sats": -1, "price_usd_per_btc": "1"}), "amount_sats"),
        ("purchases", json!({"exchange": "E", "purchase_date": "2020-01-01", "amount_sats": 1, "price_usd_per_btc": "-1"}), "price_usd_per_btc"),
        ("purchases", json!({"exchange": "E", "purchase_date": "2020-01-01", "amount_sats": 1, "price_usd_per_btc": "1e5"}), "price_usd_per_btc"),
        ("purchases", json!({"exchange": "E", "purchase_date": "2020-01-01", "amount_sats": 1, "price_usd_per_btc": "1", "used_elsewhere_sats": 2}), "sats"),
        ("savings-goals", json!({"name": "G", "scope": "fund", "target_unit": "btc", "target_value": "1"}), "fund_id"),
        ("savings-goals", json!({"name": "G", "scope": "overall", "fund_id": fund, "target_unit": "btc", "target_value": "1"}), "fund_id"),
        ("savings-goals", json!({"name": "G", "scope": "fund", "fund_id": wal, "target_unit": "btc", "target_value": "1"}), "unknown record reference"),
    ] {
        let r = ts.post(&base("home", tail), me, &body).await;
        assert_eq!(r.code(), 400, "{tail} {body}: {}", text(&r));
        assert!(text(&r).contains(why), "{tail} {body}: {}", text(&r));
        n += 1;
    }
    assert_eq!(n, 9);
    // Every digit of a price stays.
    let p = buy(ts, me, "home", "household", 1, json!({"price_usd_per_btc": "27123.456789012345678901"})).await;
    assert_eq!(p["price_usd_per_btc"], json!("27123.456789012345678901"));
    // What is made by operations alone has no create of its own.
    for t in ["utxo", "purchase_group", "allocation", "spend_input", "spend_lot", "transfer_input", "transfer_output"] {
        let r = ts.post(&base("home", plural(t)), me, &json!({})).await;
        assert!(r.code() == 404 || r.code() == 405, "{t}: {}", r.code());
    }
    // An archived wallet leaves the list and takes no more coins.
    let old = wallet(ts, me, "home", "household", "Old").await;
    let r = ts.patch(&url("home", "wallet", &old), me, &json!({"is_archived": true, "expected_version": 1})).await;
    assert!(r.json["archived_utc"].is_string());
    let held = of(&made, "utxo");
    let r = ts.patch(&url("home", "utxo", &held), me, &json!({"wallet_id": old, "expected_version": version(ts, "utxo", &held)})).await;
    assert_eq!(r.code(), 400);
}

#[tokio::test]
async fn portfolio_adds_up() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let mine = wallet(ts, me, "home", "private", "Mine").await;
    let fund = id(&made(ts, me, "home", "funds", json!({"name": "Stack", "visibility": "household"})).await);
    let p = buy(ts, me, "home", "household", 100_000, json!({"purchase_date": "2019-01-01", "price_usd_per_btc": "5000"})).await;
    let q = buy(ts, me, "home", "household", 300_000, json!({"purchase_date": "2021-01-01", "price_usd_per_btc": "40000"})).await;
    made(ts, me, "home", "utxos/assign", json!({"purchases": [{"purchase_id": p["id"], "gross_sats": 100_000}, {"purchase_id": q["id"], "gross_sats": 300_000}], "wallet_id": cold, "fund_id": fund})).await;
    coin(ts, max, "home", "household", &cold, &[50_000], 0).await;
    coin(ts, me, "home", "private", &mine, &[7_000], 0).await;
    let all = get(ts, me, "home", "portfolio").await;
    assert_eq!((&all["held_sats"], &all["utxo_count"], &all["invested_usd"], &all["price"]), (&json!(457_000), &json!(3), &json!("130.70"), &Value::Null));
    let names = |v: &Value, k: &str| v[k].as_array().unwrap().iter().map(|x| (x["name"].clone(), x["held_sats"].clone())).collect::<Vec<_>>();
    assert_eq!(names(&all, "by_wallet"), [(json!("Cold"), json!(450_000)), (json!("Mine"), json!(7_000))]);
    assert_eq!(names(&all, "by_fund"), [(json!("Stack"), json!(400_000)), (Value::Null, json!(57_000))]);
    // Another member's total leaves the private coin out.
    let theirs = get(ts, max, "home", "portfolio").await;
    assert_eq!((&theirs["held_sats"], &theirs["invested_usd"]), (&json!(450_000), &json!("130.00")), "[B2]");
    assert_eq!(get(ts, max, "home", "portfolio?owner=me").await["held_sats"], json!(50_000));
    assert_eq!(get(ts, me, "home", "portfolio?fund_id=none").await["held_sats"], json!(57_000));
    assert_eq!(get(ts, me, "home", &format!("portfolio?wallet_id={mine}")).await["held_sats"], json!(7_000));
    let y = get(ts, me, "home", "portfolio?year=2019").await;
    assert_eq!((&y["held_sats"], &y["invested_usd"], &y["basis_usd_per_btc"], &y["purchase_count"]), (&json!(100_000), &json!("5.00"), &json!("5000.00"), &json!(1)));
    assert_eq!(ts.get(&base("home", "portfolio?year=x"), me).await.code(), 400);
}

#[tokio::test]
async fn inv_unknown_fields_survive() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let odd = json!({"deep": [1, {"x": null}], "n": 1.5, "s": "\u{1f600}"});
    let mut n = 0;
    for t in ["wallet", "fund", "purchase", "savings_goal", "tax_profile"] {
        let mut body = body_for(t, 1).unwrap();
        body["from_later_version"] = odd.clone();
        let v = made(ts, me, "home", plural(t), body).await;
        assert_eq!(v["from_later_version"], odd, "[B4] {t}");
        let mut edit = edit_for(t).unwrap();
        edit["expected_version"] = v["version"].clone();
        let r = ts.patch(&url("home", t, &id(&v)), me, &edit).await;
        assert_eq!((r.code(), &r.json["extensions"]["from_later_version"]), (200, &odd), "[B4] {t} after an edit");
        n += 1;
    }
    // A coin, a sale and a transfer get theirs by an edit, and keep them through what happens next.
    let cold = wallet(ts, me, "home", "household", "Cold").await;
    let c = coin(ts, me, "home", "household", &cold, &[9000], 0).await;
    let keep = |v: &Value| json!({"from_later_version": odd, "expected_version": v["version"]});
    let c = ts.patch(&url("home", "utxo", &id(&c)), me, &keep(&c)).await.json;
    let s = made(ts, me, "home", "spends", sale(&c, 1000)).await;
    let s = ts.patch(&url("home", "spend", &id(&s)), me, &keep(&s)).await.json;
    let c = get(ts, me, "home", &format!("utxos/{}", id(&c))).await;
    let t = made(ts, me, "home", "transfers", json!({"inputs": [input(&c)], "destination": {"wallet_id": cold}, "network_fees_sats": 1, "transfer_date": "2024-01-01"})).await;
    let t = ts.patch(&url("home", "transfer", &id(&t)), me, &keep(&t)).await.json;
    assert_eq!(ts.post(&base("home", &format!("transfers/{}/undo", id(&t))), me, &json!({})).await.code(), 200);
    for v in [&c, &s] {
        let now = ts.get(&url("home", v["type"].as_str().unwrap(), &id(v)), me).await.json;
        assert_eq!(now["from_later_version"], odd, "[B4] {}", v["type"]);
        n += 1;
    }
    // A draft carries them to the record.
    let mut body = body_for("purchase", 3).unwrap();
    body["from_later_version"] = odd.clone();
    let d = made(ts, me, "home", "drafts", json!({"record_type": "purchase", "content": body})).await;
    let r = ts.post(&base("home", &format!("drafts/{}/done", id(&d))), me, &json!({})).await;
    assert!(r.code() < 300, "{}", text(&r));
    let list = get(ts, me, "home", "purchases?exchange=Exchange%203").await;
    assert_eq!(list["purchases"][0]["from_later_version"], odd, "[B4] through a draft");
    assert_eq!(n, 7, "[B19]");
}

#[tokio::test]
async fn no_key_material_accepted() {
    let w = world();
    let (ts, me) = (&w.ts, b(&w.owner));
    let made = make_all(ts, me, "home", "household", 1).await;
    // Made now, held by nobody, worth nothing.
    let nsec = nostr::ToBech32::to_bech32(w.stranger.keys.secret_key()).unwrap();
    let xprv = format!("xprv9s21ZrQH143K{}", "z".repeat(96));
    let wif = format!("K{}", "x".repeat(51));
    let before = tally(ts);
    let mut n = 0;
    for secret in [&nsec, &xprv, &wif] {
        let mut tries: Vec<(&str, String, Value)> = vec![];
        for rt in &nomoxcel::app().records {
            let t = rt.name;
            let texts = rt.fields.iter().filter(|f| matches!(f.kind, homebrew_server::records::Kind::Text(n) if n > secret.len()) || matches!(f.kind, homebrew_server::records::Kind::LongText(_)));
            for f in texts.map(|f| f.name).chain(["some_unknown_field"]) {
                if let Some(mut body) = body_for(t, 7).filter(|_| t != "tax_profile") {
                    body[f] = json!(format!("note {secret}"));
                    tries.push(("POST", base("home", plural(t)), body));
                }
                if edit_for(t).is_some() {
                    let i = of(&made, t);
                    tries.push(("PATCH", url("home", t, &i), json!({f: secret, "expected_version": version(ts, t, &i)})));
                }
            }
        }
        for (_, path, body) in operations(ts, me, "home").await {
            for k in ["label", "memo", "external_id"] {
                if ["utxos/assign", "transfers", "spends"].contains(&path.as_str()) && (k != "memo" || path == "spends") && (k != "label" || path != "spends") {
                    let mut body = body.clone();
                    body[k] = json!(secret);
                    tries.push(("POST", base("home", &path), body));
                }
            }
        }
        let before = tally(ts);
        for (m, path, body) in tries {
            let r = ts.send(m, &path, me, Some(&body)).await;
            assert_eq!(r.code(), 400, "[N11] {m} {path} took a key: {}", text(&r));
            assert!(!text(&r).contains(secret.as_str()), "[N11] {m} {path} repeats the key");
            n += 1;
        }
        assert_eq!(tally(ts), before, "[N11] [B5]");
    }
    assert_ne!(tally(ts), before);
    assert!(n >= 110, "[B19] only {n} fields were tried");
}

#[tokio::test]
async fn tax_profile_always_private() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let mut body = body_for("tax_profile", 1).unwrap();
    body["state"] = json!("ZZSTATEZZ");
    body["visibility"] = json!("household");
    let path = base("home", "tax-profiles");
    assert_eq!(ts.post(&path, me, &body).await.code(), 400, "[N12]");
    body.as_object_mut().unwrap().remove("visibility");
    let v = made(ts, me, "home", "tax-profiles", body.clone()).await;
    assert_eq!(v["visibility"], json!("private"), "[N12]");
    assert_eq!(ts.post(&path, me, &body).await.code(), 409, "one per person");
    let u = url("home", "tax_profile", &id(&v));
    assert_eq!(ts.patch(&u, me, &json!({"visibility": "household", "expected_version": 1})).await.code(), 400, "[N12]");
    let r = ts.post(&base("home", "share"), me, &json!({"visibility": "household", "types": ["tax_profile"], "ids": [v["id"]]})).await;
    assert_eq!((r.code(), &r.json["changed"]), (200, &json!(0)), "[N12] {}", text(&r));
    // A draft can't get round it either.
    let content = json!({"filing_status": "single", "taxable_ordinary_income_usd": "1", "state": "x", "tax_rules_year": 2025, "visibility": "household"});
    assert_eq!(ts.post(&base("home", "drafts"), max, &json!({"record_type": "tax_profile", "content": content})).await.code(), 400);
    let d = ts.post(&base("home", "drafts"), me, &json!({"record_type": "tax_profile", "target_id": v["id"], "content": {"visibility": "household"}})).await;
    assert_eq!(d.code(), 201, "{}", text(&d));
    let r = ts.post(&base("home", &format!("drafts/{}/done", id(&d.json))), me, &json!({})).await;
    assert_eq!(r.code(), 400, "[N12] a draft shared the tax profile");
    assert_eq!(ts.count("SELECT count(*) FROM tax_profiles WHERE visibility <> 'private'"), 0, "[N12]");
    // Nobody else hears of it: list, record, card, search, links, feed.
    let r = format!("nomoxcel:tax_profile:{}", id(&v));
    assert_eq!(ts.get(&u, max).await.code(), 404);
    assert_eq!(get(ts, max, "home", "tax-profiles").await["tax_profiles"], json!([]));
    for p in [format!("/api/v1/cards/{r}"), format!("/api/v1/records/{r}")] {
        assert_eq!(ts.get(&p, max).await.code(), 404, "[N12] {p}");
    }
    assert!(!text(&ts.get(&base("home", "search?q=ZZSTATEZZ"), max).await).contains(&id(&v)));
    assert!(!json!(ts.feed_all(max, "home", 500).await.0).to_string().contains(&id(&v)), "[N12]");
    let card = ts.get(&format!("/api/v1/cards/{r}"), me).await.json.to_string();
    assert!(!card.contains("ZZSTATEZZ") && !card.contains("single"), "[N12] {card}");
}

#[tokio::test]
async fn sharing_moves_a_coin_with_its_lots() {
    let w = world();
    let (ts, me, max) = (&w.ts, b(&w.owner), b(&w.member));
    let secret = wallet(ts, me, "home", "private", "ZZSECRETZZ").await;
    let open = wallet(ts, me, "home", "household", "Open").await;
    let c = coin(ts, me, "home", "private", &secret, &[50_000, 20_000], 10).await;
    let s = made(ts, me, "home", "spends", sale(&c, 9_000)).await;
    let now = get(ts, me, "home", &format!("utxos/{}", id(&c))).await;
    let purchases: Vec<Value> = c["lots"].as_array().unwrap().iter().map(|l| l["purchase_id"].clone()).collect();
    // One alone would show a purchase with sats missing.
    for (t, i, v) in [("utxo", id(&c), now["version"].clone()), ("spend", id(&s), s["version"].clone()), ("purchase", purchases[0].as_str().unwrap().into(), json!(version(ts, "purchase", purchases[0].as_str().unwrap())))] {
        let r = ts.patch(&url("home", t, &i), me, &json!({"visibility": "household", "expected_version": v})).await;
        assert!(r.code() == 409 || r.code() == 400, "[B2] {t} shared alone: {}", r.code());
    }
    let share = |vis: &str, ids: Vec<Value>| json!({"visibility": vis, "ids": ids});
    let before = dump(ts, &[]);
    let r = ts.post(&base("home", "share"), me, &share("household", vec![c["id"].clone()])).await;
    assert!(r.code() >= 400, "[B2] a coin shared without its purchases");
    assert_eq!(dump(ts, &[]), before, "[B5]");
    // It left the private wallet, so it can be shared with its purchases and its sale.
    let r = ts.patch(&url("home", "utxo", &id(&c)), me, &json!({"wallet_id": open, "expected_version": now["version"]})).await;
    assert_eq!(r.code(), 200);
    let ids: Vec<Value> = purchases.iter().cloned().chain([c["id"].clone(), s["id"].clone()]).collect();
    let r = ts.post(&base("home", "share"), me, &share("household", ids.clone())).await;
    assert_eq!((r.code(), &r.json["changed"]), (200, &json!(4)), "{}", text(&r));
    assert_eq!(problems(ts), Vec::<String>::new());
    // Taking back only the coin and its sale would leave the purchases showing sats that went nowhere.
    let before = dump(ts, &[]);
    let r = ts.post(&base("home", "share"), me, &share("private", vec![s["id"].clone(), c["id"].clone()])).await;
    assert_eq!(r.code(), 409, "[B2] a coin made private without its purchases: {}", text(&r));
    assert_eq!(dump(ts, &[]), before, "[B5]");
    // The sale's history doesn't name the wallet it was in, which is still private.
    let mut seen = 0;
    for t in ["utxo", "spend", "spend_input", "spend_lot", "purchase", "purchase_group", "allocation"] {
        let list = get(ts, max, "home", plural(t)).await;
        seen += list[table(t)].as_array().unwrap().len();
        assert!(!list.to_string().contains("ZZSECRETZZ") && !list.to_string().contains(&secret), "[B2] {t} names a private wallet: {list}");
    }
    assert!(seen >= 10, "[B19] {seen}");
    // Undoing still works, and everything can go back to private.
    let r = ts.post(&base("home", "share"), me, &share("private", ids)).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    assert_eq!(get(ts, max, "home", "utxos").await["utxos"], json!([]));
    assert_eq!(problems(ts), Vec::<String>::new());
    let r = ts.post(&base("home", &format!("spends/{}/undo", id(&s))), me, &json!({})).await;
    assert_eq!(r.code(), 200, "{}", text(&r));
    assert_eq!(problems(ts), Vec::<String>::new());
    // All of it by type.
    for (vis, n) in [("household", true), ("private", false)] {
        let types = json!(["wallet", "fund", "savings_goal", "purchase", "utxo", "spend", "transfer", "tax_profile"]);
        let r = ts.post(&base("home", "share"), me, &json!({"visibility": vis, "types": types})).await;
        assert_eq!(r.code(), 200, "{vis}: {}", text(&r));
        assert_eq!(!get(ts, max, "home", "utxos").await["utxos"].as_array().unwrap().is_empty(), n);
        assert_eq!(problems(ts), Vec::<String>::new());
    }
}
