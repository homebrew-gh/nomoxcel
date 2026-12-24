//! Catching up after moves (SCHEMA §6.4), the part that thinks: which transactions moved recorded
//! coins, step by step, and how sure each match is. No database and no network here; `catchup.rs`
//! gathers what this works from. Whatever isn't sure is marked for the person, never guessed.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Value};

use crate::chain::Tx;

pub type Point = (String, u32);

/// A held coin, as far as finding it on the chain goes.
#[derive(Clone, Debug, Default)]
pub struct Held {
    pub id: String,
    pub sats: u64,
    /// As the chain writes it.
    pub address: Option<String>,
    pub at: Option<Point>,
    pub fund_id: Option<String>,
    pub owner_user_id: String,
    pub visibility: String,
    /// Whether every sat has a date, so that a transfer can take it.
    pub dated: bool,
}

#[derive(Default)]
pub struct Records {
    pub held: Vec<Held>,
    /// Where coins were that are sold or moved.
    pub gone: HashSet<Point>,
}

impl Records {
    /// What it made is here already: it was recorded, or it is where a coin came from.
    pub fn has_result_of(&self, tx: &Tx) -> bool {
        (0..tx.outputs.len() as u32).any(|n| {
            let at = (tx.txid.clone(), n);
            self.gone.contains(&at) || self.held.iter().any(|h| h.at.as_ref() == Some(&at))
        })
    }

    /// Whether a coin is recorded where this input took its sats, going by outpoint or address.
    pub fn explains(&self, at: &Point, address: Option<&str>) -> bool {
        self.gone.contains(at) || self.held.iter().any(|h| h.at.as_ref() == Some(at) || (h.at.is_none() && address.is_some() && h.address.as_deref() == address))
    }
}

/// The wallet each address belongs to, of the wallets whose setup is known.
pub type Addresses = HashMap<String, String>;

#[derive(Clone, Debug, PartialEq)]
enum Match {
    Coin(usize, &'static str),
    /// One of these; which one can't be told.
    Choose(Vec<usize>, &'static str),
    /// What an earlier move in the list made.
    Step,
    /// A coin that is recorded as sold or moved some other way.
    Gone,
    None,
}

/// An input: its transaction and its place there.
type In = (usize, usize);

struct Tracer<'a> {
    txs: Vec<&'a Tx>,
    index: HashMap<&'a str, usize>,
    records: &'a Records,
    found: HashMap<In, Match>,
    taken: HashSet<usize>,
    moves: HashSet<usize>,
}

impl<'a> Tracer<'a> {
    fn open(&self) -> Vec<In> {
        let all = self.txs.iter().enumerate().flat_map(|(t, tx)| (0..tx.inputs.len()).map(move |n| (t, n)));
        all.filter(|i| !self.found.contains_key(i)).collect()
    }

    /// Pairs open inputs with free coins that have the same key. Coins that can't be told apart are
    /// paired anyway when one transaction took every one of them: then it doesn't matter which is which.
    fn pair<K: Ord>(&mut self, how: &'static str, only: Option<usize>, of_input: impl Fn(&Tx, usize) -> Option<K>, of_coin: impl Fn(&Held) -> Option<K>) {
        let mut sides: BTreeMap<K, (Vec<In>, Vec<usize>)> = BTreeMap::new();
        for i in self.open().into_iter().filter(|(t, _)| only.is_none_or(|o| o == *t)) {
            if let Some(k) = of_input(self.txs[i.0], i.1) {
                sides.entry(k).or_default().0.push(i);
            }
        }
        for (n, h) in self.records.held.iter().enumerate().filter(|(n, h)| h.at.is_none() && !self.taken.contains(n)) {
            if let Some(side) = of_coin(h).and_then(|k| sides.get_mut(&k)) {
                side.1.push(n);
            }
        }
        for (inputs, coins) in sides.into_values().filter(|(_, coins)| !coins.is_empty()) {
            if inputs.len() == coins.len() && inputs.iter().all(|i| i.0 == inputs[0].0) {
                for (i, c) in inputs.into_iter().zip(coins) {
                    self.found.insert(i, Match::Coin(c, how));
                    self.taken.insert(c);
                }
            } else {
                for i in inputs {
                    self.found.insert(i, Match::Choose(coins.clone(), how));
                }
            }
        }
    }

    /// What a move made and a later transaction spent makes that one a move too.
    fn follow(&mut self) {
        loop {
            let next: Vec<In> = self
                .open()
                .into_iter()
                .filter(|(t, n)| self.index.get(self.txs[*t].inputs[*n].txid.as_str()).is_some_and(|p| self.moves.contains(p)))
                .collect();
            if next.is_empty() {
                return;
            }
            for i in next {
                self.found.insert(i, Match::Step);
                self.moves.insert(i.0);
            }
        }
    }
}

/// The transactions that moved recorded coins and aren't recorded themselves, the oldest first.
pub fn moves(txs: &HashMap<String, Arc<Tx>>, addresses: &Addresses, records: &Records) -> Vec<Value> {
    let mut list: Vec<&Tx> = txs.values().map(Arc::as_ref).filter(|t| t.whole() && !t.inputs.is_empty() && !records.has_result_of(t)).collect();
    list.sort_by_key(|t| (t.height.unwrap_or(u64::MAX), &t.txid));
    let index = list.iter().enumerate().map(|(n, t)| (t.txid.as_str(), n)).collect();
    let mut t = Tracer { txs: list, index, records, found: HashMap::new(), taken: HashSet::new(), moves: HashSet::new() };

    for i in t.open() {
        let s = &t.txs[i.0].inputs[i.1];
        let at = (s.txid.clone(), s.vout);
        if let Some(n) = records.held.iter().position(|h| h.at.as_ref() == Some(&at)) {
            t.found.insert(i, Match::Coin(n, "outpoint"));
            t.taken.insert(n);
        } else if records.gone.contains(&at) {
            t.found.insert(i, Match::Gone);
        }
    }
    t.pair("address", None, |tx, n| Some((tx.inputs[n].address.clone()?, tx.inputs[n].sats?)), |h| Some((h.address.clone()?, h.sats)));
    t.pair("address", None, |tx, n| tx.inputs[n].address.clone(), |h| h.address.clone());
    t.moves = t.found.iter().filter(|(_, m)| matches!(m, Match::Coin(..) | Match::Choose(..))).map(|(i, _)| i.0).collect();
    t.follow();
    // The amount alone says little: it counts in a transaction already known to be a move, or when it
    // fits every coin the transaction took. A coin whose address says otherwise is left out.
    let by_amount = |t: &mut Tracer, only: usize| t.pair("amount", Some(only), |tx, n| tx.inputs[n].sats, |h| h.address.is_none().then_some(h.sats));
    for n in 0..t.txs.len() {
        if t.moves.contains(&n) {
            by_amount(&mut t, n);
        }
    }
    for n in (0..t.txs.len()).rev() {
        if t.moves.contains(&n) {
            continue;
        }
        let (found, taken) = (t.found.clone(), t.taken.clone());
        by_amount(&mut t, n);
        if (0..t.txs[n].inputs.len()).all(|i| t.found.get(&(n, i)).is_some_and(|m| matches!(m, Match::Coin(..) | Match::Choose(..)))) {
            t.moves.insert(n);
        } else {
            (t.found, t.taken) = (found, taken);
        }
    }
    t.follow();
    in_order(&t).into_iter().map(|n| describe(&t, n, addresses)).collect()
}

/// Oldest first, and never before a move it builds on, also within one block.
fn in_order(t: &Tracer) -> Vec<usize> {
    let mut left: Vec<usize> = t.moves.iter().copied().collect();
    left.sort();
    let mut out: Vec<usize> = vec![];
    while !left.is_empty() {
        let ready = left.iter().position(|n| {
            t.txs[*n].inputs.iter().all(|i| t.index.get(i.txid.as_str()).is_none_or(|p| !left.contains(p)))
        });
        out.push(left.remove(ready.unwrap_or(0)));
    }
    out
}

fn describe(t: &Tracer, n: usize, addresses: &Addresses) -> Value {
    let tx = t.txs[n];
    let held = &t.records.held;
    let mut why = vec![];
    let mut say = |w: &'static str| {
        if !why.contains(&w) {
            why.push(w);
        }
    };
    if !tx.confirmed {
        say("unconfirmed");
    }
    let mut coins: Vec<&Held> = vec![];
    let mut from: HashSet<&str> = HashSet::new();
    let inputs: Vec<Value> = tx
        .inputs
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let sats = s.sats.unwrap_or(0);
            from.extend(s.address.as_ref().and_then(|a| addresses.get(a)).map(String::as_str));
            let mut v = json!({"txid": s.txid, "vout": s.vout, "address": s.address, "amount_sats": sats, "match": "none", "utxo_id": null, "choices": []});
            match t.found.get(&(n, i)).unwrap_or(&Match::None) {
                Match::Coin(c, how) => {
                    let c = &held[*c];
                    v["match"] = json!(how);
                    v["utxo_id"] = json!(c.id);
                    coins.push(c);
                    if c.sats != sats {
                        say("amount_differs");
                    }
                    if *how == "amount" {
                        say("by_amount");
                    }
                }
                Match::Choose(list, _) => {
                    v["match"] = json!("choose");
                    v["choices"] = list.iter().map(|c| json!(held[*c].id)).collect();
                    say("choose");
                }
                Match::Step => {
                    v["match"] = json!("step");
                    say("waits");
                }
                Match::Gone => {
                    v["match"] = json!("gone");
                    say("gone");
                }
                Match::None => say("no_match"),
            }
            v
        })
        .collect();
    let next: HashSet<u32> = (0..t.txs.len())
        .filter(|m| t.moves.contains(m))
        .flat_map(|m| t.txs[m].inputs.iter().filter(|s| s.txid == tx.txid).map(|s| s.vout))
        .collect();
    // An output of nothing is a remark in the transaction, not a coin.
    let real: Vec<(u32, &Option<String>, u64)> = tx.outputs.iter().enumerate().filter(|(_, o)| o.1 > 0).map(|(n, (a, v))| (n as u32, a, *v)).collect();
    let wallet = |a: &Option<String>| a.as_ref().and_then(|a| addresses.get(a));
    // The change went back to a wallet it came from, or is the one nothing is known of, or the smaller.
    let change = (real.len() == 2).then(|| {
        let rank = |o: &(u32, &Option<String>, u64)| {
            let w = wallet(o.1);
            let back = w.is_some_and(|w| from.contains(w.as_str()));
            (back, w.is_none() && !next.contains(&o.0), std::cmp::Reverse(o.2))
        };
        real.iter().max_by_key(|o| rank(o)).expect("two").0
    });
    let outputs: Vec<Value> = real
        .iter()
        .map(|(vout, a, v)| {
            let kind = if wallet(a).is_some() { "wallet" } else if next.contains(vout) { "step" } else { "unknown" };
            if kind == "unknown" {
                say("unknown_output");
            }
            let role = if real.len() > 2 { None } else { Some(if change == Some(*vout) { "change" } else { "destination" }) };
            json!({"vout": vout, "address": a, "amount_sats": v, "wallet_id": wallet(a), "kind": kind, "role": role})
        })
        .collect();
    if real.len() > 2 || real.is_empty() {
        say("too_many_outputs");
    }
    if coins.windows(2).any(|c| c[0].fund_id != c[1].fund_id) {
        say("funds_differ");
    }
    if coins.windows(2).any(|c| (&c[0].owner_user_id, &c[0].visibility) != (&c[1].owner_user_id, &c[1].visibility)) {
        say("people_differ");
    }
    if coins.iter().any(|c| !c.dated) {
        say("no_date");
    }
    let total = |list: &[Value]| list.iter().filter_map(|v| v["amount_sats"].as_u64()).sum::<u64>();
    json!({
        "txid": tx.txid,
        "date": tx.date(),
        "network_fees_sats": total(&inputs).saturating_sub(total(&outputs)),
        "inputs": inputs,
        "outputs": outputs,
        "unsure": why,
    })
}

/// What is in each known wallet now: (sats, outputs), and the outputs that no record and no listed
/// move accounts for.
pub fn on_chain(txs: &HashMap<String, Arc<Tx>>, addresses: &Addresses, records: &Records, moves: &[Value]) -> (HashMap<String, (u64, u64)>, Vec<Value>) {
    let spent: HashSet<(&str, u32)> = txs.values().flat_map(|t| t.inputs.iter().map(|i| (i.txid.as_str(), i.vout))).collect();
    let listed: HashSet<&str> = moves.iter().filter_map(|m| m["txid"].as_str()).collect();
    let mut sums: HashMap<String, (u64, u64)> = HashMap::new();
    let mut other = vec![];
    for t in txs.values() {
        for (n, (a, v)) in t.outputs.iter().enumerate() {
            let Some(w) = a.as_ref().and_then(|a| addresses.get(a)) else { continue };
            if spent.contains(&(t.txid.as_str(), n as u32)) {
                continue;
            }
            let sum = sums.entry(w.clone()).or_default();
            *sum = (sum.0 + v, sum.1 + 1);
            let recorded = records.held.iter().any(|h| h.at == Some((t.txid.clone(), n as u32)) || (h.at.is_none() && h.address == *a && h.sats == *v));
            if !recorded && !listed.contains(t.txid.as_str()) {
                other.push(json!({"txid": t.txid, "vout": n, "address": a, "amount_sats": v, "date": t.date(), "wallet_id": w}));
            }
        }
    }
    other.sort_by_key(|o| (o["date"].as_str().unwrap_or("9").to_string(), o["txid"].as_str().unwrap_or("").to_string()));
    (sums, other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::Spent;

    const T0: u64 = 1_700_000_000;

    /// A made-up chain: names stand for txids and addresses.
    #[derive(Default)]
    struct World {
        txs: HashMap<String, Arc<Tx>>,
        addresses: Addresses,
        records: Records,
    }
    impl World {
        /// `ins`: (txid, vout) of a transaction here, or an outpoint and what it held.
        fn tx(&mut self, id: &str, height: u64, ins: &[(&str, u32, &str, u64)], outs: &[(&str, u64)]) -> &mut Self {
            let inputs = ins.iter().map(|(t, n, a, v)| Spent { txid: t.to_string(), vout: *n, address: Some(a.to_string()), sats: Some(*v) }).collect();
            let outputs = outs.iter().map(|(a, v)| (Some(a.to_string()), *v)).collect();
            self.txs.insert(id.into(), Arc::new(Tx { txid: id.into(), confirmed: true, height: Some(height), time: Some(T0 + height), inputs, outputs }));
            self
        }
        fn coin(&mut self, id: &str, sats: u64, address: Option<&str>) -> &mut Self {
            self.records.held.push(Held { id: id.into(), sats, address: address.map(Into::into), dated: true, ..Default::default() });
            self
        }
        fn owns(&mut self, wallet: &str, list: &[&str]) -> &mut Self {
            self.addresses.extend(list.iter().map(|a| (a.to_string(), wallet.to_string())));
            self
        }
        fn moves(&self) -> Vec<Value> {
            moves(&self.txs, &self.addresses, &self.records)
        }
    }
    fn ids(m: &[Value]) -> Vec<&str> {
        m.iter().map(|m| m["txid"].as_str().unwrap()).collect()
    }
    fn unsure(m: &Value) -> Vec<&str> {
        m["unsure"].as_array().unwrap().iter().map(|w| w.as_str().unwrap()).collect()
    }
    fn how(m: &Value) -> Vec<(&str, Option<&str>)> {
        m["inputs"].as_array().unwrap().iter().map(|i| (i["match"].as_str().unwrap(), i["utxo_id"].as_str())).collect()
    }

    #[test]
    fn a_coin_moved_whole() {
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c", 1000, Some("a1")).tx("m", 5, &[("buy", 0, "a1", 1000)], &[("v1", 990)]);
        let m = w.moves();
        assert_eq!((ids(&m), how(&m[0]), unsure(&m[0])), (vec!["m"], vec![("address", Some("c"))], vec![]));
        assert_eq!((&m[0]["network_fees_sats"], &m[0]["outputs"][0]["wallet_id"], &m[0]["outputs"][0]["role"]), (&json!(10), &json!("vault"), &json!("destination")));
        assert_eq!(m[0]["date"], "2023-11-14");
        // With its transaction id saved it is certain.
        w.records.held[0].at = Some(("buy".into(), 0));
        assert_eq!(how(&w.moves()[0]), [("outpoint", Some("c"))]);
        // Once recorded it isn't offered again.
        w.records.held.clear();
        w.records.gone.insert(("buy".into(), 0));
        w.records.held.push(Held { id: "new".into(), sats: 990, at: Some(("m".into(), 0)), ..Default::default() });
        assert_eq!(w.moves(), Vec::<Value>::new());
    }

    /// Two wallets into one, then on to the vault.
    fn two_steps(w: &mut World) {
        let ins: Vec<(String, u32, String, u64)> = (0..30).map(|i| (format!("buy{i}"), 0, format!("{}{i}", if i % 2 == 0 { "a" } else { "b" }), 1000 + i)).collect();
        for (_, _, a, v) in &ins {
            w.coin(&format!("c-{a}"), *v, Some(a));
        }
        let total: u64 = ins.iter().map(|i| i.3).sum();
        let refs: Vec<(&str, u32, &str, u64)> = ins.iter().map(|(t, n, a, v)| (t.as_str(), *n, a.as_str(), *v)).collect();
        w.tx("join", 10, &refs, &[("s1", total - 500)]);
        w.tx("up", 20, &[("join", 0, "s1", total - 500)], &[("v1", total - 700)]);
        w.owns("vault", &["v1", "v2"]);
    }

    #[test]
    fn two_moves_in_a_row_with_only_the_last_wallet_known() {
        let mut w = World::default();
        two_steps(&mut w);
        let m = w.moves();
        assert_eq!(ids(&m), ["join", "up"]);
        assert!(how(&m[0]).iter().all(|(h, id)| *h == "address" && id.is_some()));
        assert_eq!((m[0]["inputs"].as_array().unwrap().len(), unsure(&m[0]), &m[0]["outputs"][0]["kind"]), (30, vec![], &json!("step")));
        assert_eq!((how(&m[1]), unsure(&m[1])), (vec![("step", None)], vec!["waits"]));
        // The same with every wallet known, and then the step in between has a wallet too.
        w.owns("a", &["a0", "a2"]).owns("s", &["s1"]);
        assert_eq!((ids(&w.moves()), &w.moves()[0]["outputs"][0]["wallet_id"]), (vec!["join", "up"], &json!("s")));
    }

    #[test]
    fn steps_in_one_block_come_in_order() {
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c", 1000, Some("a1"));
        w.tx("a-last", 5, &[("z-first", 0, "s1", 990)], &[("v1", 980)]).tx("z-first", 5, &[("buy", 0, "a1", 1000)], &[("s1", 990)]);
        assert_eq!(ids(&w.moves()), ["z-first", "a-last"]);
    }

    #[test]
    fn change_is_told_from_the_destination() {
        for (outs, wallets, want) in [
            // Back to the wallet it came from, even when it is the larger part.
            (vec![("a9", 700), ("v1", 290)], vec![("vault", "v1"), ("a", "a1"), ("a", "a9")], ("v1", "a9", vec![])),
            // Not known to be anyone's: the person has to say.
            (vec![("x", 700), ("v1", 290)], vec![("vault", "v1")], ("v1", "x", vec!["unknown_output"])),
        ] {
            let mut w = World::default();
            w.coin("c", 1000, Some("a1")).tx("m", 5, &[("buy", 0, "a1", 1000)], &outs);
            for (n, a) in wallets {
                w.owns(n, &[a]);
            }
            let m = w.moves();
            let by = |role: &str| m[0]["outputs"].as_array().unwrap().iter().find(|o| o["role"] == role).unwrap()["address"].clone();
            assert_eq!((by("destination"), by("change"), unsure(&m[0])), (json!(want.0), json!(want.1), want.2));
        }
    }

    #[test]
    fn what_is_unsure_is_marked() {
        // Equal coins at one address, all taken by one transaction: it doesn't matter which is which.
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c1", 1000, Some("a")).coin("c2", 1000, Some("a"));
        w.tx("m", 5, &[("b1", 0, "a", 1000), ("b2", 0, "a", 1000)], &[("v1", 1990)]);
        assert_eq!((how(&w.moves()[0]).len(), unsure(&w.moves()[0])), (2, vec![]));
        // Only one of them went.
        w.txs.clear();
        w.tx("m", 5, &[("b1", 0, "a", 1000)], &[("v1", 990)]);
        let m = w.moves();
        assert_eq!((how(&m[0]), unsure(&m[0]), &m[0]["inputs"][0]["choices"]), (vec![("choose", None)], vec!["choose"], &json!(["c1", "c2"])));

        // A recorded amount that is a little off.
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c", 1005, Some("a")).tx("m", 5, &[("b", 0, "a", 1000)], &[("v1", 990)]);
        assert_eq!((how(&w.moves()[0]), unsure(&w.moves()[0])), (vec![("address", Some("c"))], vec!["amount_differs"]));

        // No address: the amount is all there is.
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c", 1000, None).tx("m", 5, &[("b", 0, "a", 1000)], &[("v1", 990)]);
        assert_eq!((how(&w.moves()[0]), unsure(&w.moves()[0])), (vec![("amount", Some("c"))], vec!["by_amount"]));
        // It says otherwise when the coin's address is another.
        w.records.held[0].address = Some("elsewhere".into());
        assert_eq!(w.moves(), Vec::<Value>::new());

        // One known, one not.
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c", 1000, Some("a")).tx("m", 5, &[("b", 0, "a", 1000), ("q", 0, "q", 77)], &[("v1", 990)]);
        assert_eq!((how(&w.moves()[0]), unsure(&w.moves()[0])), (vec![("address", Some("c")), ("none", None)], vec!["no_match"]));

        // Different funds, and more outputs than a transfer has.
        let mut w = World::default();
        w.owns("vault", &["v1"]).coin("c", 1000, Some("a")).coin("d", 2000, Some("b"));
        w.records.held[1].fund_id = Some("f".into());
        w.tx("m", 5, &[("b", 0, "a", 1000), ("q", 0, "b", 2000)], &[("v1", 900), ("x", 5), ("y", 6)]);
        assert_eq!(unsure(&w.moves()[0]), ["unknown_output", "too_many_outputs", "funds_differ"]);
        // A remark in a transaction isn't an output to settle.
        w.tx("m", 5, &[("b", 0, "a", 1000), ("q", 0, "b", 2000)], &[("v1", 2900), ("remark", 0)]);
        assert_eq!(unsure(&w.moves()[0]), ["funds_differ"]);
    }

    #[test]
    fn a_plain_payment_is_not_a_move() {
        let mut w = World::default();
        // An exchange paid the vault, and one of its inputs happens to have a coin's amount.
        w.owns("vault", &["v1"]).coin("c", 1000, None);
        w.tx("pay", 5, &[("p", 0, "x", 1000), ("p", 1, "y", 99_999)], &[("v1", 5000), ("z", 90_000)]);
        assert_eq!(w.moves(), Vec::<Value>::new());
        let (sums, other) = on_chain(&w.txs, &w.addresses, &w.records, &[]);
        assert_eq!((sums["vault"], other.len(), &other[0]["amount_sats"]), ((5000, 1), 1, &json!(5000)));
        // A coin recorded with that address and amount explains it.
        w.coin("d", 5000, Some("v1"));
        assert_eq!(on_chain(&w.txs, &w.addresses, &w.records, &[]).1, Vec::<Value>::new());
    }

    #[test]
    fn a_wallet_holds_what_was_not_spent() {
        let mut w = World::default();
        two_steps(&mut w);
        w.owns("s", &["s1"]);
        let m = w.moves();
        let (sums, other) = on_chain(&w.txs, &w.addresses, &w.records, &m);
        assert_eq!((sums.get("s"), sums["vault"].1, other.len()), (None, 1, 0));
    }
}
