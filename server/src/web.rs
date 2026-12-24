//! Today's web formulas, step for step: `purchaseAllocations.ts`, `costBasis.ts` and
//! `summaryFilters.ts`, in the same order and the same floating point.
//!
//! Only the importer uses this, to work out from the zip what the Summary tab shows (SCHEMA §8.7).
//! It must keep doing what the web app does, oddities included, so don't tidy the arithmetic.

use crate::exact::Exact;
use crate::lots::{Coin, Piece};
use std::collections::HashMap;

const SATS: f64 = 100_000_000.0;

/// A dollar number as the export spells it, and as JavaScript reads it.
#[derive(Clone, Debug)]
pub struct Number {
    pub text: String,
    pub value: f64,
}

impl Number {
    pub fn new(text: &str) -> Option<Self> {
        Exact::parse(text)?;
        Some(Number {
            text: text.to_owned(),
            value: text.parse().ok()?,
        })
    }
    fn exact(&self) -> Exact {
        Exact::parse(&self.text).unwrap_or_else(Exact::zero)
    }
}

#[derive(Clone, Debug)]
pub struct Purchase {
    pub id: String,
    pub date: String,
    pub sats: u64,
    pub price: Number,
    pub group_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Allocation {
    pub purchase_id: Option<String>,
    pub sats: u64,
    pub fees_sats: u64,
    pub acquired_at: Option<String>,
    pub basis_usd_total: Option<Number>,
    pub is_fallback: bool,
}

#[derive(Clone, Debug)]
pub struct Group {
    pub id: String,
    pub purchase_ids: Vec<String>,
    pub allocations: Vec<Allocation>,
    pub created_at: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Utxo {
    pub sats: u64,
    pub fees_sats: u64,
    pub wallet_id: Option<String>,
    pub fund_id: Option<String>,
    pub group_id: Option<String>,
    pub received_at: Option<String>,
    pub cost_basis_usd: Option<Number>,
}

#[derive(Clone, Debug, Default)]
pub struct Portfolio {
    pub purchases: Vec<Purchase>,
    pub groups: Vec<Group>,
    pub utxos: Vec<Utxo>,
}

/// A lot as the web app sees it.
#[derive(Clone, Debug)]
struct Slice {
    id: String,
    date: String,
    price: f64,
    sats: f64,
    fees: u64,
    is_fallback: bool,
    exact: Piece,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Filter<'a> {
    pub wallet_id: Option<&'a str>,
    pub fund_id: Option<&'a str>,
    pub year: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Summary {
    pub total_sats: f64,
    pub invested_usd: f64,
    pub basis_usd_per_btc: Option<f64>,
    pub purchase_count: usize,
    pub network_fee_sats: u64,
    pub utxo_count: usize,
}

fn day(text: &str) -> String {
    crate::import::map::day(text).unwrap_or_else(|| text.chars().take(10).collect())
}

fn whole(p: &Purchase, sats: u64, fees: u64) -> Slice {
    Slice {
        id: p.id.clone(),
        date: p.date.clone(),
        price: p.price.value,
        sats: sats as f64,
        fees,
        is_fallback: false,
        exact: Piece::bought(&p.id, &day(&p.date), sats, &p.price.exact()),
    }
}

fn group_slices(group: &Group, purchases: &HashMap<&str, &Purchase>) -> Vec<Slice> {
    let mut out: Vec<Slice> = vec![];
    if group.allocations.is_empty() {
        for id in &group.purchase_ids {
            if let Some(p) = purchases.get(id.as_str()).filter(|p| p.sats > 0) {
                out.push(whole(p, p.sats, 0));
            }
        }
        return out;
    }
    for a in group.allocations.iter().filter(|a| a.sats > 0) {
        if let Some(p) = a.purchase_id.as_deref().and_then(|id| purchases.get(id)) {
            out.push(whole(p, a.sats, a.fees_sats));
        } else if a.purchase_id.is_none() && a.is_fallback {
            let basis = a.basis_usd_total.as_ref();
            let date = a.acquired_at.as_ref().or(group.created_at.as_ref());
            let date = date.map_or("1970-01-01T00:00:00Z", |s| s.as_str());
            out.push(Slice {
                id: format!("fallback:{}:{}", group.id, out.len()),
                date: date.to_owned(),
                price: basis.map_or(0.0, |b| b.value) / a.sats as f64 * SATS,
                sats: a.sats as f64,
                fees: a.fees_sats,
                is_fallback: true,
                exact: Piece {
                    purchase_id: None,
                    acquired: Some(day(date)),
                    sats: a.sats,
                    basis_usd: basis.map_or_else(Exact::zero, Number::exact),
                },
            });
        }
    }
    out
}

impl Portfolio {
    fn slices_by_group(&self) -> HashMap<&str, Vec<Slice>> {
        let purchases: HashMap<&str, &Purchase> =
            self.purchases.iter().map(|p| (p.id.as_str(), p)).collect();
        let mut map: HashMap<&str, Vec<Slice>> = HashMap::new();
        for g in &self.groups {
            let slices = group_slices(g, &purchases);
            if !slices.is_empty() {
                map.insert(&g.id, slices);
            }
        }
        // A group that names no purchase gets the first one naming it. As in the web app, the later
        // ones find the group already there and are passed over.
        for p in &self.purchases {
            if let Some(g) = p.group_id.as_deref() {
                map.entry(g).or_insert_with(|| vec![whole(p, p.sats, 0)]);
            }
        }
        map
    }

    /// Sats of each purchase not in any coin yet, in the purchases' order.
    pub fn unassigned(&self) -> Vec<u64> {
        let mut used: HashMap<&str, u64> = HashMap::new();
        let purchases: HashMap<&str, &Purchase> =
            self.purchases.iter().map(|p| (p.id.as_str(), p)).collect();
        let slices: Vec<Slice> = self
            .groups
            .iter()
            .flat_map(|g| group_slices(g, &purchases))
            .collect();
        for s in slices.iter().filter(|s| !s.is_fallback) {
            if let Some((id, _)) = purchases.get_key_value(s.id.as_str()) {
                *used.entry(id).or_default() += s.exact.sats + s.fees;
            }
        }
        self.purchases
            .iter()
            .map(|p| match used.get(p.id.as_str()).copied().unwrap_or(0) {
                0 if p.group_id.is_some() => 0,
                n => p.sats.saturating_sub(n),
            })
            .collect()
    }

    /// Sats and fees in the lots of every group, whether a coin has it or not.
    pub fn in_lots(&self) -> u64 {
        let map = self.slices_by_group();
        self.groups
            .iter()
            .filter_map(|g| map.get(g.id.as_str()))
            .flatten()
            .map(|s| s.exact.sats + s.fees)
            .sum()
    }

    /// Each coin's cost, as the web app's floating point has it.
    pub fn basis(&self) -> Vec<f64> {
        let map = self.slices_by_group();
        self.utxos.iter().map(|u| basis(u, &map)).collect()
    }

    /// The same coins for exact arithmetic, with the lots the web app would use.
    pub fn coins(&self) -> Vec<Coin> {
        let map = self.slices_by_group();
        self.utxos
            .iter()
            .map(|u| Coin {
                sats: u.sats,
                fees_sats: u.fees_sats,
                wallet_id: u.wallet_id.clone(),
                fund_id: u.fund_id.clone(),
                received: u.received_at.as_deref().map(day),
                stored_usd_per_btc: u.cost_basis_usd.as_ref().map(Number::exact),
                pieces: slices_of(u, &map).iter().map(|s| s.exact.clone()).collect(),
            })
            .collect()
    }

    pub fn summary(&self, filter: Filter) -> Summary {
        let map = self.slices_by_group();
        let utxos: Vec<&Utxo> = self
            .utxos
            .iter()
            .filter(|u| {
                filter
                    .fund_id
                    .is_none_or(|f| u.fund_id.as_deref() == Some(f))
            })
            .filter(|u| {
                filter
                    .wallet_id
                    .is_none_or(|w| u.wallet_id.as_deref() == Some(w))
            })
            .collect();
        let scoped = proportional(&utxos, &map);
        if let Some(year) = filter.year {
            let from_year: Vec<&Slice> =
                scoped.iter().filter(|s| s.date.starts_with(year)).collect();
            let total = from_year.iter().fold(0.0, |sum, s| sum + s.sats);
            let invested = from_year
                .iter()
                .fold(0.0, |sum, s| sum + s.sats * (s.price / SATS));
            return Summary {
                total_sats: total,
                invested_usd: invested,
                basis_usd_per_btc: (total > 0.0).then(|| invested / total * SATS),
                purchase_count: from_year.len(),
                network_fee_sats: 0,
                utxo_count: utxos.len(),
            };
        }
        let invested = utxos.iter().fold(0.0, |sum, u| sum + basis(u, &map));
        let gross: u64 = utxos.iter().map(|u| u.sats).sum();
        Summary {
            total_sats: utxos
                .iter()
                .map(|u| u.sats.saturating_sub(u.fees_sats))
                .sum::<u64>() as f64,
            invested_usd: invested,
            basis_usd_per_btc: (gross > 0).then(|| invested / gross as f64 * SATS),
            purchase_count: scoped.len(),
            network_fee_sats: utxos.iter().map(|u| u.fees_sats).sum(),
            utxo_count: utxos.len(),
        }
    }
}

fn slices_of<'a>(u: &Utxo, map: &'a HashMap<&str, Vec<Slice>>) -> &'a [Slice] {
    u.group_id
        .as_deref()
        .and_then(|g| map.get(g))
        .map_or(&[], |s| s)
}

fn basis(u: &Utxo, map: &HashMap<&str, Vec<Slice>>) -> f64 {
    let slices = slices_of(u, map);
    let sats = slices.iter().fold(0.0, |sum, s| sum + s.sats);
    if sats > 0.0 {
        let usd = slices
            .iter()
            .fold(0.0, |sum, s| sum + s.sats * (s.price / SATS));
        return (u.sats as f64 * (usd / sats)).min(usd);
    }
    match &u.cost_basis_usd {
        Some(price) if price.value > 0.0 && u.sats > 0 => u.sats as f64 / SATS * price.value,
        _ => 0.0,
    }
}

/// Each coin's part of its group's lots, merged by purchase, in the order first met.
fn proportional(utxos: &[&Utxo], map: &HashMap<&str, Vec<Slice>>) -> Vec<Slice> {
    let mut out: Vec<Slice> = vec![];
    let mut place: HashMap<String, usize> = HashMap::new();
    for u in utxos {
        let slices = slices_of(u, map);
        let total = slices.iter().fold(0.0, |sum, s| sum + s.sats);
        if total <= 0.0 {
            continue;
        }
        let share = u.sats as f64 / total;
        for s in slices {
            let sats = s.sats * share;
            if sats <= 0.0 {
                continue;
            }
            match place.get(&s.id) {
                Some(&i) => out[i].sats += sats,
                None => {
                    place.insert(s.id.clone(), out.len());
                    out.push(Slice { sats, ..s.clone() });
                }
            }
        }
    }
    out
}
