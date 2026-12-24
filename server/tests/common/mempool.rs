//! A pretend chain and the household's own Mempool on it, for `catchup.rs` and `watch.rs`.

use super::{json, txid, Value};
use nomoxcel::chain::{Chain, Fetch};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A chain and a Mempool on Electrum: ten transactions a page, and in those lists only the first
/// dozen inputs say what they held, as the real one has it.
#[derive(Clone, Default)]
pub struct Mempool(pub Arc<Mutex<Inside>>);
#[derive(Default)]
pub struct Inside {
    pub txs: Vec<Value>,
    pub asked: Vec<String>,
    pub down: bool,
    /// When its newest block was made; none: just now.
    pub tip: Option<u64>,
    /// Transactions it knows, but doesn't list at their addresses yet.
    pub late: Vec<String>,
    /// Milliseconds each answer takes.
    pub slow: u64,
    /// When the next blocks are made; none: early in 2026.
    pub time: Option<u64>,
    /// Addresses it can't answer for, and how.
    pub fails: HashMap<String, u16>,
}
impl Mempool {
    /// A purchase paid to `address`, in one of an exchange's payments to many.
    pub fn pays(&self, address: &str, sats: u64) -> (String, u32) {
        let from = txid();
        self.tx(&[(&(from, 0), "bc1qexchange", 9_000_000_000)], &[("bc1qsomeoneelse", 5_000_000), (address, sats), ("bc1qanother", 6_000_000), ("bc1qathird", 7_000_000)]);
        (self.last(), 1)
    }
    pub fn last(&self) -> String {
        self.0.lock().unwrap().txs.last().unwrap()["txid"].as_str().unwrap().into()
    }
    pub fn tx(&self, ins: &[(&(String, u32), &str, u64)], outs: &[(&str, u64)]) -> String {
        let id = txid();
        let mut g = self.0.lock().unwrap();
        let n = g.txs.len() as u64;
        let time = g.time.unwrap_or(1_767_225_600) + n * 600;
        let vin: Vec<Value> = ins.iter().map(|((t, v), a, s)| json!({"txid": t, "vout": v, "is_coinbase": false, "prevout": {"scriptpubkey_address": a, "value": s}})).collect();
        let vout: Vec<Value> = outs.iter().map(|(a, s)| json!({"scriptpubkey_address": a, "value": s})).collect();
        g.txs.push(json!({"txid": id, "vin": vin, "vout": vout, "status": {"confirmed": true, "block_height": 800_000 + n, "block_time": time}}));
        id
    }
    /// The same, waiting for a block.
    pub fn unconfirmed(&self, ins: &[(&(String, u32), &str, u64)], outs: &[(&str, u64)]) -> String {
        let id = self.tx(ins, outs);
        self.0.lock().unwrap().txs.last_mut().unwrap()["status"] = json!({"confirmed": false});
        id
    }
    pub fn mine(&self, id: &str) {
        let mut g = self.0.lock().unwrap();
        let time = g.time.unwrap_or(1_767_300_000);
        g.txs.iter_mut().find(|t| t["txid"] == id).unwrap()["status"] = json!({"confirmed": true, "block_height": 899_999, "block_time": time});
    }
    /// It is replaced, or its block didn't last.
    pub fn drop(&self, id: &str) {
        self.0.lock().unwrap().txs.retain(|t| t["txid"] != id);
    }
    pub fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap().asked)
    }
    pub fn answer(&self, url: &str) -> (u16, Value) {
        let g = self.0.lock().unwrap();
        let (path, query) = url.split_once('?').unwrap_or((url, ""));
        if let Some(id) = path.split("/api/v1/tx/").nth(1) {
            return g.txs.iter().find(|t| t["txid"] == id).map_or((404, Value::Null), |t| (200, t.clone()));
        }
        if path.ends_with("/api/v1/blocks") {
            return (200, json!([{"height": 900_000, "timestamp": g.tip.unwrap_or(4_000_000_000)}]));
        }
        let Some(rest) = path.split("/api/v1/address/").nth(1) else { return (404, Value::Null) };
        let (a, stats) = rest.strip_suffix("/txs").map_or((rest, true), |a| (a, false));
        if let Some(status) = g.fails.get(a) {
            return (*status, Value::Null);
        }
        let at = |list: &Value, f: &dyn Fn(&Value) -> bool| list.as_array().unwrap().iter().any(f);
        let mut list: Vec<Value> = g.txs.iter().rev().filter(|t| !g.late.iter().any(|l| t["txid"] == *l)).filter(|t| at(&t["vout"], &|o| o["scriptpubkey_address"] == a) || at(&t["vin"], &|i| i["prevout"]["scriptpubkey_address"] == a)).cloned().collect();
        if stats {
            return (200, about(a, &list));
        }
        if let Some(after) = query.strip_prefix("after_txid=") {
            let n = list.iter().position(|t| t["txid"] == after).unwrap() + 1;
            list.drain(..n);
        }
        list.truncate(10);
        for t in &mut list {
            for i in t["vin"].as_array_mut().unwrap().iter_mut().skip(12) {
                i["prevout"] = Value::Null;
            }
        }
        (200, json!(list))
    }
    pub fn chain(&self, url: Option<&str>) -> Chain {
        let me = self.clone();
        let fetch: Fetch = Arc::new(move |_: &homebrew_server::State, url| {
            let url = url.to_string();
            me.0.lock().unwrap().asked.push(url.clone());
            let a = if me.0.lock().unwrap().down { Err("unreachable") } else { Ok(me.answer(&url)).map(|(s, v)| (s, v.to_string().into_bytes())) };
            let slow = me.0.lock().unwrap().slow;
            Box::pin(async move {
                if slow > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(slow)).await;
                }
                a
            })
        });
        Chain::new(url, &[]).with_fetch(fetch)
    }
}

/// What Mempool says of an address on Electrum: its balance and how many transactions, no counts of outputs.
fn about(a: &str, txs: &[Value]) -> Value {
    let part = |confirmed: bool| {
        let txs: Vec<&Value> = txs.iter().filter(|t| t["status"]["confirmed"] == confirmed).collect();
        let sum = |side: &str, of: &dyn Fn(&Value) -> Option<i64>| txs.iter().flat_map(|t| t[side].as_array().unwrap()).filter_map(of).sum::<i64>();
        let paid = sum("vout", &|o| (o["scriptpubkey_address"] == a).then(|| o["value"].as_i64().unwrap()));
        let took = sum("vin", &|i| (i["prevout"]["scriptpubkey_address"] == a).then(|| i["prevout"]["value"].as_i64().unwrap()));
        json!({"funded_txo_count": 0, "funded_txo_sum": (paid - took).max(0), "spent_txo_count": 0, "spent_txo_sum": (took - paid).max(0), "tx_count": txs.len()})
    };
    json!({"address": a, "chain_stats": part(true), "mempool_stats": part(false), "electrum": true})
}
