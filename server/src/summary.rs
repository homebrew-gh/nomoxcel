//! The portfolio totals, in exact arithmetic (SCHEMA §3.3).

use crate::exact::Exact;
use crate::lots::{basis, Coin, SATS_PER_BTC};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Totals {
    pub utxo_count: usize,
    pub purchase_count: usize,
    pub held_sats: u64,
    pub network_fee_sats: u64,
    /// What today's Summary tab calls Total sats: it takes the fee off a second time (SCHEMA Q6).
    pub spendable_sats: u64,
    pub invested_usd: Exact,
    pub basis_usd_per_btc: Option<Exact>,
}

/// Totals of the coins given; the caller picks which (held ones, of a wallet, of a fund).
pub fn totals<'a>(coins: impl IntoIterator<Item = &'a Coin>) -> Totals {
    let mut t = Totals {
        utxo_count: 0,
        purchase_count: 0,
        held_sats: 0,
        network_fee_sats: 0,
        spendable_sats: 0,
        invested_usd: Exact::zero(),
        basis_usd_per_btc: None,
    };
    let mut purchases = HashSet::new();
    for coin in coins {
        t.utxo_count += 1;
        t.held_sats += coin.sats;
        t.network_fee_sats += coin.fees_sats;
        t.spendable_sats += coin.sats.saturating_sub(coin.fees_sats);
        t.invested_usd = t.invested_usd + basis(coin);
        for p in coin.pieces.iter().filter(|p| p.sats > 0 && coin.sats > 0) {
            match &p.purchase_id {
                Some(id) => _ = purchases.insert(id.as_str()),
                // Each manual-basis lot counts as a purchase of its own, as the web app counts it.
                None => t.purchase_count += 1,
            }
        }
    }
    t.purchase_count += purchases.len();
    if t.held_sats > 0 {
        t.basis_usd_per_btc = Some(t.invested_usd.clone() * SATS_PER_BTC / t.held_sats);
    }
    t
}

/// Of the coins given, the part bought in one year, as the Summary tab's year filter has it: only
/// lots with a date count, no fee is taken off, and every coin still counts as a coin.
pub fn totals_for_year<'a>(coins: impl IntoIterator<Item = &'a Coin>, year: &str) -> Totals {
    let mut t = totals([]);
    let mut purchases = HashSet::new();
    let mut held = Exact::zero();
    for coin in coins {
        t.utxo_count += 1;
        let total: u64 = coin.pieces.iter().map(|p| p.sats).sum();
        let bought = |p: &&crate::lots::Piece| p.sats > 0 && coin.sats > 0 && p.acquired.as_deref().is_some_and(|d| d.starts_with(year));
        for p in coin.pieces.iter().filter(bought) {
            held = held + Exact::from(p.sats).share(coin.sats, total);
            t.invested_usd = t.invested_usd + p.basis_usd.share(coin.sats, total);
            match &p.purchase_id {
                Some(id) => _ = purchases.insert(id.as_str()),
                None => t.purchase_count += 1,
            }
        }
    }
    t.purchase_count += purchases.len();
    t.held_sats = held.rounded(0).parse().unwrap_or(0);
    t.spendable_sats = t.held_sats;
    if held.is_positive() {
        t.basis_usd_per_btc = Some(t.invested_usd.over(&held) * SATS_PER_BTC);
    }
    t
}
