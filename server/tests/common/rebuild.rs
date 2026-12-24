//! Puts every entry of an export together again from what the server keeps of it (INVARIANTS N8): the
//! rows, their notes, and `import_items`. It is written from SCHEMA §8, not from the importer.
#![allow(dead_code)]

use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};

type Row = HashMap<String, Value>;

fn rows(c: &Connection, sql: &str, arg: &str) -> Vec<Row> {
    let mut st = c.prepare(sql).unwrap();
    let names: Vec<String> = st.column_names().iter().map(|n| n.to_string()).collect();
    let v = st
        .query_map([arg], |r| {
            Ok(names
                .iter()
                .enumerate()
                .map(|(i, n)| {
                    let v = match r.get_ref(i).unwrap() {
                        ValueRef::Null => Value::Null,
                        ValueRef::Integer(n) => json!(n),
                        ValueRef::Real(f) => json!(f),
                        ValueRef::Text(t) => json!(std::str::from_utf8(t).unwrap()),
                        ValueRef::Blob(_) => panic!("a blob"),
                    };
                    (n.clone(), v)
                })
                .collect())
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    v
}

/// A dollar column as the number it was, read as the entry's own numbers are.
fn usd(v: &Value) -> Value {
    v.as_str().map_or(Value::Null, |t| serde_json::from_str(t).unwrap())
}
fn yes(v: &Value) -> Value {
    json!(v == &json!(1))
}

fn notes(r: &Row, v: &mut Map<String, Value>) {
    let ext: Value = serde_json::from_str(r["extensions_json"].as_str().unwrap()).unwrap();
    let n = &ext["org.nomoxcel.import"];
    for k in n["missing"].as_array().into_iter().flatten() {
        v.remove(k.as_str().unwrap());
    }
    v.extend(n["was"].as_object().cloned().unwrap_or_default());
}

fn object(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

/// Every entry by (type, key), all in the numbers JavaScript has.
pub fn entries(c: &Connection) -> BTreeMap<(String, String), Value> {
    let items = rows(c, "SELECT * FROM import_items WHERE ?1 = ''", "");
    let old: HashMap<String, String> = items.iter().filter_map(|i| Some((i["target_id"].as_str()?.into(), i["item_key"].as_str()?.into()))).collect();
    let was = |v: &Value| v.as_str().map_or(Value::Null, |id| json!(old[id]));
    let mut out = BTreeMap::new();
    for i in &items {
        let (ty, key) = (i["ef_type"].as_str().unwrap(), i["item_key"].as_str().unwrap());
        let Some(id) = i["target_id"].as_str() else {
            let kept = i["kept_json"].as_str().unwrap_or_else(|| panic!("{ty} {key}: no row and nothing kept"));
            out.insert((ty.into(), key.into()), serde_json::from_str(kept).unwrap());
            continue;
        };
        assert!(i["kept_json"].is_null(), "{ty} {key}: kept twice");
        let table = match ty {
            "tax_profile" => "tax_profiles",
            t => t,
        };
        let r = &rows(c, &format!("SELECT * FROM {table} WHERE id = ?1"), id)[0];
        let mut v = match ty {
            "wallets" => object(json!({"id": key, "name": r["name"], "created_at": r["created_utc"], "archived_at": r["archived_utc"]})),
            "funds" => object(json!({"id": key, "name": r["name"], "created_at": r["created_utc"]})),
            "savings_goals" => object(json!({"id": key, "name": r["name"], "scope": r["scope"], "fund_id": was(&r["fund_id"]), "wallet_id": was(&r["wallet_id"]),
                "target_unit": r["target_unit"], "target_value": usd(&r["target_value"]), "created_at": r["created_utc"]})),
            "purchases" => object(json!({"id": key, "exchange": r["exchange"], "purchase_date": r["purchase_date"], "btc_amount_sats": r["amount_sats"],
                "btc_price_usd": usd(&r["price_usd_per_btc"]), "reference_number": r["reference_number"]})),
            "purchase_groups" => {
                let lots: Vec<Value> = rows(c, "SELECT * FROM allocations WHERE purchase_group_id = ?1 ORDER BY position", id)
                    .iter()
                    .map(|l| {
                        let mut v = object(json!({"purchase_id": was(&l["purchase_id"]), "sats": l["sats"], "fees_sats": l["fees_sats"], "acquired_at": l["acquired_date"],
                            "basis_usd_total": usd(&l["basis_usd_total"]), "is_fallback": yes(&l["is_fallback"])}));
                        notes(l, &mut v);
                        Value::Object(v)
                    })
                    .collect();
                let mut v = object(json!({"id": key, "name": r["name"], "allocations": lots, "created_at": r["created_utc"]}));
                let mut noted = Map::new();
                notes(r, &mut noted);
                // The purchases are those of the lots, in their order.
                let of = noted.get("allocations").filter(|a| a.as_array().is_some_and(|a| !a.is_empty())).unwrap_or(&v["allocations"]);
                let ids: Vec<Value> = of.as_array().unwrap().iter().map(|l| l["purchase_id"].clone()).filter(|p| !p.is_null()).collect();
                v.insert("purchase_ids".into(), json!(ids));
                v
            }
            "utxos" => object(json!({"id": key, "txid": r["txid"], "vout": r["vout"], "address": r["address"], "amount_sats": r["amount_sats"], "fees_sats": r["fees_sats"],
                "wallet_id": was(&r["wallet_id"]), "fund_id": was(&r["fund_id"]), "group_id": was(&r["purchase_group_id"]), "label": r["label"], "received_at": r["received_date"],
                "block_height": r["block_height"], "derivation_hint": r["derivation_hint"], "cost_basis_usd": usd(&r["cost_basis_usd_per_btc"])})),
            "spends" => {
                let mut v = object(json!({"id": key, "total_sats": r["total_sats"], "sell_price_usd": usd(&r["sell_price_usd_per_btc"]), "exchange_vendor": r["exchange_vendor"],
                    "reference_number": r["reference_number"], "spend_date": r["spend_date"], "sale_fees_usd": usd(&r["sale_fees_usd"]), "memo": r["memo"]}));
                // Each list as (place, value).
                let mut lists: [Vec<(u64, Value)>; 3] = Default::default();
                for i in rows(c, "SELECT * FROM spend_inputs WHERE spend_id = ?1 ORDER BY position", id) {
                    let snap: Value = serde_json::from_str(i["snapshot_json"].as_str().unwrap()).unwrap();
                    let kept: Value = serde_json::from_str(snap["was"].as_str().unwrap()).unwrap();
                    let lots: Vec<Value> = rows(c, "SELECT * FROM spend_lots WHERE spend_input_id = ?1 ORDER BY position", i["id"].as_str().unwrap())
                        .iter()
                        .map(|l| {
                            let mut v = object(json!({"purchase_id": was(&l["purchase_id"]), "acquired_at": l["acquired_date"], "sats_disposed": l["sats"],
                                "basis_usd": usd(&l["basis_usd"]), "is_fallback": yes(&l["is_fallback"])}));
                            notes(l, &mut v);
                            Value::Object(v)
                        })
                        .collect();
                    let mut disposal = object(json!({"utxo_id": kept["utxo_id"], "sats_disposed": i["sats_disposed"], "cost_basis_usd": usd(&i["basis_usd"]), "lots": lots}));
                    notes(&i, &mut disposal);
                    for (n, one) in [kept["utxo_id"].clone(), Value::Object(disposal), kept["snapshot"].clone()].into_iter().enumerate() {
                        if let Some(at) = kept["at"][n].as_u64() {
                            lists[n].push((at, one));
                        }
                    }
                }
                for (k, mut l) in ["utxo_ids", "utxo_disposals", "source_snapshots"].into_iter().zip(lists) {
                    l.sort_by_key(|(at, _)| *at);
                    let l: Vec<Value> = l.into_iter().map(|(_, v)| v).collect();
                    v.insert(k.into(), if l.is_empty() && k != "utxo_ids" { Value::Null } else { json!(l) });
                }
                v
            }
            "transfers" => {
                let side = |sql: &str| -> Vec<Value> {
                    rows(c, sql, id)
                        .iter()
                        .map(|r| {
                            let snap: Value = serde_json::from_str(r["snapshot_json"].as_str().unwrap()).unwrap();
                            serde_json::from_str(snap["was"].as_str().unwrap()).unwrap()
                        })
                        .collect()
                };
                let one = |role: &str| side(&format!("SELECT * FROM transfer_outputs WHERE transfer_id = ?1 AND role = '{role}'")).pop().unwrap_or(Value::Null);
                object(json!({"id": key, "transfer_date": r["transfer_date"], "label": r["label"], "network_fees_sats": r["network_fees_sats"],
                    "sources": side("SELECT * FROM transfer_inputs WHERE transfer_id = ?1 ORDER BY position"), "destination": one("destination"), "change": one("change")}))
            }
            "tax_profile" => object(json!({"filing_status": r["filing_status"], "taxable_ordinary_income_usd": usd(&r["taxable_ordinary_income_usd"]), "state": r["state"],
                "tax_rules_year": r["tax_rules_year"], "state_cap_gains_rate_pct": r["state_cap_gains_rate_pct"], "state_rate_label": r["state_rate_label"],
                "local_cap_gains_rate_pct": r["local_cap_gains_rate_pct"], "local_rate_label": r["local_rate_label"], "rate_notes": r["rate_notes"],
                "apply_md_cap_gains_surtax": yes(&r["apply_md_cap_gains_surtax"])})),
            t => panic!("{t} has a row"),
        };
        notes(r, &mut v);
        out.insert((ty.into(), key.into()), Value::Object(v));
    }
    out
}

/// The same JSON with every number as JavaScript has it, to compare by.
pub fn plain(v: &Value) -> Value {
    match v {
        Value::Number(n) => json!(n.as_f64()),
        Value::Array(a) => a.iter().map(plain).collect(),
        Value::Object(o) => o.iter().map(|(k, v)| (k.clone(), plain(v))).collect(),
        v => v.clone(),
    }
}
