//! Watching addresses (SCHEMA §6.2), the part that thinks: what an address's transactions say about
//! the coins recorded there. No database and no network here; `watch.rs` gathers what this works from.
//! A coin counts as moved only because a transaction spends it, never because something is missing.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::chain::Tx;
use crate::trace::Point;

/// A held coin recorded at the address.
#[derive(Clone, Debug)]
pub struct Coin {
    pub id: String,
    pub sats: u64,
    pub at: Option<Point>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Spender {
    pub txid: String,
    pub confirmed: bool,
    pub time: Option<u64>,
}

/// Something the address was paid.
#[derive(Clone, Debug, PartialEq)]
pub struct Paid {
    pub at: Point,
    pub sats: u64,
    pub confirmed: bool,
    pub time: Option<u64>,
    pub spent: Option<Spender>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    Ok(Paid),
    /// Spent. The amount is what the chain says it held.
    Moved(Paid, Spender),
    /// Another amount than recorded.
    Differs(Paid),
    NotFound,
    /// More than one payment could be this coin.
    Ambiguous,
    /// The recorded output isn't among the address's payments. Why, only its transaction can tell.
    Elsewhere,
}

/// What `address` was paid, and what has spent it.
pub fn paid(address: &str, txs: &[Arc<Tx>]) -> Vec<Paid> {
    let mut spent: HashMap<(&str, u32), &Tx> = HashMap::new();
    for t in txs {
        for i in &t.inputs {
            spent.insert((&i.txid, i.vout), t);
        }
    }
    let mut out = vec![];
    for t in txs {
        for (n, (a, sats)) in t.outputs.iter().enumerate() {
            if a.as_deref() == Some(address) && *sats > 0 {
                let by = spent.get(&(t.txid.as_str(), n as u32));
                out.push(Paid {
                    at: (t.txid.clone(), n as u32),
                    sats: *sats,
                    confirmed: t.confirmed,
                    time: t.time,
                    spent: by.map(|s| Spender { txid: s.txid.clone(), confirmed: s.confirmed, time: s.time }),
                });
            }
        }
    }
    out
}

fn seen(coin: &Coin, p: &Paid) -> Verdict {
    match &p.spent {
        Some(s) => Verdict::Moved(p.clone(), s.clone()),
        None if p.sats != coin.sats => Verdict::Differs(p.clone()),
        None => Verdict::Ok(p.clone()),
    }
}

/// What became of each coin, and the unspent payments that are none of them. `taken` is where
/// recorded coins are or were, held or not.
pub fn judge(coins: &[Coin], paid: &[Paid], taken: &HashSet<Point>) -> (Vec<(String, Verdict)>, Vec<Paid>) {
    let mut verdicts = vec![];
    let mut free: Vec<&Paid> = paid.iter().filter(|p| !taken.contains(&p.at)).collect();
    for c in coins {
        if let Some(at) = &c.at {
            verdicts.push((c.id.clone(), paid.iter().find(|p| p.at == *at).map_or(Verdict::Elsewhere, |p| seen(c, p))));
            free.retain(|p| p.at != *at);
        }
    }
    // Coins without a transaction id go by their amount, then by being the only one left.
    let mut left: Vec<&Coin> = coins.iter().filter(|c| c.at.is_none()).collect();
    let mut unsure = false;
    while let Some(sats) = left.iter().map(|c| c.sats).find(|s| free.iter().any(|p| p.sats == *s)) {
        let (same, others): (Vec<&Coin>, _) = left.into_iter().partition(|c| c.sats == sats);
        let (fits, rest): (Vec<&Paid>, _) = free.into_iter().partition(|p| p.sats == sats);
        (left, free) = (others, rest);
        let unspent = fits.iter().filter(|p| p.spent.is_none()).count();
        let one_way = fits.iter().all(|p| p.spent.as_ref().map(|s| &s.txid) == fits[0].spent.as_ref().map(|s| &s.txid));
        // Which is which matters only where they fared differently.
        if (same.len() <= fits.len() && (unspent == fits.len() || one_way)) || (same.len() == fits.len() && unspent == 0) {
            // The oldest payments are the coins; what came later is new.
            let mut fits = fits;
            fits.sort_by_key(|p| (p.time.unwrap_or(u64::MAX), p.at.clone()));
            for (c, p) in same.iter().zip(&fits) {
                verdicts.push((c.id.clone(), seen(c, p)));
            }
            free.extend(&fits[same.len()..]);
        } else {
            unsure = true;
            verdicts.extend(same.iter().map(|c| (c.id.clone(), Verdict::Ambiguous)));
        }
    }
    match (left.as_slice(), free.as_slice()) {
        ([], _) => {}
        (coins, []) => verdicts.extend(coins.iter().map(|c| (c.id.clone(), Verdict::NotFound))),
        ([c], [p]) => {
            verdicts.push((c.id.clone(), seen(c, p)));
            free.clear();
        }
        (coins, _) => {
            unsure = true;
            verdicts.extend(coins.iter().map(|c| (c.id.clone(), Verdict::Ambiguous)));
        }
    }
    // Where it isn't clear which payment is a coin, none can be called new.
    let new = if unsure { vec![] } else { free.into_iter().filter(|p| p.spent.is_none()).cloned().collect() };
    (verdicts, new)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(n: u8, sats: u64, spent: Option<&str>) -> Paid {
        let spent = spent.map(|t| Spender { txid: t.into(), confirmed: true, time: Some(99) });
        Paid { at: (format!("t{n}"), 0), sats, confirmed: true, time: Some(n as u64), spent }
    }
    fn c(id: &str, sats: u64, at: Option<u8>) -> Coin {
        Coin { id: id.into(), sats, at: at.map(|n| (format!("t{n}"), 0)) }
    }
    /// Each coin's verdict in a word, with the payment it was matched to, then what is new.
    fn run(coins: &[Coin], paid: &[Paid], taken: &[u8]) -> (String, String) {
        let taken = taken.iter().map(|n| (format!("t{n}"), 0)).collect();
        let (mut v, new) = judge(coins, paid, &taken);
        v.sort_by(|a, b| a.0.cmp(&b.0));
        let word = |v: &Verdict| match v {
            Verdict::Ok(p) => format!("ok {}", p.at.0),
            Verdict::Moved(p, s) => format!("moved {} by {}", p.at.0, s.txid),
            Verdict::Differs(p) => format!("differs {}", p.at.0),
            Verdict::NotFound => "not_found".into(),
            Verdict::Ambiguous => "ambiguous".into(),
            Verdict::Elsewhere => "elsewhere".into(),
        };
        (v.iter().map(|(i, v)| format!("{i}: {}", word(v))).collect::<Vec<_>>().join(", "), new.iter().map(|p| p.at.0.clone()).collect::<Vec<_>>().join(" "))
    }

    #[test]
    fn what_a_payment_says_of_a_coin() {
        let s = Some("x");
        for (coins, paid, taken, want, new) in [
            // With a transaction id.
            (vec![c("a", 5, Some(1))], vec![p(1, 5, None)], vec![], "a: ok t1", ""),
            (vec![c("a", 5, Some(1))], vec![p(1, 5, s)], vec![], "a: moved t1 by x", ""),
            (vec![c("a", 5, Some(1))], vec![p(1, 6, None)], vec![], "a: differs t1", ""),
            (vec![c("a", 5, Some(1))], vec![p(2, 5, s)], vec![], "a: elsewhere", ""),
            (vec![c("a", 5, Some(1))], vec![p(1, 5, None), p(2, 5, None), p(3, 5, s)], vec![], "a: ok t1", "t2"),
            // Without one.
            (vec![c("a", 5, None)], vec![p(1, 5, None)], vec![], "a: ok t1", ""),
            (vec![c("a", 5, None)], vec![p(1, 5, s)], vec![], "a: moved t1 by x", ""),
            (vec![c("a", 5, None)], vec![p(1, 6, None)], vec![], "a: differs t1", ""),
            (vec![c("a", 5, None)], vec![], vec![], "a: not_found", ""),
            (vec![c("a", 5, None)], vec![p(1, 5, None), p(2, 5, None)], vec![], "a: ok t1", "t2"),
            // An address used twice, spent once: which one was the coin can't be told.
            (vec![c("a", 5, None)], vec![p(1, 5, s), p(2, 5, None)], vec![], "a: ambiguous", ""),
            (vec![c("a", 5, None)], vec![p(1, 5, s), p(2, 5, Some("y"))], vec![], "a: ambiguous", ""),
            (vec![c("a", 5, None)], vec![p(1, 6, s), p(2, 7, None)], vec![], "a: ambiguous", ""),
            // The other payment is another coin's, now or before.
            (vec![c("a", 5, None)], vec![p(1, 5, s), p(2, 5, None)], vec![1], "a: ok t2", ""),
            (vec![c("a", 5, None), c("b", 5, Some(1))], vec![p(1, 5, s), p(2, 5, None)], vec![], "a: ok t2, b: moved t1 by x", ""),
            // Several alike: all gone one way, all gone, or not.
            (vec![c("a", 5, None), c("b", 5, None)], vec![p(1, 5, s), p(2, 5, s)], vec![], "a: moved t1 by x, b: moved t2 by x", ""),
            (vec![c("a", 5, None), c("b", 5, None)], vec![p(1, 5, s), p(2, 5, Some("y"))], vec![], "a: moved t1 by x, b: moved t2 by y", ""),
            (vec![c("a", 5, None), c("b", 5, None)], vec![p(1, 5, s), p(2, 5, None)], vec![], "a: ambiguous, b: ambiguous", ""),
            (vec![c("a", 5, None), c("b", 5, None)], vec![p(1, 5, None)], vec![], "a: ambiguous, b: ambiguous", ""),
            // One amount fits, the other is a little off.
            (vec![c("a", 5, None), c("b", 8, None)], vec![p(1, 5, None), p(2, 9, s)], vec![], "a: ok t1, b: moved t2 by x", ""),
            (vec![c("a", 5, None), c("b", 8, None)], vec![p(1, 6, None), p(2, 9, None)], vec![], "a: ambiguous, b: ambiguous", ""),
        ] {
            assert_eq!(run(&coins, &paid, &taken), (want.to_string(), new.to_string()), "{coins:?} {paid:?}");
        }
    }
}
