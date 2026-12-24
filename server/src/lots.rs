//! What a coin is made of, and what is left of a purchase (SCHEMA §2.3 to §2.6, INVARIANTS N3, N6).

use crate::exact::Exact;

pub const SATS_PER_BTC: u64 = 100_000_000;

/// The part of one purchase that goes into a new coin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Share {
    pub purchase_id: String,
    /// What arrives in the coin.
    pub sats: u64,
    /// This purchase's part of the network fee.
    pub fees_sats: u64,
}

/// One allocation of a coin's group, with what it cost.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Piece {
    /// `None` for a manual-basis lot.
    pub purchase_id: Option<String>,
    /// `YYYY-MM-DD`.
    pub acquired: Option<String>,
    pub sats: u64,
    pub basis_usd: Exact,
}

impl Piece {
    /// Sats from a purchase cost what the purchase's price says.
    pub fn bought(purchase_id: &str, date: &str, sats: u64, price_usd_per_btc: &Exact) -> Self {
        Piece {
            purchase_id: Some(purchase_id.to_owned()),
            acquired: Some(date.to_owned()),
            sats,
            basis_usd: price_usd_per_btc.share(sats, SATS_PER_BTC),
        }
    }
}

/// A coin and everything it was made from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Coin {
    pub sats: u64,
    pub fees_sats: u64,
    pub wallet_id: Option<String>,
    pub fund_id: Option<String>,
    pub received: Option<String>,
    /// Used only when the coin has no pieces.
    pub stored_usd_per_btc: Option<Exact>,
    pub pieces: Vec<Piece>,
}

/// A lot as a sale would use it, scaled to what the coin holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lot {
    /// Which of the coin's pieces it comes from; `None` for sats no piece accounts for.
    pub piece: Option<usize>,
    pub purchase_id: Option<String>,
    pub acquired: Option<String>,
    pub sats: u64,
    pub basis_usd: Exact,
}

fn sum(values: impl IntoIterator<Item = u64>) -> Option<u64> {
    values.into_iter().try_fold(0u64, |a, b| a.checked_add(b))
}

/// Splits `total` in proportion to `capacities`, whole sats only, never more than a capacity. What
/// rounding leaves over goes one sat each to the largest remainders; equal ones by key, then place.
/// `None` when it can't be done.
pub fn share_out(capacities: &[u64], total: u64, keys: &[&str]) -> Option<Vec<u64>> {
    if capacities.len() != keys.len() {
        return None;
    }
    let room = sum(capacities.iter().copied())?;
    if total > room {
        return None;
    }
    if room == 0 {
        return Some(vec![0; capacities.len()]);
    }
    let product = |c: u64| u128::from(total) * u128::from(c);
    let room = u128::from(room);
    let mut shares: Vec<u64> = capacities
        .iter()
        .map(|&c| (product(c) / room) as u64)
        .collect();
    let mut left = total - sum(shares.iter().copied())?;
    let mut order: Vec<usize> = (0..capacities.len()).collect();
    order.sort_by(|&a, &b| {
        (product(capacities[b]) % room)
            .cmp(&(product(capacities[a]) % room))
            .then_with(|| keys[a].cmp(keys[b]))
            .then(a.cmp(&b))
    });
    for i in order {
        if left == 0 {
            break;
        }
        if shares[i] < capacities[i] {
            shares[i] += 1;
            left -= 1;
        }
    }
    (left == 0).then_some(shares)
}

/// The network fee, split over the purchases in proportion to the sats taken from each. A purchase
/// giving no sats is left out. `None` when the fee is more than all of them.
pub fn split_fees(gross: &[(String, u64)], fees_sats: u64) -> Option<Vec<Share>> {
    let taken: Vec<&(String, u64)> = gross.iter().filter(|(_, sats)| *sats > 0).collect();
    let sats: Vec<u64> = taken.iter().map(|(_, s)| *s).collect();
    let keys: Vec<&str> = taken.iter().map(|(id, _)| id.as_str()).collect();
    let fees = share_out(&sats, fees_sats, &keys)?;
    Some(
        taken
            .iter()
            .zip(fees)
            .map(|((id, sats), fee)| Share {
                purchase_id: id.clone(),
                sats: sats - fee,
                fees_sats: fee,
            })
            .collect(),
    )
}

/// What a coin cost. A coin holding less than its pieces costs its share of them, and one holding
/// more never costs more than them.
pub fn basis(coin: &Coin) -> Exact {
    let held = coin.pieces.iter().map(|p| p.sats).sum::<u64>();
    if held > 0 {
        let cost: Exact = coin.pieces.iter().map(|p| p.basis_usd.clone()).sum();
        return if coin.sats < held {
            cost.share(coin.sats, held)
        } else {
            cost
        };
    }
    match &coin.stored_usd_per_btc {
        Some(price) if price.is_positive() => price.share(coin.sats, SATS_PER_BTC),
        _ => Exact::zero(),
    }
}

/// The coin's lots, oldest first. They always add up to its sats: what no piece accounts for is a
/// lot without a purchase, costing nothing.
pub fn lots(coin: &Coin) -> Vec<Lot> {
    if coin.sats == 0 {
        return vec![];
    }
    let unknown = |sats, basis_usd| Lot {
        piece: None,
        purchase_id: None,
        acquired: coin.received.clone(),
        sats,
        basis_usd,
    };
    let mut pieces: Vec<(usize, &Piece)> = coin.pieces.iter().enumerate().filter(|(_, p)| p.sats > 0).collect();
    pieces.sort_by(|(_, a), (_, b)| (&a.acquired, &a.purchase_id).cmp(&(&b.acquired, &b.purchase_id)));
    let total: u64 = pieces.iter().map(|(_, p)| p.sats).sum();
    let Some(last) = pieces.len().checked_sub(1) else {
        return vec![unknown(coin.sats, basis(coin))];
    };
    let backed = coin.sats.min(total);
    let mut given = 0;
    let mut out = vec![];
    for (i, (piece, p)) in pieces.iter().enumerate() {
        let sats = if i == last {
            backed - given
        } else {
            (u128::from(backed) * u128::from(p.sats) / u128::from(total)) as u64
        };
        given += sats;
        if sats > 0 {
            out.push(Lot {
                piece: Some(*piece),
                purchase_id: p.purchase_id.clone(),
                acquired: p.acquired.clone(),
                sats,
                basis_usd: p.basis_usd.share(sats, p.sats),
            });
        }
    }
    if coin.sats > backed {
        out.push(unknown(coin.sats - backed, Exact::zero()));
    }
    out
}
