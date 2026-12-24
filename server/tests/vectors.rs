//! Rule N6: the lot arithmetic agrees with today's web app, to the sat, on `docs/vectors/`.

use nomoxcel::exact::Exact;
use nomoxcel::lots::{self, Lot, Share};
use nomoxcel::moves::{self, Alloc};
use nomoxcel::summary::totals;
use nomoxcel::web::{Allocation, Filter, Group, Number, Portfolio, Purchase, Utxo};
use serde_json::{json, Value};

fn vectors(file: &str) -> Value {
    let path = format!("{}/../docs/vectors/{file}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
fn sats(v: &Value) -> u64 {
    v.as_u64().unwrap_or_else(|| panic!("not sats: {v}"))
}

#[test]
fn vectors_lot_math() {
    let v = vectors("lots.json");
    let shares = v["shares"].as_array().unwrap();
    assert!(shares.len() >= 60, "[B19] too few cases");
    for (n, case) in shares.iter().enumerate() {
        let caps: Vec<u64> = case["capacities"]
            .as_array()
            .unwrap()
            .iter()
            .map(sats)
            .collect();
        let keys: Vec<&str> = case["keys"]
            .as_array()
            .unwrap()
            .iter()
            .map(|k| k.as_str().unwrap())
            .collect();
        let want: Vec<u64> = case["shares"]
            .as_array()
            .unwrap()
            .iter()
            .map(sats)
            .collect();
        assert_eq!(
            lots::share_out(&caps, sats(&case["total"]), &keys),
            Some(want),
            "[N6] share {n}"
        );
    }
    let splits = v["splits"].as_array().unwrap();
    assert!(splits.len() >= 40, "[B19] too few cases");
    for (n, case) in splits.iter().enumerate() {
        let gross: Vec<(String, u64)> = case["gross"]
            .as_array()
            .unwrap()
            .iter()
            .map(|g| {
                (
                    g["purchaseId"].as_str().unwrap().to_owned(),
                    sats(&g["grossSats"]),
                )
            })
            .collect();
        let want: Vec<Share> = case["allocations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| Share {
                purchase_id: a["purchase_id"].as_str().unwrap().to_owned(),
                sats: sats(&a["sats"]),
                fees_sats: sats(&a["fees_sats"]),
            })
            .collect();
        assert_eq!(
            lots::split_fees(&gross, sats(&case["fees"])),
            Some(want),
            "[N6] split {n}"
        );
    }
}

/// A number as the vectors spell it: whole ones as numbers, others as text.
fn text(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}
fn float(v: &Value) -> f64 {
    text(v).unwrap().parse().unwrap()
}
fn number(v: &Value) -> Option<Number> {
    text(v).map(|t| Number::new(&t).unwrap_or_else(|| panic!("not a number: {t}")))
}
fn string(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], |a| a)
}

fn portfolio(v: &Value) -> Portfolio {
    Portfolio {
        purchases: list(&v["purchases"])
            .iter()
            .map(|p| Purchase {
                id: string(&p["id"]).unwrap(),
                date: string(&p["purchase_date"]).unwrap(),
                sats: sats(&p["btc_amount_sats"]),
                price: number(&p["btc_price_usd"]).unwrap(),
                group_id: string(&p["group_id"]),
            })
            .collect(),
        groups: list(&v["groups"])
            .iter()
            .map(|g| Group {
                id: string(&g["id"]).unwrap(),
                purchase_ids: list(&g["purchase_ids"]).iter().filter_map(string).collect(),
                allocations: list(&g["allocations"])
                    .iter()
                    .map(|a| Allocation {
                        purchase_id: string(&a["purchase_id"]),
                        sats: sats(&a["sats"]),
                        fees_sats: a["fees_sats"].as_u64().unwrap_or(0),
                        acquired_at: string(&a["acquired_at"]),
                        basis_usd_total: number(&a["basis_usd_total"]),
                        is_fallback: a["is_fallback"].as_bool().unwrap_or(false),
                    })
                    .collect(),
                created_at: string(&g["created_at"]),
            })
            .collect(),
        utxos: list(&v["utxos"])
            .iter()
            .map(|u| Utxo {
                sats: sats(&u["amount_sats"]),
                fees_sats: u["fees_sats"].as_u64().unwrap_or(0),
                wallet_id: string(&u["wallet_id"]),
                fund_id: string(&u["fund_id"]),
                group_id: string(&u["group_id"]),
                received_at: string(&u["received_at"]),
                cost_basis_usd: number(&u["cost_basis_usd"]),
            })
            .collect(),
    }
}

/// Within a millionth of a dollar, the allowance SCHEMA §8.7 gives the web app's floating point.
fn close(exact: &Exact, web: f64) -> bool {
    let web = Exact::parse(&format!("{web:e}")).unwrap();
    let millionth = Exact::parse("0.000001").unwrap();
    (exact.clone() - web).abs() < millionth
}

/// Rule N1: the port gives the web app's own floating-point numbers, bit for bit.
#[test]
fn summary_port_equals_web_vectors() {
    let v = vectors("summary.json");
    let mut checked = 0;
    for case in list(&v) {
        let name = &case["name"];
        let p = portfolio(&case["portfolio"]);
        let want: Vec<u64> = list(&case["unassigned"]).iter().map(sats).collect();
        assert_eq!(p.unassigned(), want, "[N6] {name} unassigned");
        for (n, (got, want)) in p.basis().iter().zip(list(&case["basis"])).enumerate() {
            assert_eq!(
                got.to_bits(),
                float(want).to_bits(),
                "[N1] {name} coin {n}: {got} != {want}"
            );
        }
        for s in list(&case["summaries"]) {
            let f = &s["filter"];
            let got = p.summary(Filter {
                wallet_id: f["walletId"].as_str(),
                fund_id: f["fundId"].as_str(),
                year: f["year"].as_str(),
            });
            let same = |a: f64, b: &Value| a.to_bits() == float(b).to_bits();
            assert!(
                same(got.total_sats, &s["total_sats"]),
                "[N1] {name} {f} total: {got:?} != {s}"
            );
            assert!(
                same(got.invested_usd, &s["invested_usd"]),
                "[N1] {name} {f} invested: {got:?} != {s}"
            );
            match got.basis_usd_per_btc {
                Some(b) => assert!(
                    same(b, &s["basis_usd_per_btc"]),
                    "[N1] {name} {f} average: {got:?} != {s}"
                ),
                None => assert!(s["basis_usd_per_btc"].is_null(), "[N1] {name} {f} average"),
            }
            assert_eq!(
                got.purchase_count as u64,
                sats(&s["purchase_count"]),
                "[N1] {name} {f} purchases"
            );
            assert_eq!(
                got.network_fee_sats,
                sats(&s["network_fee_sats"]),
                "[N1] {name} {f} fees"
            );
            assert_eq!(
                got.utxo_count as u64,
                sats(&s["utxo_count"]),
                "[N1] {name} {f} coins"
            );
            checked += 1;
        }
    }
    assert!(checked >= 50, "[B19] only {checked} summaries");
}

/// Rule N1: the server's exact totals are the Summary tab's.
#[test]
fn vectors_summary() {
    let v = vectors("summary.json");
    let mut checked = 0;
    for case in list(&v) {
        let name = &case["name"];
        let coins = portfolio(&case["portfolio"]).coins();
        for s in list(&case["summaries"])
            .iter()
            .filter(|s| s["filter"]["year"].is_null())
        {
            let f = &s["filter"];
            let (wallet, fund) = (string(&f["walletId"]), string(&f["fundId"]));
            let got = totals(
                coins
                    .iter()
                    .filter(|c| wallet.is_none() || c.wallet_id == wallet)
                    .filter(|c| fund.is_none() || c.fund_id == fund),
            );
            assert_eq!(
                got.spendable_sats,
                sats(&s["total_sats"]),
                "[N1] {name} {f} sats"
            );
            assert_eq!(
                got.network_fee_sats,
                sats(&s["network_fee_sats"]),
                "[N1] {name} {f} fees"
            );
            assert_eq!(
                got.utxo_count as u64,
                sats(&s["utxo_count"]),
                "[N1] {name} {f} coins"
            );
            assert_eq!(
                got.purchase_count as u64,
                sats(&s["purchase_count"]),
                "[N1] {name} {f} purchases"
            );
            let web = float(&s["invested_usd"]);
            assert!(
                close(&got.invested_usd, web),
                "[N1] {name} {f}: {} != {web}",
                got.invested_usd.rounded(12)
            );
            if let Some(average) = &got.basis_usd_per_btc {
                let web = float(&s["basis_usd_per_btc"]);
                assert!(
                    close(average, web),
                    "[N1] {name} {f} average: {} != {web}",
                    average.rounded(12)
                );
            }
            checked += 1;
        }
    }
    assert!(checked >= 40, "[B19] only {checked} summaries");
}

/// Rules N3 and N6: a coin's lots are the web app's, and always add up to the coin.
///
/// One known difference: the web app multiplies two sat amounts in floating
/// point, which stops being exact above 2^53. For a coin of about 0.95 BTC or more it can put one sat
/// in the wrong lot. The server keeps the exact split; this test allows that one sat, only there.
#[test]
fn vectors_coin_lots() {
    let v = vectors("summary.json");
    let mut checked = 0;
    let mut off_by_one = 0;
    for case in list(&v) {
        let name = &case["name"];
        let coins = portfolio(&case["portfolio"]).coins();
        assert_eq!(coins.len(), list(&case["lots"]).len());
        for (n, (coin, want)) in coins.iter().zip(list(&case["lots"])).enumerate() {
            let got: Vec<Lot> = lots::lots(coin);
            assert_eq!(
                got.iter().map(|l| l.sats).sum::<u64>(),
                coin.sats,
                "[N3] {name} coin {n}"
            );
            assert_eq!(got.len(), list(want).len(), "[N6] {name} coin {n}");
            for (g, w) in got.iter().zip(list(want)) {
                assert_eq!(
                    g.purchase_id,
                    string(&w["purchase_id"]),
                    "[N6] {name} coin {n}"
                );
                assert_eq!(g.acquired, string(&w["acquired"]), "[N6] {name} coin {n}");
                checked += 1;
                let piece = coin
                    .pieces
                    .iter()
                    .find(|p| p.purchase_id == g.purchase_id && p.acquired == g.acquired);
                let inexact = piece.is_some() && u128::from(coin.sats).pow(2) > 1 << 53;
                if inexact && g.sats.abs_diff(sats(&w["sats"])) == 1 {
                    // A whole coin's lots are exactly its pieces, so the server's answer is the right one.
                    let pieces: u64 = coin.pieces.iter().map(|p| p.sats).sum();
                    assert_eq!(
                        (coin.sats, g.sats),
                        (pieces, piece.unwrap().sats),
                        "[N3] {name} coin {n}"
                    );
                    off_by_one += 1;
                    continue;
                }
                assert_eq!(
                    g.sats,
                    sats(&w["sats"]),
                    "[N6] {name} coin {n} {:?}",
                    g.purchase_id
                );
                let web = float(&w["basis_usd"]);
                assert!(
                    close(&g.basis_usd, web),
                    "[N6] {name} coin {n}: {} != {web}",
                    g.basis_usd.rounded(12)
                );
            }
        }
    }
    assert!(checked >= 1000, "[B19] only {checked} lots");
    // Two lots in each of the four coins the web app gets wrong.
    assert_eq!(off_by_one, 8, "[N6] the known difference changed");
}

fn same_lots(got: &[Alloc], want: &Value, label: &str) {
    let want = list(want);
    assert_eq!(got.len(), want.len(), "[N6] {label}: {got:?}");
    for (g, w) in got.iter().zip(want) {
        assert_eq!(g.purchase_id, string(&w["purchase_id"]), "[N6] {label}");
        assert_eq!(g.acquired, string(&w["acquired"]), "[N6] {label}");
        assert_eq!((g.sats, g.fees_sats), (sats(&w["sats"]), sats(&w["fees_sats"])), "[N6] {label}");
        match &g.basis_usd {
            Some(b) => assert!(close(b, float(&w["basis_usd"])), "[N6] {label} basis"),
            None => assert!(w["basis_usd"].is_null(), "[N6] {label} basis"),
        }
    }
}

/// Each coin's pieces' fees, in order.
fn fees(p: &Portfolio, coin: usize) -> Vec<u64> {
    let group = p.utxos[coin].group_id.as_deref().and_then(|id| p.groups.iter().find(|g| g.id == id));
    group.map_or(vec![], |g| g.allocations.iter().map(|a| a.fees_sats).collect())
}

/// Rule N6: assigning, selling and moving coins store what today's app would, to the sat.
///
/// One known difference: moving two manual-basis lots with one date and two
/// prices, the web app stores the first one's sats for both, so its lots don't add up to the coin.
/// The server keeps them apart; this test only accepts a difference where the web's own sum is off.
#[test]
fn vectors_operations() {
    let v = vectors("operations.json");
    let mut refused = 0;
    for (n, case) in list(&v["assigns"]).iter().enumerate() {
        let take: Vec<(String, u64)> = list(&case["take"]).iter().map(|t| (string(&t["purchase_id"]).unwrap(), sats(&t["gross_sats"]))).collect();
        let left: Vec<u64> = take
            .iter()
            .map(|(id, _)| sats(&list(&case["purchases"]).iter().find(|p| p["id"] == json!(id)).unwrap()["btc_amount_sats"]))
            .collect();
        let got = moves::assign(&take, &left, sats(&case["fees_sats"]));
        if case["refused"] == json!(true) {
            assert_eq!(got, None, "[N6] assign {n}");
            refused += 1;
            continue;
        }
        let got = got.unwrap_or_else(|| panic!("[N6] assign {n} was refused"));
        assert_eq!(got.iter().map(|s| s.sats).sum::<u64>(), sats(&case["amount_sats"]), "[N3] assign {n}");
        assert_eq!(got.iter().map(|s| s.fees_sats).sum::<u64>(), sats(&case["coin_fees_sats"]), "[N3] assign {n}");
        let got: Vec<Alloc> =
            got.into_iter().map(|s| Alloc { purchase_id: Some(s.purchase_id), acquired: None, sats: s.sats, fees_sats: s.fees_sats, basis_usd: None }).collect();
        same_lots(&got, &case["lots"], &format!("assign {n}"));
    }
    assert!(list(&v["assigns"]).len() >= 60 && refused >= 3, "[B19] {refused} refusals");

    let (mut sold, mut parts) = (0, 0);
    for (n, case) in list(&v["spends"]).iter().enumerate() {
        let p = portfolio(&case["portfolio"]);
        let coins = p.coins();
        for (k, input) in list(&case["inputs"]).iter().enumerate() {
            let label = format!("sale {n} input {k}");
            let coin = sats(&input["coin"]) as usize;
            let sale = moves::sell(&coins[coin], &fees(&p, coin), sats(&input["sats"])).unwrap_or_else(|| panic!("[N6] {label} was refused"));
            assert_eq!(sale.lots.len(), list(&input["lots"]).len(), "[N6] {label}");
            for (g, w) in sale.lots.iter().zip(list(&input["lots"])) {
                assert_eq!((&g.purchase_id, &g.acquired, g.sats), (&string(&w["purchase_id"]), &string(&w["acquired"]), sats(&w["sats"])), "[N6] {label}");
                assert!(close(&g.basis_usd, float(&w["basis_usd"])), "[N6] {label} basis");
            }
            let basis: Exact = sale.lots.iter().map(|l| l.basis_usd.clone()).sum();
            assert!(close(&basis, float(&input["basis_usd"])), "[N6] {label} total basis");
            assert_eq!(sale.lots.iter().map(|l| l.sats).sum::<u64>(), sats(&input["sats"]), "[N3] {label}");
            same_lots(&sale.remaining, &input["remaining"], &format!("{label} remaining"));
            same_lots(&sale.disposed, &input["disposed"], &format!("{label} disposed"));
            sold += 1;
            parts += usize::from(!sale.remaining.is_empty());
        }
    }
    assert!(sold >= 80 && parts >= 30, "[B19] only {sold} sales, {parts} in part");

    let (mut moved, mut with_change, mut web_lost_sats) = (0, 0, 0);
    for (n, case) in list(&v["transfers"]).iter().enumerate() {
        let all = portfolio(&case["portfolio"]).coins();
        let coins: Vec<_> = list(&case["coins"]).iter().map(|c| all[sats(c) as usize].clone()).collect();
        let total: u64 = coins.iter().map(|c| c.sats).sum();
        let fee = sats(&case["network_fees_sats"]);
        let send = case["send_sats"].as_u64().unwrap_or(total - fee);
        let got = moves::transfer(&coins, fee, send).unwrap_or_else(|| panic!("[N6] transfer {n} was refused"));
        let paid: u64 = got.destination.iter().chain(&got.change).map(|a| a.sats + a.fees_sats).sum();
        assert_eq!(paid, total, "[N3] transfer {n}");
        for (side, want) in [(&got.destination, &case["destination"]), (&got.change, &case["change"])] {
            let kept: Vec<Alloc> = side.iter().filter(|a| a.sats > 0).cloned().collect();
            assert_eq!(kept.iter().map(|a| a.sats).sum::<u64>(), want["amount_sats"].as_u64().unwrap_or(0), "[N3] transfer {n}");
            assert_eq!(side.iter().map(|a| a.fees_sats).sum::<u64>(), want["fees_sats"].as_u64().unwrap_or(0), "[N3] transfer {n}");
            let web: u64 = list(&want["lots"]).iter().map(|l| sats(&l["sats"])).sum();
            if web != want["amount_sats"].as_u64().unwrap_or(0) {
                let manual = kept.iter().filter(|a| a.purchase_id.is_none()).count();
                assert!(manual >= 2, "[N6] transfer {n}: the web app is wrong for another reason");
                web_lost_sats += 1;
                continue;
            }
            same_lots(&kept, &want["lots"], &format!("transfer {n}"));
        }
        moved += 1;
        with_change += usize::from(!got.change.is_empty());
    }
    assert!(moved >= 30 && with_change >= 15, "[B19] only {moved} transfers, {with_change} with change");
    // One output of one transfer, both outputs of another.
    assert_eq!(web_lost_sats, 3, "[N6] the known difference changed");
}
