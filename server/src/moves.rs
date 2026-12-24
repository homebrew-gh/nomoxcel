//! What an assignment, a sale and a transfer do to lots (SCHEMA §3.2, INVARIANTS N3, N6), step for
//! step as today's `relayMutations.ts`, `spendMath.ts` and `transferMath.ts`, in exact arithmetic.
//! No database here: `ops.rs` reads the coins, calls these and stores what they answer.

use crate::exact::Exact;
use crate::lots::{lots, share_out, split_fees, Coin, Piece, Share, SATS_PER_BTC};

/// An allocation as it is stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Alloc {
    /// `None` for a manual-basis lot.
    pub purchase_id: Option<String>,
    /// Kept for manual-basis lots; a purchase knows its own date.
    pub acquired: Option<String>,
    pub sats: u64,
    pub fees_sats: u64,
    /// What a manual-basis lot cost; a purchase's lot costs what its price says.
    pub basis_usd: Option<Exact>,
}

impl Alloc {
    fn of(piece: &Piece, sats: u64, fees_sats: u64) -> Alloc {
        let manual = piece.purchase_id.is_none();
        Alloc {
            purchase_id: piece.purchase_id.clone(),
            acquired: piece.acquired.clone().filter(|_| manual),
            sats,
            fees_sats,
            basis_usd: manual.then(|| piece.basis_usd.share(sats, piece.sats)),
        }
    }
}

/// The new coin's lots, from what is taken of each purchase and what each has left. `None` when the
/// fee takes everything, a purchase hasn't that much left, or one is named twice.
pub fn assign(take: &[(String, u64)], left: &[u64], fees_sats: u64) -> Option<Vec<Share>> {
    let gross = take.iter().try_fold(0u64, |sum, (_, sats)| sum.checked_add(*sats))?;
    let twice = take.iter().enumerate().any(|(i, (id, _))| take[..i].iter().any(|(other, _)| other == id));
    let short = take.iter().zip(left).any(|((_, sats), left)| sats > left);
    if take.len() != left.len() || fees_sats >= gross || twice || short {
        return None;
    }
    split_fees(take, fees_sats)
}

/// One lot of a sale, frozen as it was sold.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sold {
    pub purchase_id: Option<String>,
    pub acquired: Option<String>,
    pub sats: u64,
    pub basis_usd: Exact,
}

/// What selling part or all of a coin leaves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sale {
    pub lots: Vec<Sold>,
    pub remaining: Vec<Alloc>,
    pub disposed: Vec<Alloc>,
}

fn iso(date: &Option<String>) -> String {
    date.as_ref().map(|d| format!("{d}T00:00:00.000Z")).unwrap_or_default()
}

/// Sells `sats` of a coin, a share of every lot. `fees` are its pieces' parts of the network fee, in
/// the same order; the fee of a lot that is partly sold goes with the sold part.
pub fn sell(coin: &Coin, fees: &[u64], sats: u64) -> Option<Sale> {
    if sats == 0 || sats > coin.sats || fees.len() != coin.pieces.len() {
        return None;
    }
    let all = lots(coin);
    let keys: Vec<String> = all
        .iter()
        .enumerate()
        .map(|(i, l)| format!("{}:{}:{i}", l.purchase_id.as_deref().unwrap_or("fallback"), iso(&l.acquired)))
        .collect();
    let caps: Vec<u64> = all.iter().map(|l| l.sats).collect();
    let shares = share_out(&caps, sats, &keys.iter().map(String::as_str).collect::<Vec<_>>())?;

    let mut out = Sale { lots: vec![], remaining: vec![], disposed: vec![] };
    let mut gone = vec![0u64; coin.pieces.len()];
    for (lot, share) in all.iter().zip(shares).filter(|(_, share)| *share > 0) {
        out.lots.push(Sold {
            purchase_id: lot.purchase_id.clone(),
            acquired: lot.acquired.clone(),
            sats: share,
            basis_usd: lot.basis_usd.share(share, lot.sats),
        });
        if let Some(i) = lot.piece.filter(|_| sats < coin.sats) {
            gone[i] = share;
            out.disposed.push(Alloc::of(&coin.pieces[i], share, fees[i]));
        }
    }
    if sats == coin.sats {
        // Nothing of the coin is left, so all of its pieces are used up, also what an imported coin's
        // pieces have beyond what the coin held.
        let mut order: Vec<usize> = all.iter().filter_map(|l| l.piece).collect();
        order.extend((0..coin.pieces.len()).filter(|i| all.iter().all(|l| l.piece != Some(*i))));
        out.disposed = order.into_iter().map(|i| Alloc::of(&coin.pieces[i], coin.pieces[i].sats, fees[i])).collect();
        return Some(out);
    }
    for (i, piece) in coin.pieces.iter().enumerate().filter(|(i, p)| p.sats > gone[*i]) {
        out.remaining.push(Alloc::of(piece, piece.sats - gone[i], if gone[i] > 0 { 0 } else { fees[i] }));
    }
    Some(out)
}

/// The lots of a transfer's two outputs. A lot the fee took whole is listed with no sats, so that
/// its fee isn't forgotten.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Moved {
    pub destination: Vec<Alloc>,
    pub change: Vec<Alloc>,
}

/// A coin's pieces as a transfer takes them, in their stored order.
fn pieces(coin: &Coin) -> Vec<Piece> {
    let total: u64 = coin.pieces.iter().map(|p| p.sats).sum();
    if total > coin.sats {
        return lots(coin)
            .into_iter()
            .map(|l| Piece { purchase_id: l.purchase_id, acquired: l.acquired, sats: l.sats, basis_usd: l.basis_usd })
            .collect();
    }
    let mut out: Vec<Piece> = coin.pieces.iter().filter(|p| p.sats > 0).cloned().collect();
    if total < coin.sats {
        let sats = coin.sats - total;
        let price = coin.stored_usd_per_btc.clone().filter(Exact::is_positive).unwrap_or_else(Exact::zero);
        out.push(Piece { purchase_id: None, acquired: coin.received.clone(), sats, basis_usd: price.share(sats, SATS_PER_BTC) });
    }
    out
}

fn key(p: &Piece) -> String {
    match &p.purchase_id {
        Some(id) => format!("purchase:{id}"),
        None => format!("fallback:{}:{}", iso(&p.acquired), p.basis_usd.share(SATS_PER_BTC, p.sats).rounded(8)),
    }
}

/// Moves whole coins into a destination of `send_sats` and a change output of whatever the fee
/// leaves. Lots of one purchase are joined first; then every lot pays its share of the fee, and
/// every lot is split between the two outputs. `None` when the sats don't add up.
pub fn transfer(coins: &[Coin], fees_sats: u64, send_sats: u64) -> Option<Moved> {
    let mut joined: Vec<(String, Piece)> = vec![];
    for piece in coins.iter().flat_map(pieces) {
        let k = key(&piece);
        match joined.iter_mut().find(|(other, _)| *other == k) {
            Some((_, p)) => {
                p.sats = p.sats.checked_add(piece.sats)?;
                p.basis_usd = p.basis_usd.clone() + piece.basis_usd;
            }
            None => joined.push((k, piece)),
        }
    }
    let caps: Vec<u64> = joined.iter().map(|(_, p)| p.sats).collect();
    let total = caps.iter().try_fold(0u64, |sum, sats| sum.checked_add(*sats))?;
    let received = total.checked_sub(fees_sats)?;
    if send_sats == 0 || send_sats > received {
        return None;
    }
    let keys: Vec<&str> = joined.iter().map(|(k, _)| k.as_str()).collect();
    let fees = share_out(&caps, fees_sats, &keys)?;
    // A lot the fee took whole takes no part in the split.
    let kept: Vec<usize> = (0..joined.len()).filter(|i| caps[*i] > fees[*i]).collect();
    let sent = share_out(
        &kept.iter().map(|i| caps[*i] - fees[*i]).collect::<Vec<_>>(),
        send_sats,
        &kept.iter().map(|i| keys[*i]).collect::<Vec<_>>(),
    )?;
    let mut out = Moved { destination: vec![], change: vec![] };
    for (i, (_, piece)) in joined.iter().enumerate() {
        let to = kept.iter().position(|k| *k == i).map_or(0, |n| sent[n]);
        let back = caps[i] - fees[i] - to;
        let split = if to + back > 0 { share_out(&[to, back], fees[i], &["dest", "change"]) } else { Some(vec![fees[i], 0]) };
        // Only when the fee is more than what is left of the lot, which `share_out` can't place.
        let split = split.unwrap_or_else(|| {
            let part = (u128::from(fees[i]) * u128::from(to) / u128::from(to + back)) as u64;
            vec![part, fees[i] - part]
        });
        for (side, sats, fee) in [(&mut out.destination, to, split[0]), (&mut out.change, back, split[1])] {
            if sats > 0 || fee > 0 {
                side.push(Alloc::of(piece, sats, fee));
            }
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usd(text: &str) -> Exact {
        Exact::parse(text).unwrap()
    }

    fn coin(sats: u64, pieces: Vec<Piece>) -> Coin {
        Coin { sats, fees_sats: 0, wallet_id: None, fund_id: None, received: Some("2024-01-02".into()), stored_usd_per_btc: Some(usd("50000")), pieces }
    }

    #[test]
    fn a_fee_larger_than_the_lots_leaves_every_sat_accounted_for() {
        // Today's web app refuses this one: it can't split a fee of 9 over a lot with 1 sat left.
        let c = coin(20, vec![Piece::bought("a", "2020-01-01", 10, &usd("1")), Piece::bought("b", "2020-01-01", 10, &usd("1"))]);
        for fees in 0..20 {
            for send in 1..=(20 - fees) {
                let m = transfer(std::slice::from_ref(&c), fees, send).unwrap();
                let sum = |side: &[Alloc]| side.iter().map(|a| a.sats).sum::<u64>();
                assert_eq!((sum(&m.destination), sum(&m.change)), (send, 20 - fees - send), "[N3] fee {fees}, send {send}");
                assert_eq!(m.destination.iter().chain(&m.change).map(|a| a.fees_sats).sum::<u64>(), fees, "[N3] fee {fees}");
            }
        }
        assert_eq!(transfer(std::slice::from_ref(&c), 20, 1), None);
        assert_eq!(transfer(&[c], 5, 16), None);
    }

    #[test]
    fn an_imported_coin_whose_pieces_differ_keeps_every_sat() {
        let more = coin(6, vec![Piece::bought("a", "2020-01-01", 10, &usd("1")), Piece::bought("b", "2021-01-01", 2, &usd("1"))]);
        let part = sell(&more, &[3, 0], 4).unwrap();
        assert_eq!(part.lots.iter().map(|l| l.sats).sum::<u64>(), 4);
        let sats = |rows: &[Alloc]| rows.iter().map(|a| a.sats + a.fees_sats).sum::<u64>();
        assert_eq!(sats(&part.remaining) + sats(&part.disposed), 15, "[N3]");
        let whole = sell(&more, &[3, 0], 6).unwrap();
        assert_eq!((sats(&whole.remaining), sats(&whole.disposed)), (0, 15), "[N3]");
        // What no piece accounts for goes along at the coin's own price.
        let less = coin(100_000_000, vec![Piece::bought("a", "2020-01-01", 50_000_000, &usd("1"))]);
        let m = transfer(&[less], 0, 100_000_000).unwrap();
        assert_eq!(m.destination[1].basis_usd, Some(usd("25000")));
        assert_eq!(m.destination[1].acquired.as_deref(), Some("2024-01-02"));
    }

    #[test]
    fn an_assignment_never_takes_more_than_there_is() {
        let take = |a, b| vec![("a".to_string(), a), ("b".to_string(), b)];
        assert!(assign(&take(5, 5), &[5, 5], 9).is_some());
        assert_eq!(assign(&take(5, 5), &[5, 5], 10), None);
        assert_eq!(assign(&take(5, 6), &[5, 5], 0), None);
        assert_eq!(assign(&[("a".into(), 2), ("a".into(), 2)], &[3, 3], 0), None);
        assert_eq!(assign(&[], &[], 0), None);
    }
}
