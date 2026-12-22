//! Barebones GUI for nomoxcel-utxo (Linux). Login → Relay setup → Purchases list + Add purchase.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use csv::ReaderBuilder;
use eframe::egui::{self, Color32, Stroke, Style, Visuals};
use nomoxcel_utxo::{
    credentials, decrypt_from_self, encrypt_to_self, fetch_app_data_events,
    fetch_purchases_from_events, generate_identity_keys, get_keys, get_relay_url, is_safe_relay_url,
    read_relays, relays_path, save_purchases_plan, send_deletion_event, send_event, write_credentials,
    RelayConnectOptions,
    write_relays, Fund, FundListPayload, Keys, Purchase, PurchaseGroup, PurchaseGroupListPayload,
    Spend, SpendListPayload, Utxo, UtxoDisposal, UtxoListPayload, Wallet, WalletListPayload,
    D_TAG_FUNDS, D_TAG_PURCHASE_GROUPS, D_TAG_SPENDS, D_TAG_UTXOS, D_TAG_WALLETS, KIND_APP_DATA,
};
use nostr::event::Tag;
use nostr::EventBuilder;
use nostr::Kind;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::runtime::Runtime;
use tokio::sync::mpsc;

/// Cypherpunk accent orange
const ACCENT: Color32 = Color32::from_rgb(0xF9, 0x73, 0x16); // vivid orange, readable on dark

/// Fixed column widths so headers and rows align (Exchange, Date, Sats, Price USD, ≈USD, Reference, Wallet, Actions)
const COL_SELECT: f32 = 24.0;
const COL_EXCHANGE: f32 = 100.0;
const COL_DATE: f32 = 98.0;
const COL_SATS: f32 = 82.0;
const COL_PRICE: f32 = 88.0;
const COL_USD: f32 = 72.0;
const COL_REF: f32 = 110.0;
const COL_WALLET: f32 = 100.0;
const COL_ACTIONS: f32 = 100.0;
/// Row height for data rows; header row uses ROW_HEADER_HEIGHT
const ROW_HEIGHT: f32 = 22.0;
const ROW_HEADER_HEIGHT: f32 = 24.0;
const HEADER_FONT_SIZE: f32 = 16.0;
const TABLE_DATA_FONT_SIZE: f32 = 13.0;
const TAB_BODY_FONT_SIZE: f32 = 13.0;

/// Summary scope: Current = unspent UTXOs only; AllTime = all purchases ever.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum SummaryScope {
    #[default]
    Current,
    AllTime,
}

/// Format an integer with thousands separators (e.g. 50000 -> "50,000").
fn format_int_comma(n: u64) -> String {
    n.to_string()
        .as_bytes()
        .rchunks(3)
        .rev()
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join(",")
}

/// Total cost basis in USD for this UTXO.
/// Stored cost_basis_usd is $/BTC (same as UTXO page); converted to total for this UTXO's sats.
/// Falls back to proportional share of group purchases if not set.
fn utxo_cost_basis_usd(u: &Utxo, purchases: &[Purchase]) -> f64 {
    if let Some(per_btc) = u.cost_basis_usd {
        if per_btc > 0.0 && u.amount_sats > 0 {
            return (u.amount_sats as f64 / 100_000_000.0) * per_btc;
        }
    }
    let gid = match &u.group_id {
        Some(id) => id,
        None => return 0.0,
    };
    let group_purchases: Vec<&Purchase> = purchases
        .iter()
        .filter(|p| p.group_id.as_deref() == Some(gid.as_str()))
        .collect();
    let group_total_sats: u64 = group_purchases.iter().map(|p| p.btc_amount_sats).sum();
    if group_total_sats <= 0 {
        return 0.0;
    }
    let group_total_usd: f64 = group_purchases
        .iter()
        .map(|p| p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0))
        .sum();
    let proportional = u.amount_sats as f64 * (group_total_usd / group_total_sats as f64);
    proportional.min(group_total_usd)
}

fn cost_basis_usd_for_disposed_sats(
    u: &Utxo,
    purchases: &[Purchase],
    amount_before: u64,
    sats_disposed: u64,
) -> f64 {
    if amount_before == 0 || sats_disposed == 0 {
        return 0.0;
    }
    let mut before = u.clone();
    before.amount_sats = amount_before;
    let total_before = utxo_cost_basis_usd(&before, purchases);
    total_before * (sats_disposed as f64 / amount_before as f64)
}

fn is_legacy_full_spend_utxo(utxo_id: &str, spends: &[Spend]) -> bool {
    spends.iter().any(|s| {
        s.utxo_ids.iter().any(|id| id == utxo_id)
            && s.utxo_disposals.as_ref().map_or(true, |d| d.is_empty())
    })
}

fn utxo_selectable_for_new_spend(u: &Utxo, spends: &[Spend]) -> bool {
    u.amount_sats > 0 && !is_legacy_full_spend_utxo(&u.id, spends)
}

fn utxo_held_for_summary(u: &Utxo, spends: &[Spend]) -> bool {
    utxo_selectable_for_new_spend(u, spends)
}

/// (utxo_id, sats_disposed, cost_basis_usd) for Summary / export.
fn spend_metric_slices(
    spend: &Spend,
    utxo_by_id: &HashMap<String, Utxo>,
    purchases: &[Purchase],
) -> Vec<(String, u64, f64)> {
    if let Some(disposals) = &spend.utxo_disposals {
        if !disposals.is_empty() {
            let mut out = Vec::new();
            for d in disposals {
                let u = utxo_by_id.get(&d.utxo_id);
                let basis = d.cost_basis_usd.unwrap_or_else(|| match u {
                    Some(x) if x.amount_sats > 0 => {
                        utxo_cost_basis_usd(x, purchases)
                            * (d.sats_disposed as f64 / x.amount_sats as f64)
                    }
                    _ => 0.0,
                });
                out.push((d.utxo_id.clone(), d.sats_disposed, basis));
            }
            return out;
        }
    }
    let in_scope: Vec<&String> = spend
        .utxo_ids
        .iter()
        .filter(|id| utxo_by_id.contains_key(*id))
        .collect();
    if in_scope.is_empty() {
        return Vec::new();
    }
    let weights: Vec<u64> = in_scope
        .iter()
        .map(|id| utxo_by_id.get(*id).unwrap().amount_sats.max(1))
        .collect();
    let sum_w: f64 = weights.iter().map(|&w| w as f64).sum();
    if sum_w <= 0.0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(in_scope.len());
    let mut allocated = 0u64;
    for (i, id) in in_scope.iter().enumerate() {
        let u = utxo_by_id.get(*id).unwrap();
        let sats = if i + 1 == in_scope.len() {
            spend.total_sats.saturating_sub(allocated)
        } else {
            let share = (spend.total_sats as f64 * weights[i] as f64 / sum_w).floor() as u64;
            allocated += share;
            share
        };
        let basis = if u.amount_sats > 0 {
            utxo_cost_basis_usd(u, purchases) * (sats as f64 / u.amount_sats as f64)
        } else {
            0.0
        };
        out.push(((*id).clone(), sats, basis));
    }
    out
}

fn parse_utxo_outpoint_from_id(utxo_id: &str) -> (String, u32) {
    let i = utxo_id.rfind('#');
    match i {
        Some(i) if i > 0 && i + 1 < utxo_id.len() => {
            let txid = utxo_id[..i].to_string();
            let vout = utxo_id[i + 1..].parse().unwrap_or(0);
            (txid, vout)
        }
        _ => ("pending".to_string(), 0),
    }
}

/// Undo a spend on the UTXO list (mirror Android `reverseSpendOnUtxos`).
fn reverse_spend_on_utxos(spend: &Spend, utxos: &[Utxo]) -> Result<Vec<Utxo>, String> {
    let disposals = spend
        .utxo_disposals
        .as_ref()
        .filter(|d| !d.is_empty())
        .ok_or_else(|| "Cannot delete a spend without per-UTXO disposals.".to_string())?;
    let mut handled_ids = HashSet::new();
    let mut restored: Vec<Utxo> = Vec::new();
    for u in utxos {
        let add = disposals
            .iter()
            .find(|d| d.utxo_id == u.id)
            .map(|d| d.sats_disposed)
            .unwrap_or(0);
        if add > 0 {
            let mut nu = u.clone();
            nu.amount_sats = nu.amount_sats.saturating_add(add);
            restored.push(nu);
            handled_ids.insert(u.id.clone());
        } else {
            restored.push(u.clone());
        }
    }
    for d in disposals {
        if !handled_ids.contains(&d.utxo_id) {
            let (txid, vout) = parse_utxo_outpoint_from_id(&d.utxo_id);
            restored.push(Utxo {
                id: d.utxo_id.clone(),
                txid,
                vout,
                amount_sats: d.sats_disposed,
                label: None,
                block_height: None,
                derivation_hint: None,
                wallet_id: None,
                address: None,
                cost_basis_usd: None,
                fees_sats: None,
                group_id: None,
                received_at: None,
                fund_id: None,
            });
        }
    }
    Ok(restored)
}

/// Format a USD amount with thousands separators (e.g. 1234567.89 -> "$1,234,567.89").
fn format_usd(value: f64) -> String {
    let abs = value.abs();
    let s = format!("{:.2}", abs);
    let (int_str, dec_str) = match s.find('.') {
        Some(dot) => (s[..dot].to_string(), s[dot + 1..].to_string()),
        None => (s, "00".to_string()),
    };
    let mut with_commas = String::new();
    let bytes = int_str.as_bytes();
    let n = bytes.len();
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (n - i) % 3 == 0 {
            with_commas.push(',');
        }
        with_commas.push(b as char);
    }
    let sign = if value < 0.0 { "-" } else { "" };
    format!("${}{}.{}", sign, with_commas, dec_str)
}

// --- Tax calculator (2026 federal + MD, same logic as Android) ---

/// Parse a date string to a chrono DateTime<Utc>. Supports RFC3339, YYYY-MM-DD, YYYY/MM/DD,
/// MM/DD/YYYY (US format), MM-DD-YYYY, and lenient variants.
fn parse_date_to_utc(s: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&chrono::Utc));
    }
    // Try first 10 chars as date (e.g. "2024-01-15T12:00:00")
    let candidates: Vec<&str> = if trimmed.len() >= 10 {
        vec![trimmed, &trimmed[..10]]
    } else {
        vec![trimmed]
    };
    let fmts = &[
        "%Y-%m-%d", // 2024-01-15
        "%Y/%m/%d", // 2024/01/15
        "%m/%d/%Y", // 01/15/2024 (US)
        "%m-%d-%Y", // 01-15-2024
    ];
    for candidate in &candidates {
        for fmt in fmts {
            if let Ok(naive) = chrono::NaiveDate::parse_from_str(candidate, fmt) {
                if let Some(dt) = naive.and_hms_opt(0, 0, 0) {
                    return Some(chrono::DateTime::from_naive_utc_and_offset(dt, chrono::Utc));
                }
            }
        }
    }
    None
}

/// Compare two date strings for sorting. Supports YYYY-MM-DD, YYYY/MM/DD, and other formats
/// accepted by parse_date_to_utc. Unparseable dates fall back to string comparison.
fn cmp_purchase_date(a: &str, b: &str) -> std::cmp::Ordering {
    let da = parse_date_to_utc(a);
    let db = parse_date_to_utc(b);
    match (da, db) {
        (Some(dt_a), Some(dt_b)) => dt_a.timestamp().cmp(&dt_b.timestamp()),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.cmp(b),
    }
}

/// Acquisition date: earliest of received_at and earliest purchase date in the UTXO's group.
fn acquisition_date(u: &Utxo, purchases: &[Purchase]) -> Option<chrono::DateTime<chrono::Utc>> {
    let from_received = u.received_at.as_deref().and_then(parse_date_to_utc);
    let from_group = u.group_id.as_deref().and_then(|gid| {
        purchases
            .iter()
            .filter(|p| p.group_id.as_deref() == Some(gid))
            .filter_map(|p| parse_date_to_utc(&p.purchase_date))
            .min()
    });
    match (from_received, from_group) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

/// True if UTXO was acquired more than 1 year before today (366+ days = LTCG).
fn utxo_is_long_term(u: &Utxo, purchases: &[Purchase]) -> bool {
    let acquired = match acquisition_date(u, purchases) {
        Some(d) => d,
        None => return false,
    };
    let one_year_ago = chrono::Utc::now() - chrono::Duration::days(366);
    acquired <= one_year_ago
}

/// True if UTXO was acquired more than 366 days before the given sale date (for Form 8949 historical dispositions).
fn utxo_is_long_term_on_date(
    u: &Utxo,
    purchases: &[Purchase],
    sale_date: &chrono::DateTime<chrono::Utc>,
) -> bool {
    let acquired = match acquisition_date(u, purchases) {
        Some(d) => d,
        None => return false,
    };
    let one_year_before = *sale_date - chrono::Duration::days(366);
    acquired <= one_year_before
}

/// One UTXO (possibly partial) selected for sale with cost basis and gain.
struct SelectedUtxoRow {
    label: String,
    used_sats: u64,
    cost_basis_per_btc_usd: f64,
    gain_usd: f64,
    is_long_term: bool,
}

/// Tax calculator result to display.
struct TaxCalcResult {
    selected: Vec<SelectedUtxoRow>,
    requested_sats: u64,
    total_selected_sats: u64,
    total_proceeds_usd: f64,
    selected_fund_name: String,
    ltcg_usd: f64,
    stcg_usd: f64,
    federal_ltcg_tax: f64,
    federal_stcg_tax: f64,
    niit: f64,
    md_tax: f64,
    md_county_tax: f64,
    county_label: String,
    total_tax: f64,
}

// 2026 Federal (single filer)
const LTCG_0_CEILING: f64 = 49_450.0;
const LTCG_15_CEILING: f64 = 545_500.0;
const NIIT_THRESHOLD_SINGLE: f64 = 200_000.0;
const NIIT_RATE: f64 = 0.038;

const ORDINARY_BRACKETS: &[(f64, f64)] = &[
    (12_400.0, 0.10),
    (50_400.0, 0.12),
    (105_700.0, 0.22),
    (201_775.0, 0.24),
    (256_225.0, 0.32),
    (640_600.0, 0.35),
    (1e12, 0.37),
];

const MD_BRACKETS: &[(f64, f64)] = &[
    (1_000.0, 0.02),
    (2_000.0, 0.03),
    (3_000.0, 0.04),
    (100_000.0, 0.0475),
    (125_000.0, 0.05),
    (150_000.0, 0.0525),
    (250_000.0, 0.055),
    (500_000.0, 0.0575),
    (1_000_000.0, 0.0625),
    (1e12, 0.065),
];

/// MD county local tax rate (name, rate). Same order as Android.
const MD_COUNTIES: &[(&str, f64)] = &[
    ("None / Out of state", 0.0),
    ("Allegany", 0.032),
    ("Anne Arundel", 0.0281),
    ("Baltimore City", 0.032),
    ("Baltimore County", 0.0283),
    ("Calvert", 0.03),
    ("Caroline", 0.0225),
    ("Carroll", 0.0305),
    ("Cecil", 0.028),
    ("Charles", 0.0303),
    ("Dorchester", 0.0225),
    ("Frederick", 0.0296),
    ("Garrett", 0.0265),
    ("Harford", 0.0306),
    ("Howard", 0.032),
    ("Kent", 0.033),
    ("Montgomery", 0.032),
    ("Prince George's", 0.032),
    ("Queen Anne's", 0.0285),
    ("St. Mary's", 0.03),
    ("Somerset", 0.0225),
    ("Talbot", 0.0225),
    ("Washington", 0.028),
    ("Wicomico", 0.0225),
    ("Worcester", 0.0225),
];

fn tax_ordinary(income: f64) -> f64 {
    let mut tax = 0.0;
    let mut prev = 0.0;
    for &(ceiling, rate) in ORDINARY_BRACKETS {
        if income <= prev {
            break;
        }
        let in_bracket = (income.min(ceiling) - prev).max(0.0);
        tax += in_bracket * rate;
        prev = ceiling;
    }
    tax
}

fn tax_ltcg_portion(income_plus_stcg: f64, ltcg: f64) -> f64 {
    if ltcg <= 0.0 {
        return 0.0;
    }
    let in_0 = (ltcg.min(LTCG_0_CEILING - income_plus_stcg)).max(0.0);
    let in_15 = (ltcg - in_0)
        .min(LTCG_15_CEILING - income_plus_stcg - in_0)
        .max(0.0);
    let in_20 = (ltcg - in_0 - in_15).max(0.0);
    in_0 * 0.0 + in_15 * 0.15 + in_20 * 0.20
}

fn tax_md(income: f64) -> f64 {
    let mut tax = 0.0;
    let mut prev = 0.0;
    for &(ceiling, rate) in MD_BRACKETS {
        if income <= prev {
            break;
        }
        let in_bracket = (income.min(ceiling) - prev).max(0.0);
        tax += in_bracket * rate;
        prev = ceiling;
    }
    tax
}

/// Tax-optimal UTXO selection: LTCG first, then highest cost basis. Returns (selected rows, ltcg_usd, stcg_usd).
fn select_utxos_tax_optimal(
    fund_id: &str,
    requested_sats: u64,
    price_per_btc_usd: f64,
    utxos: &[Utxo],
    purchases: &[Purchase],
    spends: &[Spend],
) -> (Vec<SelectedUtxoRow>, f64, f64) {
    let price_per_sat = price_per_btc_usd / 100_000_000.0;
    let unspent: Vec<&Utxo> = utxos
        .iter()
        .filter(|u| {
            u.fund_id.as_deref() == Some(fund_id)
                && u.amount_sats > 0
                && !is_legacy_full_spend_utxo(&u.id, spends)
        })
        .collect();
    let mut with_cost: Vec<(&Utxo, f64, bool)> = unspent
        .iter()
        .map(|u| {
            let cost = utxo_cost_basis_usd(u, purchases);
            let lt = utxo_is_long_term(u, purchases);
            (*u, cost, lt)
        })
        .collect();
    with_cost.sort_by(|a, b| {
        // LTCG first, then highest cost basis per sat (least taxable gain per sat)
        b.2.cmp(&a.2).then_with(|| {
            let a_per_sat = if a.0.amount_sats > 0 {
                a.1 / a.0.amount_sats as f64
            } else {
                0.0
            };
            let b_per_sat = if b.0.amount_sats > 0 {
                b.1 / b.0.amount_sats as f64
            } else {
                0.0
            };
            b_per_sat
                .partial_cmp(&a_per_sat)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
    });
    let mut selected = Vec::new();
    let mut remaining = requested_sats as i64;
    let mut ltcg = 0.0;
    let mut stcg = 0.0;
    for (u, cost_basis_total, is_lt) in &with_cost {
        if remaining <= 0 {
            break;
        }
        let take = remaining.min((*u).amount_sats as i64) as u64;
        remaining -= take as i64;
        let fraction = if (*u).amount_sats > 0 {
            take as f64 / (*u).amount_sats as f64
        } else {
            0.0
        };
        let cost_basis_used = cost_basis_total * fraction;
        let btc_used = take as f64 / 100_000_000.0;
        let cost_basis_per_btc = if btc_used > 0.0 {
            cost_basis_used / btc_used
        } else {
            0.0
        };
        let proceeds = take as f64 * price_per_sat;
        let gain = proceeds - cost_basis_used;
        if *is_lt {
            ltcg += gain;
        } else {
            stcg += gain;
        }
        let label = (*u)
            .label
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| {
                let prefix: String = (*u).id.chars().take(8).collect();
                format!("{}…", prefix)
            });
        selected.push(SelectedUtxoRow {
            label,
            used_sats: take,
            cost_basis_per_btc_usd: cost_basis_per_btc,
            gain_usd: gain,
            is_long_term: *is_lt,
        });
    }
    (selected, ltcg, stcg)
}

fn apply_cypherpunk_style(ctx: &egui::Context) {
    let mut style = Style::default();
    style.visuals = Visuals::dark();
    style.visuals.window_fill = Color32::from_rgb(0x1A, 0x1A, 0x1A);
    style.visuals.panel_fill = Color32::from_rgb(0x1A, 0x1A, 0x1A);
    let light = Stroke::new(1.0, Color32::from_gray(0xE0));
    let accent_stroke = Stroke::new(1.0, ACCENT);
    style.visuals.widgets.noninteractive.fg_stroke = light;
    style.visuals.widgets.inactive.fg_stroke = light;
    style.visuals.widgets.active.fg_stroke = accent_stroke;
    style.visuals.widgets.hovered.fg_stroke = accent_stroke;
    style.visuals.hyperlink_color = ACCENT;
    ctx.set_style(style);
}

/// CoinGecko simple price response: {"bitcoin":{"usd":12345.67}}
#[derive(serde::Deserialize)]
struct CoinGeckoPrice {
    bitcoin: std::collections::HashMap<String, f64>,
}

/// Binance ticker fallback: {"symbol":"BTCUSDT","price":"97234.50"}
#[derive(serde::Deserialize)]
struct BinanceTicker {
    price: String,
}

fn btc_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("nomoxcel-utxo/1.0")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

async fn fetch_btc_usd_coingecko(client: &reqwest::Client) -> Option<f64> {
    let url = "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd";
    let resp = client.get(url).send().await.ok()?;
    let data = resp.json::<CoinGeckoPrice>().await.ok()?;
    data.bitcoin.get("usd").copied()
}

async fn fetch_btc_usd_binance(client: &reqwest::Client) -> Option<f64> {
    let url = "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT";
    let resp = client.get(url).send().await.ok()?;
    let data = resp.json::<BinanceTicker>().await.ok()?;
    data.price.parse().ok()
}

async fn fetch_btc_usd(client: &reqwest::Client) -> Option<f64> {
    if let Some(p) = fetch_btc_usd_coingecko(client).await {
        return Some(p);
    }
    fetch_btc_usd_binance(client).await
}

async fn btc_price_loop(tx: mpsc::Sender<f64>) {
    let client = btc_client();
    // First fetch immediately so the GUI shows a price when it opens
    if let Some(price) = fetch_btc_usd(&client).await {
        let _ = tx.send(price).await;
    }
    loop {
        tokio::time::sleep(Duration::from_secs(30)).await;
        if let Some(price) = fetch_btc_usd(&client).await {
            let _ = tx.send(price).await;
        }
    }
}

fn main() -> eframe::Result<()> {
    dotenvy::dotenv().ok();
    let (btc_tx, btc_rx) = mpsc::channel(8);
    // Dedicated thread with its own runtime so the price loop always runs (not starved by GUI).
    // Do not block the main thread on the initial fetch — open the window immediately so the app
    // appears when launched from the menu; the first price will arrive shortly via the channel.
    let btc_tx_for_thread = btc_tx.clone();
    std::thread::spawn(move || {
        let rt = Runtime::new().expect("tokio runtime for price");
        rt.block_on(btc_price_loop(btc_tx_for_thread));
    });
    let rt = Arc::new(Runtime::new().expect("tokio runtime"));
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default().with_inner_size([520.0, 420.0]),
        ..Default::default()
    };
    eframe::run_native(
        "nomoxcel-utxo",
        options,
        Box::new(move |cc| {
            apply_cypherpunk_style(&cc.egui_ctx);
            Ok(Box::new(App::new(cc, rt, btc_rx)))
        }),
    )
}

#[derive(Clone, Copy, PartialEq)]
enum RelayStatus {
    Unknown,
    Checking,
    Ok,
    Failed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MainTab {
    Purchases,
    Spends,
    Summary,
    UTXO,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PurchaseSortBy {
    Exchange,
    Date,
    Wallet,
}

/// UTXO tab: sort UTXOs by received_at per wallet.
#[derive(Clone, Copy, PartialEq)]
enum UtxoSortOrder {
    OldestFirst,
    NewestFirst,
}

enum Screen {
    Login,
    NewIdentity,
    RelaySetup { nsec: String },
    Main,
}

struct App {
    rt: Arc<Runtime>,
    screen: Screen,
    keys: Option<Keys>,
    /// Primary relay URL used for sync (first in relay_urls).
    relay_url: String,
    /// All saved relay URLs (wss:// only).
    relay_urls: Vec<String>,
    /// Login: nsec input
    nsec_input: String,
    /// New identity flow: generated keys awaiting user confirmation
    generated_nsec: String,
    generated_npub: String,
    generated_saved_confirmed: bool,
    /// Relay: URL input
    relay_input: String,
    /// Relay: status message
    relay_status: String,
    /// Main: purchases from relay
    purchases: Vec<Purchase>,
    /// Main: last fetch error
    fetch_error: String,
    /// Main: add form
    add_exchange: String,
    add_date: String,
    add_sats: String,
    add_price_usd: String,
    add_ref: String,
    add_error: String,
    add_pending: bool,
    /// CSV import (Linux only): path to file, error message, pending flag
    csv_import_path: String,
    csv_import_error: String,
    csv_import_pending: bool,
    /// Settings: relay window open
    show_relay_settings: bool,
    /// Settings: wallet config window open
    show_wallet_config: bool,
    /// Wallet config: new wallet name input
    wallet_config_add_name: String,
    wallet_config_error: String,
    /// Fund config window: manage funds (add new)
    show_fund_config: bool,
    fund_config_add_name: String,
    fund_config_error: String,
    /// Settings: add-relay URL input
    relay_settings_add_input: String,
    relay_settings_add_error: String,
    /// Per-URL connection status for Relay settings window
    relay_statuses: Vec<(String, RelayStatus)>,
    /// BTC price from CoinGecko (updated every 30s)
    btc_price_rx: mpsc::Receiver<f64>,
    btc_price_display: Option<f64>,
    /// If we've already auto-loaded purchases on Main (so we don't fetch every frame)
    purchases_loaded: bool,
    /// Current tab: Purchases | Summary | UTXO
    selected_tab: MainTab,
    /// Wallet filter for UTXO tab (None = "All" when no fund filter)
    selected_wallet_id: Option<String>,
    /// Fund filter for UTXO tab (None = no fund filter; at most one of wallet/fund is set)
    selected_utxo_fund_id: Option<String>,
    /// UTXO tab: sort by date (received_at) per wallet
    utxo_sort_order: UtxoSortOrder,
    /// Wallets from relay (for dropdown and UTXO assignment)
    wallets: Vec<Wallet>,
    wallets_loaded: bool,
    wallets_fetch_error: String,
    /// UTXOs from relay (for UTXO tab and summary)
    utxos: Vec<Utxo>,
    utxos_loaded: bool,
    utxos_fetch_error: String,
    /// Purchase groups (for assign flow and resolving purchase → wallet)
    purchase_groups: Vec<PurchaseGroup>,
    purchase_groups_loaded: bool,
    purchase_groups_fetch_error: String,
    /// Funds (e.g. Emergency Fund, House Fund) for UTXO assignment and Summary filter
    funds: Vec<Fund>,
    funds_loaded: bool,
    funds_fetch_error: String,
    /// Summary tab: selected fund for filtering stats (None = "All")
    summary_scope: SummaryScope,
    summary_selected_fund_id: Option<String>,
    /// Summary tab: selected year for filtering (None = "All")
    summary_selected_year: Option<String>,
    /// Summary tab: selected wallet for filtering (None = "All")
    summary_selected_wallet_id: Option<String>,
    /// Spends from relay
    spends: Vec<Spend>,
    spends_loaded: bool,
    spends_fetch_error: String,
    /// Add spend modal
    add_spend_modal_open: bool,
    add_spend_selected_utxo_ids: HashSet<String>,
    add_spend_sell_price_usd: String,
    add_spend_sale_fees_usd: String,
    add_spend_exchange_vendor: String,
    add_spend_reference: String,
    add_spend_date: String,
    add_spend_memo: String,
    add_spend_error: String,
    /// Add spend: UTXO ids where user enters a partial amount (otherwise full balance).
    add_spend_partial_mode: HashSet<String>,
    add_spend_partial_sats_str: HashMap<String, String>,
    /// Spends tab: filter by year (None = All)
    spends_filter_year: Option<String>,
    /// Spends tab: filter by exchange/vendor (None = All)
    spends_filter_exchange: Option<String>,
    /// Spend edit modal (metadata only; disposals unchanged)
    edit_spend_id: Option<String>,
    edit_spend_sell_price_usd: String,
    edit_spend_sale_fees_usd: String,
    edit_spend_exchange_vendor: String,
    edit_spend_reference: String,
    edit_spend_date: String,
    edit_spend_memo: String,
    edit_spend_error: String,
    delete_confirm_spend_id: Option<String>,
    /// Purchases tab: filter by year (None = All)
    purchases_filter_year: Option<String>,
    /// Purchases tab: filter by exchange (None = All)
    purchases_filter_exchange: Option<String>,
    /// UTXO tab: purchase ids selected for assign (unassigned only)
    selected_unassigned_purchase_ids: HashSet<String>,
    /// Assign modal: address, label/descriptor, amount received (sats), date created, wallet (create new UTXO)
    assign_address: String,
    assign_label: String,
    assign_utxo_amount: String,
    assign_received_at: String,
    assign_wallet_id: String,
    assign_fund_id: String,
    assign_modal_open: bool,
    assign_error: String,
    /// UTXO tab: which UTXO ids are expanded (show full details)
    expanded_utxo_ids: HashSet<String>,
    /// Purchase edit modal (Purchases tab)
    edit_purchase_id: Option<String>,
    edit_purchase_exchange: String,
    edit_purchase_date: String,
    edit_purchase_sats: String,
    edit_purchase_price: String,
    edit_purchase_ref: String,
    edit_purchase_error: String,
    /// Purchase delete confirmation (single id or multiple for bulk delete)
    delete_confirm_purchase_ids: Option<Vec<String>>,
    /// Purchases tab: ids selected for bulk delete (checkboxes)
    selected_purchase_ids_for_delete: HashSet<String>,
    /// Purchases tab: sort column and direction
    purchases_sort_by: Option<PurchaseSortBy>,
    purchases_sort_asc: bool,
    /// UTXO edit modal (UTXO tab per-wallet section)
    edit_utxo_id: Option<String>,
    edit_utxo_address: String,
    edit_utxo_label: String,
    edit_utxo_amount: String,
    edit_utxo_received_at: String,
    edit_utxo_wallet_id: String,
    edit_utxo_fund_id: String,
    edit_utxo_error: String,
    /// UTXO delete confirmation
    delete_confirm_utxo_id: Option<String>,
    /// Tax calculator window open
    show_calculator_window: bool,
    calc_purchase_size_large: bool,
    calc_annual_income_str: String,
    calc_fund_id: Option<String>,
    calc_county_index: usize,
    calc_amount_sats_str: String,
    calc_price_usd_str: String,
    calc_result: Option<TaxCalcResult>,
    /// Form 8949 CSV export: show the export panel
    form8949_show_export: bool,
    /// Form 8949 CSV export: output file path
    form8949_export_path: String,
    /// Form 8949 CSV export: optional year filter (None = all years)
    form8949_export_year: Option<String>,
    /// Form 8949 CSV export: last error
    form8949_export_error: String,
    /// Form 8949 CSV export: last success message
    form8949_export_success: String,
}

impl App {
    fn new(
        _cc: &eframe::CreationContext<'_>,
        rt: Arc<Runtime>,
        btc_price_rx: mpsc::Receiver<f64>,
    ) -> Self {
        let keys = get_keys().ok();
        let relay_urls = read_relays().unwrap_or_default();
        let relay_url = relay_urls
            .first()
            .cloned()
            .unwrap_or_else(|| get_relay_url(None).ok().unwrap_or_default());
        let relay_url = if relay_url.is_empty() && !relay_urls.is_empty() {
            relay_urls.first().cloned().unwrap_or_default()
        } else {
            relay_url
        };
        let screen = match (&keys, relay_url.is_empty()) {
            (None, _) => Screen::Login,
            (Some(_), true) => Screen::RelaySetup {
                nsec: String::new(),
            },
            (Some(_), false) => Screen::Main,
        };
        let mut app = Self {
            rt,
            screen,
            keys,
            relay_url: relay_url.clone(),
            relay_urls: if relay_urls.is_empty() && !relay_url.is_empty() {
                vec![relay_url.clone()]
            } else {
                relay_urls
            },
            nsec_input: String::new(),
            generated_nsec: String::new(),
            generated_npub: String::new(),
            generated_saved_confirmed: false,
            relay_input: String::new(),
            relay_status: String::new(),
            purchases: Vec::new(),
            fetch_error: String::new(),
            add_exchange: String::new(),
            add_date: String::new(),
            add_sats: String::new(),
            add_price_usd: String::new(),
            add_ref: String::new(),
            add_error: String::new(),
            add_pending: false,
            csv_import_path: String::new(),
            csv_import_error: String::new(),
            csv_import_pending: false,
            show_relay_settings: false,
            show_wallet_config: false,
            wallet_config_add_name: String::new(),
            wallet_config_error: String::new(),
            show_fund_config: false,
            fund_config_add_name: String::new(),
            fund_config_error: String::new(),
            relay_settings_add_input: String::new(),
            relay_settings_add_error: String::new(),
            relay_statuses: Vec::new(),
            btc_price_rx,
            btc_price_display: None,
            purchases_loaded: false,
            selected_tab: MainTab::Summary,
            selected_wallet_id: None,
            selected_utxo_fund_id: None,
            utxo_sort_order: UtxoSortOrder::NewestFirst,
            wallets: Vec::new(),
            wallets_loaded: false,
            wallets_fetch_error: String::new(),
            utxos: Vec::new(),
            utxos_loaded: false,
            utxos_fetch_error: String::new(),
            purchase_groups: Vec::new(),
            purchase_groups_loaded: false,
            purchase_groups_fetch_error: String::new(),
            funds: Vec::new(),
            funds_loaded: false,
            funds_fetch_error: String::new(),
            summary_scope: SummaryScope::Current,
            summary_selected_fund_id: None,
            summary_selected_year: None,
            summary_selected_wallet_id: None,
            spends: Vec::new(),
            spends_loaded: false,
            spends_fetch_error: String::new(),
            add_spend_modal_open: false,
            add_spend_selected_utxo_ids: HashSet::new(),
            add_spend_sell_price_usd: String::new(),
            add_spend_sale_fees_usd: String::new(),
            add_spend_exchange_vendor: String::new(),
            add_spend_reference: String::new(),
            add_spend_date: String::new(),
            add_spend_memo: String::new(),
            add_spend_error: String::new(),
            add_spend_partial_mode: HashSet::new(),
            add_spend_partial_sats_str: HashMap::new(),
            spends_filter_year: None,
            spends_filter_exchange: None,
            edit_spend_id: None,
            edit_spend_sell_price_usd: String::new(),
            edit_spend_sale_fees_usd: String::new(),
            edit_spend_exchange_vendor: String::new(),
            edit_spend_reference: String::new(),
            edit_spend_date: String::new(),
            edit_spend_memo: String::new(),
            edit_spend_error: String::new(),
            delete_confirm_spend_id: None,
            purchases_filter_year: None,
            purchases_filter_exchange: None,
            selected_unassigned_purchase_ids: HashSet::new(),
            assign_address: String::new(),
            assign_label: String::new(),
            assign_utxo_amount: String::new(),
            assign_received_at: String::new(),
            assign_wallet_id: String::new(),
            assign_fund_id: String::new(),
            assign_modal_open: false,
            assign_error: String::new(),
            expanded_utxo_ids: HashSet::new(),
            edit_purchase_id: None,
            edit_purchase_exchange: String::new(),
            edit_purchase_date: String::new(),
            edit_purchase_sats: String::new(),
            edit_purchase_price: String::new(),
            edit_purchase_ref: String::new(),
            edit_purchase_error: String::new(),
            delete_confirm_purchase_ids: None,
            selected_purchase_ids_for_delete: HashSet::new(),
            purchases_sort_by: None,
            purchases_sort_asc: true,
            edit_utxo_id: None,
            edit_utxo_address: String::new(),
            edit_utxo_label: String::new(),
            edit_utxo_amount: String::new(),
            edit_utxo_received_at: String::new(),
            edit_utxo_wallet_id: String::new(),
            edit_utxo_fund_id: String::new(),
            edit_utxo_error: String::new(),
            delete_confirm_utxo_id: None,
            show_calculator_window: false,
            calc_purchase_size_large: true,
            calc_annual_income_str: String::new(),
            calc_fund_id: None,
            calc_county_index: 0,
            calc_amount_sats_str: String::new(),
            calc_price_usd_str: String::new(),
            calc_result: None,
            form8949_show_export: false,
            form8949_export_path: "~/Documents/form_8949_export.csv".to_string(),
            form8949_export_year: None,
            form8949_export_error: String::new(),
            form8949_export_success: String::new(),
        };
        app.relay_input = app.relay_url.clone();
        // If we have relays but the relays file doesn't exist (e.g. from credentials or env),
        // persist them so they show in Settings and on next launch.
        if !app.relay_urls.is_empty() && relays_path().map_or(false, |p| !p.exists()) {
            let _ = write_relays(&app.relay_urls);
        }
        // Drain any price already in the channel (e.g. from pre-window fetch) so we show it immediately
        while let Ok(price) = app.btc_price_rx.try_recv() {
            app.btc_price_display = Some(price);
        }
        app
    }

    fn reload_relay_list(&mut self) {
        self.relay_urls = read_relays().unwrap_or_default();
        if let Some(first) = self.relay_urls.first() {
            self.relay_url = first.clone();
        }
        self.relay_statuses = self
            .relay_urls
            .iter()
            .cloned()
            .map(|u| (u, RelayStatus::Unknown))
            .collect();
    }

    fn check_relay_status(&mut self, url: &str) -> RelayStatus {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return RelayStatus::Failed,
        };
        let url = url.to_string();
        let ok = self.rt.block_on(async {
            let client = nostr_sdk::Client::new(keys);
            if client.add_relay(&url).await.is_err() {
                return false;
            }
            client.connect().await;
            client.wait_for_connection(Duration::from_secs(5)).await;
            client.shutdown().await;
            true
        });
        if ok {
            RelayStatus::Ok
        } else {
            RelayStatus::Failed
        }
    }

    fn refresh_all_relay_statuses(&mut self) {
        for (_, status) in &mut self.relay_statuses {
            *status = RelayStatus::Checking;
        }
        let urls: Vec<String> = self.relay_statuses.iter().map(|(u, _)| u.clone()).collect();
        for (i, url) in urls.iter().enumerate() {
            let s = self.check_relay_status(url);
            if i < self.relay_statuses.len() {
                self.relay_statuses[i].1 = s;
            }
        }
    }

    fn fetch_purchases(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        self.fetch_error.clear();
        let keys_fetch = keys.clone();
        let events = self
            .rt
            .block_on(async move { fetch_app_data_events(&keys_fetch, &url, RelayConnectOptions::default()).await });
        match events {
            Ok(events) => match fetch_purchases_from_events(&events, &keys) {
                Ok(p) => self.purchases = p,
                Err(e) => self.fetch_error = format!("Purchases: {}", e),
            },
            Err(e) => self.fetch_error = format!("Relay: {}", e),
        }
    }

    fn fetch_wallets(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        self.wallets_fetch_error.clear();
        let keys_fetch = keys.clone();
        let events = self
            .rt
            .block_on(async move { fetch_app_data_events(&keys_fetch, &url, RelayConnectOptions::default()).await });
        match events {
            Ok(events) => {
                let event = events
                    .iter()
                    .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_WALLETS));
                match event {
                    Some(ev) => match decrypt_from_self::<WalletListPayload>(&keys, &ev.content) {
                        Ok(p) => self.wallets = p.wallets,
                        Err(e) => self.wallets_fetch_error = format!("Decrypt: {}", e),
                    },
                    None => self.wallets.clear(),
                }
            }
            Err(e) => self.wallets_fetch_error = format!("Relay: {}", e),
        }
        self.wallets_loaded = true;
    }

    fn fetch_funds(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        self.funds_fetch_error.clear();
        let keys_fetch = keys.clone();
        let events = self
            .rt
            .block_on(async move { fetch_app_data_events(&keys_fetch, &url, RelayConnectOptions::default()).await });
        match events {
            Ok(events) => {
                let event = events
                    .iter()
                    .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_FUNDS));
                match event {
                    Some(ev) => match decrypt_from_self::<FundListPayload>(&keys, &ev.content) {
                        Ok(p) => self.funds = p.funds,
                        Err(e) => self.funds_fetch_error = format!("Decrypt: {}", e),
                    },
                    None => self.funds.clear(),
                }
            }
            Err(e) => self.funds_fetch_error = format!("Relay: {}", e),
        }
        self.funds_loaded = true;
    }

    fn fetch_spends(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        self.spends_fetch_error.clear();
        let keys_fetch = keys.clone();
        let events = self
            .rt
            .block_on(async move { fetch_app_data_events(&keys_fetch, &url, RelayConnectOptions::default()).await });
        match events {
            Ok(events) => {
                let event = events
                    .iter()
                    .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_SPENDS));
                match event {
                    Some(ev) => match decrypt_from_self::<SpendListPayload>(&keys, &ev.content) {
                        Ok(p) => self.spends = p.spends,
                        Err(e) => self.spends_fetch_error = format!("Decrypt: {}", e),
                    },
                    None => self.spends.clear(),
                }
            }
            Err(e) => self.spends_fetch_error = format!("Relay: {}", e),
        }
        self.spends_loaded = true;
    }

    fn fetch_utxos(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        self.utxos_fetch_error.clear();
        let keys_fetch = keys.clone();
        let events = self
            .rt
            .block_on(async move { fetch_app_data_events(&keys_fetch, &url, RelayConnectOptions::default()).await });
        match events {
            Ok(events) => {
                let event = events
                    .iter()
                    .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_UTXOS));
                match event {
                    Some(ev) => match decrypt_from_self::<UtxoListPayload>(&keys, &ev.content) {
                        Ok(p) => self.utxos = p.utxos,
                        Err(e) => self.utxos_fetch_error = format!("Decrypt: {}", e),
                    },
                    None => self.utxos.clear(),
                }
            }
            Err(e) => self.utxos_fetch_error = format!("Relay: {}", e),
        }
        self.utxos_loaded = true;
    }

    fn fetch_purchase_groups(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        self.purchase_groups_fetch_error.clear();
        let keys_fetch = keys.clone();
        let events = self
            .rt
            .block_on(async move { fetch_app_data_events(&keys_fetch, &url, RelayConnectOptions::default()).await });
        match events {
            Ok(events) => {
                let event = events
                    .iter()
                    .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_PURCHASE_GROUPS));
                match event {
                    Some(ev) => {
                        match decrypt_from_self::<PurchaseGroupListPayload>(&keys, &ev.content) {
                            Ok(p) => self.purchase_groups = p.groups,
                            Err(e) => self.purchase_groups_fetch_error = format!("Decrypt: {}", e),
                        }
                    }
                    None => self.purchase_groups.clear(),
                }
            }
            Err(e) => self.purchase_groups_fetch_error = format!("Relay: {}", e),
        }
        self.purchase_groups_loaded = true;
    }

    fn save_wallets(&mut self) -> Result<(), String> {
        let keys = self.keys.as_ref().ok_or("Not logged in")?;
        let url = self.relay_url.clone();
        let payload = WalletListPayload {
            v: 1,
            updated_at: chrono::Utc::now().to_rfc3339(),
            wallets: self.wallets.clone(),
        };
        let ciphertext = encrypt_to_self(keys, &payload).map_err(|e| e.to_string())?;
        let event = EventBuilder::new(Kind::Custom(KIND_APP_DATA), &ciphertext)
            .tag(Tag::identifier(D_TAG_WALLETS))
            .sign_with_keys(keys)
            .map_err(|e| e.to_string())?;
        self.rt
            .block_on(send_event(keys, &url, &event, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())
    }

    fn save_funds(&mut self) -> Result<(), String> {
        let keys = self.keys.as_ref().ok_or("Not logged in")?;
        let url = self.relay_url.clone();
        let payload = FundListPayload {
            v: 1,
            updated_at: chrono::Utc::now().to_rfc3339(),
            funds: self.funds.clone(),
        };
        let ciphertext = encrypt_to_self(keys, &payload).map_err(|e| e.to_string())?;
        let event = EventBuilder::new(Kind::Custom(KIND_APP_DATA), &ciphertext)
            .tag(Tag::identifier(D_TAG_FUNDS))
            .sign_with_keys(keys)
            .map_err(|e| e.to_string())?;
        self.rt
            .block_on(send_event(keys, &url, &event, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())
    }

    fn save_spends(&mut self) -> Result<(), String> {
        let keys = self.keys.as_ref().ok_or("Not logged in")?;
        let url = self.relay_url.clone();
        let payload = SpendListPayload {
            v: 2,
            updated_at: chrono::Utc::now().to_rfc3339(),
            spends: self.spends.clone(),
        };
        let ciphertext = encrypt_to_self(keys, &payload).map_err(|e| e.to_string())?;
        let event = EventBuilder::new(Kind::Custom(KIND_APP_DATA), &ciphertext)
            .tag(Tag::identifier(D_TAG_SPENDS))
            .sign_with_keys(keys)
            .map_err(|e| e.to_string())?;
        self.rt
            .block_on(send_event(keys, &url, &event, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())
    }

    fn add_wallet_submit(&mut self) {
        let name = self.wallet_config_add_name.trim().to_string();
        if name.is_empty() {
            self.wallet_config_error = "Enter a wallet name".to_string();
            return;
        }
        self.wallet_config_error.clear();
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        self.wallets.push(Wallet {
            id: id.clone(),
            name,
            created_at: Some(now),
        });
        match self.save_wallets() {
            Ok(()) => {
                self.wallet_config_add_name.clear();
            }
            Err(e) => self.wallet_config_error = e,
        }
    }

    fn add_fund_submit(&mut self) {
        let name = self.fund_config_add_name.trim().to_string();
        if name.is_empty() {
            self.fund_config_error = "Enter a fund name".to_string();
            return;
        }
        self.fund_config_error.clear();
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        self.funds.push(Fund {
            id: id.clone(),
            name,
            created_at: Some(now),
        });
        match self.save_funds() {
            Ok(()) => {
                self.fund_config_add_name.clear();
            }
            Err(e) => self.fund_config_error = e,
        }
    }

    fn add_spend_submit(&mut self) {
        if self.add_spend_selected_utxo_ids.is_empty() {
            self.add_spend_error = "Select at least one UTXO".to_string();
            return;
        }
        let sell_price_usd: f64 = match self.add_spend_sell_price_usd.trim().parse() {
            Ok(n) if n >= 0.0 => n,
            _ => {
                self.add_spend_error = "Enter a valid sell price (USD per BTC)".to_string();
                return;
            }
        };
        let exchange_vendor = self.add_spend_exchange_vendor.trim().to_string();
        if exchange_vendor.is_empty() {
            self.add_spend_error = "Enter vendor/exchange".to_string();
            return;
        }
        self.add_spend_error.clear();
        let mut disposals: Vec<UtxoDisposal> = Vec::new();
        for id in &self.add_spend_selected_utxo_ids {
            let Some(u) = self.utxos.iter().find(|x| &x.id == id) else {
                continue;
            };
            let partial = self.add_spend_partial_mode.contains(id);
            let sats = if !partial {
                u.amount_sats
            } else {
                let s = self
                    .add_spend_partial_sats_str
                    .get(id)
                    .map(|t| t.trim().to_string())
                    .unwrap_or_default();
                let n: u64 = match s.parse() {
                    Ok(v) => v,
                    Err(_) => {
                        self.add_spend_error = format!("Enter valid sats for {}", u.id);
                        return;
                    }
                };
                if n == 0 || n > u.amount_sats {
                    self.add_spend_error =
                        format!("Sats must be 1..={} for {}", u.amount_sats, u.id);
                    return;
                }
                n
            };
            if sats == 0 {
                self.add_spend_error = "Each selected UTXO must dispose at least 1 sat".to_string();
                return;
            }
            let basis = cost_basis_usd_for_disposed_sats(u, &self.purchases, u.amount_sats, sats);
            disposals.push(UtxoDisposal {
                utxo_id: id.clone(),
                sats_disposed: sats,
                cost_basis_usd: Some(basis),
            });
        }
        if disposals.is_empty() {
            self.add_spend_error = "No UTXOs to save".to_string();
            return;
        }
        let total_sats: u64 = disposals.iter().map(|d| d.sats_disposed).sum();
        let sale_fees_usd: Option<f64> = self
            .add_spend_sale_fees_usd
            .trim()
            .parse()
            .ok()
            .filter(|&x| x >= 0.0);
        let reference_number = self.add_spend_reference.trim();
        let reference_number = if reference_number.is_empty() {
            None
        } else {
            Some(reference_number.to_string())
        };
        let spend_date = self.add_spend_date.trim();
        let spend_date = if spend_date.is_empty() {
            None
        } else {
            Some(spend_date.to_string())
        };
        let memo = self.add_spend_memo.trim();
        let memo = if memo.is_empty() {
            None
        } else {
            Some(memo.to_string())
        };
        let id = uuid::Uuid::new_v4().to_string();
        let utxo_ids: Vec<String> = disposals.iter().map(|d| d.utxo_id.clone()).collect();
        let mut new_utxos: Vec<Utxo> = Vec::with_capacity(self.utxos.len());
        for u in &self.utxos {
            let d = disposals.iter().find(|x| x.utxo_id == u.id);
            let Some(d) = d else {
                new_utxos.push(u.clone());
                continue;
            };
            let left = u.amount_sats.saturating_sub(d.sats_disposed);
            if left > 0 {
                let mut nu = u.clone();
                nu.amount_sats = left;
                new_utxos.push(nu);
            }
        }
        match self.save_utxos_to_relay(&new_utxos) {
            Ok(()) => {
                self.utxos = new_utxos;
                self.spends.push(Spend {
                    id: id.clone(),
                    utxo_ids,
                    total_sats,
                    sell_price_usd,
                    exchange_vendor,
                    reference_number,
                    spend_date,
                    sale_fees_usd,
                    utxo_disposals: Some(disposals),
                    memo,
                });
                match self.save_spends() {
                    Ok(()) => {
                        self.add_spend_modal_open = false;
                        self.add_spend_selected_utxo_ids.clear();
                        self.add_spend_partial_mode.clear();
                        self.add_spend_partial_sats_str.clear();
                        self.add_spend_sell_price_usd.clear();
                        self.add_spend_sale_fees_usd.clear();
                        self.add_spend_exchange_vendor.clear();
                        self.add_spend_reference.clear();
                        self.add_spend_date.clear();
                        self.add_spend_memo.clear();
                    }
                    Err(e) => self.add_spend_error = e,
                }
            }
            Err(e) => self.add_spend_error = e,
        }
    }

    fn open_edit_spend(&mut self, spend: &Spend) {
        self.edit_spend_id = Some(spend.id.clone());
        self.edit_spend_sell_price_usd = format!("{}", spend.sell_price_usd);
        self.edit_spend_sale_fees_usd = spend
            .sale_fees_usd
            .map(|f| format!("{}", f))
            .unwrap_or_default();
        self.edit_spend_exchange_vendor = spend.exchange_vendor.clone();
        self.edit_spend_reference = spend.reference_number.clone().unwrap_or_default();
        self.edit_spend_date = spend.spend_date.clone().unwrap_or_default();
        self.edit_spend_memo = spend.memo.clone().unwrap_or_default();
        self.edit_spend_error.clear();
    }

    fn save_edit_spend_submit(&mut self) {
        let Some(id) = self.edit_spend_id.clone() else {
            return;
        };
        let Some(idx) = self.spends.iter().position(|s| s.id == id) else {
            self.edit_spend_id = None;
            return;
        };
        let old = self.spends[idx].clone();
        let sell_price_usd: f64 = match self.edit_spend_sell_price_usd.trim().parse() {
            Ok(n) if n >= 0.0 => n,
            _ => {
                self.edit_spend_error = "Enter a valid sell price (USD per BTC)".to_string();
                return;
            }
        };
        let exchange_vendor = self.edit_spend_exchange_vendor.trim().to_string();
        if exchange_vendor.is_empty() {
            self.edit_spend_error = "Enter vendor/exchange".to_string();
            return;
        }
        let sale_fees_usd: Option<f64> = self
            .edit_spend_sale_fees_usd
            .trim()
            .parse()
            .ok()
            .filter(|&x| x >= 0.0);
        let reference_number = self.edit_spend_reference.trim();
        let reference_number = if reference_number.is_empty() {
            None
        } else {
            Some(reference_number.to_string())
        };
        let spend_date = self.edit_spend_date.trim();
        let spend_date = if spend_date.is_empty() {
            None
        } else {
            Some(spend_date.to_string())
        };
        let memo = self.edit_spend_memo.trim();
        let memo = if memo.is_empty() {
            None
        } else {
            Some(memo.to_string())
        };
        self.edit_spend_error.clear();
        self.spends[idx] = Spend {
            id: old.id,
            utxo_ids: old.utxo_ids,
            total_sats: old.total_sats,
            sell_price_usd,
            exchange_vendor,
            reference_number,
            spend_date,
            sale_fees_usd,
            utxo_disposals: old.utxo_disposals,
            memo,
        };
        match self.save_spends() {
            Ok(()) => {
                self.edit_spend_id = None;
            }
            Err(e) => self.edit_spend_error = e,
        }
    }

    fn delete_spend_submit(&mut self, spend_id: &str) {
        let Some(spend) = self.spends.iter().find(|s| s.id == spend_id).cloned() else {
            self.delete_confirm_spend_id = None;
            return;
        };
        let new_utxos = match reverse_spend_on_utxos(&spend, &self.utxos) {
            Ok(u) => u,
            Err(e) => {
                self.spends_fetch_error = e;
                return;
            }
        };
        match self.save_utxos_to_relay(&new_utxos) {
            Ok(()) => {
                let backup_utxos = self.utxos.clone();
                let backup_spends = self.spends.clone();
                self.utxos = new_utxos;
                self.spends.retain(|s| s.id != spend_id);
                match self.save_spends() {
                    Ok(()) => {
                        self.delete_confirm_spend_id = None;
                        self.spends_fetch_error.clear();
                    }
                    Err(e) => {
                        self.utxos = backup_utxos.clone();
                        self.spends = backup_spends;
                        if let Err(e2) = self.save_utxos_to_relay(&backup_utxos) {
                            self.spends_fetch_error = format!(
                                "Spend list not updated ({}). Failed to restore UTXOs on relay ({}). Refresh data.",
                                e, e2
                            );
                        } else {
                            self.spends_fetch_error = format!(
                                "Spend list not updated ({}). UTXOs on relay were reverted.",
                                e
                            );
                        }
                    }
                }
            }
            Err(e) => self.spends_fetch_error = e,
        }
    }

    /// Export spends to a Form 8949-compatible CSV for TurboTax / tax software import.
    /// Each UTXO in each spend becomes one row: Description, Date Acquired, Date Sold,
    /// Proceeds, Cost Basis, Gain or Loss, Term (Short-term / Long-term).
    fn export_form_8949(&mut self) {
        let path = self.form8949_export_path.trim().to_string();
        if path.is_empty() {
            self.form8949_export_error = "Enter a file path for the CSV export".to_string();
            return;
        }
        let expanded = if path.starts_with("~/") {
            if let Some(home) = dirs::home_dir() {
                home.join(&path[2..])
            } else {
                std::path::PathBuf::from(&path)
            }
        } else {
            std::path::PathBuf::from(&path)
        };
        // Ensure parent directory exists
        if let Some(parent) = expanded.parent() {
            if !parent.exists() {
                self.form8949_export_error =
                    format!("Directory does not exist: {}", parent.display());
                return;
            }
        }

        self.form8949_export_error.clear();
        self.form8949_export_success.clear();

        let mut wtr = match csv::Writer::from_path(&expanded) {
            Ok(w) => w,
            Err(e) => {
                self.form8949_export_error = format!("Cannot create file: {}", e);
                return;
            }
        };

        // Header row matching IRS Form 8949 columns
        if let Err(e) = wtr.write_record([
            "Description of Property",
            "Date Acquired",
            "Date Sold or Disposed",
            "Proceeds (Sales Price)",
            "Cost or Other Basis",
            "Gain or (Loss)",
            "Term",
        ]) {
            self.form8949_export_error = format!("Write header: {}", e);
            return;
        }

        // Filter spends by export year if selected
        let year_filter = self.form8949_export_year.clone();
        let spends_snapshot: Vec<Spend> = self
            .spends
            .iter()
            .filter(|s| {
                year_filter.as_ref().map_or(true, |yr| {
                    s.spend_date
                        .as_ref()
                        .map_or(false, |d| d.starts_with(yr.as_str()))
                })
            })
            .cloned()
            .collect();

        let purchases_snapshot: Vec<Purchase> = self.purchases.clone();
        let utxos_snapshot: Vec<Utxo> = self.utxos.clone();

        let mut row_count: u32 = 0;

        for spend in &spends_snapshot {
            let sale_date_parsed = spend.spend_date.as_deref().and_then(parse_date_to_utc);
            let sale_date_fmt = sale_date_parsed
                .map(|dt| dt.format("%m/%d/%Y").to_string())
                .unwrap_or_else(|| "VARIOUS".to_string());

            let total_proceeds = spend.total_sats as f64 * (spend.sell_price_usd / 100_000_000.0);
            let total_fees = spend.sale_fees_usd.unwrap_or(0.0);

            let utxo_by_id_export: HashMap<String, Utxo> = utxos_snapshot
                .iter()
                .cloned()
                .map(|u| (u.id.clone(), u))
                .collect();
            for (utxo_id, sats, cost_basis) in
                spend_metric_slices(spend, &utxo_by_id_export, &purchases_snapshot)
            {
                let utxo_opt = utxos_snapshot.iter().find(|u| u.id == utxo_id);

                let proportion = if spend.total_sats > 0 {
                    sats as f64 / spend.total_sats as f64
                } else {
                    0.0
                };
                let utxo_proceeds = total_proceeds * proportion;
                let utxo_fees = total_fees * proportion;
                let net_proceeds = utxo_proceeds - utxo_fees;

                let gain_loss = net_proceeds - cost_basis;

                let acquired_fmt = utxo_opt
                    .and_then(|u| acquisition_date(u, &purchases_snapshot))
                    .map(|dt| dt.format("%m/%d/%Y").to_string())
                    .unwrap_or_else(|| "VARIOUS".to_string());

                let is_lt = match (utxo_opt, sale_date_parsed.as_ref()) {
                    (Some(u), Some(sd)) => utxo_is_long_term_on_date(u, &purchases_snapshot, sd),
                    (Some(u), None) => utxo_is_long_term(u, &purchases_snapshot),
                    _ => false,
                };

                let btc_amount = sats as f64 / 100_000_000.0;
                let description = format!("{:.8} BTC", btc_amount);
                let term = if is_lt { "Long-term" } else { "Short-term" };

                if let Err(e) = wtr.write_record([
                    description.as_str(),
                    acquired_fmt.as_str(),
                    sale_date_fmt.as_str(),
                    &format!("{:.2}", net_proceeds),
                    &format!("{:.2}", cost_basis),
                    &format!("{:.2}", gain_loss),
                    term,
                ]) {
                    self.form8949_export_error = format!("Write row: {}", e);
                    return;
                }
                row_count += 1;
            }
        }

        if let Err(e) = wtr.flush() {
            self.form8949_export_error = format!("Flush: {}", e);
            return;
        }

        if row_count == 0 {
            self.form8949_export_success =
                "No transactions to export (no spends match the selected year).".to_string();
        } else {
            self.form8949_export_success = format!(
                "Exported {} transaction(s) to {}",
                row_count,
                expanded.display()
            );
        }
    }

    /// Publish purchases list to relay (legacy single event or chunked). Deletes previous purchase event(s).
    fn save_purchases_to_relay(&mut self, purchases: &[Purchase]) -> Result<(), String> {
        let keys = self.keys.as_ref().ok_or("Not logged in")?;
        let url = self.relay_url.clone();
        let events = self
            .rt
            .block_on(fetch_app_data_events(keys, &url, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())?;
        let (new_events, to_delete) =
            save_purchases_plan(keys, &events, purchases).map_err(|e| e.to_string())?;
        for ev in &new_events {
            self.rt
                .block_on(send_event(keys, &url, ev, RelayConnectOptions::default()))
                .map_err(|e| e.to_string())?;
        }
        for id in &to_delete {
            let _ = self.rt.block_on(send_deletion_event(keys, &url, id, RelayConnectOptions::default()));
        }
        Ok(())
    }

    fn open_edit_purchase(&mut self, id: &str) {
        if let Some(p) = self.purchases.iter().find(|x| x.id == id) {
            self.edit_purchase_id = Some(p.id.clone());
            self.edit_purchase_exchange = p.exchange.clone();
            self.edit_purchase_date = p.purchase_date.clone();
            self.edit_purchase_sats = p.btc_amount_sats.to_string();
            self.edit_purchase_price = p.btc_price_usd.to_string();
            self.edit_purchase_ref = p.reference_number.as_deref().unwrap_or("").to_string();
            self.edit_purchase_error.clear();
        }
    }

    /// Wallet name for a purchase (from group_id → utxo → wallet). Used for display and sorting.
    fn purchase_wallet_name(&self, p: &Purchase) -> String {
        p.group_id
            .as_ref()
            .and_then(|gid| {
                self.utxos
                    .iter()
                    .find(|u| u.group_id.as_deref() == Some(gid.as_str()))
            })
            .and_then(|u| {
                u.wallet_id.as_ref().and_then(|wid| {
                    self.wallets
                        .iter()
                        .find(|w| w.id == *wid)
                        .map(|w| w.name.clone())
                })
            })
            .unwrap_or_else(|| "—".to_string())
    }

    fn save_edit_purchase_submit(&mut self) {
        let id = match &self.edit_purchase_id {
            Some(i) => i.clone(),
            None => return,
        };
        let exchange = self.edit_purchase_exchange.trim().to_string();
        let date = self.edit_purchase_date.trim().to_string();
        let sats: u64 = match self.edit_purchase_sats.trim().parse() {
            Ok(n) => n,
            Err(_) => {
                self.edit_purchase_error = "Invalid sats".to_string();
                return;
            }
        };
        let price: f64 = match self.edit_purchase_price.trim().parse() {
            Ok(n) => n,
            Err(_) => {
                self.edit_purchase_error = "Invalid price".to_string();
                return;
            }
        };
        let reference = self.edit_purchase_ref.trim();
        let reference = if reference.is_empty() {
            None
        } else {
            Some(reference.to_string())
        };
        if exchange.is_empty() || date.is_empty() {
            self.edit_purchase_error = "Exchange and date required".to_string();
            return;
        }
        if let Some(p) = self.purchases.iter_mut().find(|x| x.id == id) {
            p.exchange = exchange;
            p.purchase_date = date;
            p.btc_amount_sats = sats;
            p.btc_price_usd = price;
            p.reference_number = reference;
        }
        let list = self.purchases.clone();
        match self.save_purchases_to_relay(&list) {
            Ok(()) => {
                self.edit_purchase_id = None;
                self.edit_purchase_error.clear();
            }
            Err(e) => self.edit_purchase_error = e,
        }
    }

    fn delete_purchases_submit(&mut self, ids: &[String]) {
        if ids.is_empty() {
            self.delete_confirm_purchase_ids = None;
            return;
        }
        let id_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
        self.purchases.retain(|p| !id_set.contains(p.id.as_str()));
        for id in ids {
            self.selected_unassigned_purchase_ids.remove(id);
            self.selected_purchase_ids_for_delete.remove(id);
        }
        let list = self.purchases.clone();
        match self.save_purchases_to_relay(&list) {
            Ok(()) => self.delete_confirm_purchase_ids = None,
            Err(e) => self.edit_purchase_error = e,
        }
    }

    /// Publish UTXO list to relay and send NIP-09 deletion for the previous event (if any).
    fn save_utxos_to_relay(&mut self, utxos: &[Utxo]) -> Result<(), String> {
        let keys = self.keys.as_ref().ok_or("Not logged in")?;
        let url = self.relay_url.clone();
        let events = self
            .rt
            .block_on(fetch_app_data_events(keys, &url, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())?;
        let old_event = events
            .iter()
            .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_UTXOS));
        let old_id = old_event.map(|e| e.id);

        let payload = UtxoListPayload {
            v: 2,
            updated_at: chrono::Utc::now().to_rfc3339(),
            utxos: utxos.to_vec(),
        };
        let ciphertext = encrypt_to_self(keys, &payload).map_err(|e| e.to_string())?;
        let event = EventBuilder::new(Kind::Custom(KIND_APP_DATA), &ciphertext)
            .tag(Tag::identifier(D_TAG_UTXOS))
            .sign_with_keys(keys)
            .map_err(|e| e.to_string())?;
        self.rt
            .block_on(send_event(keys, &url, &event, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())?;
        if let Some(id) = old_id {
            let _ = self.rt.block_on(send_deletion_event(keys, &url, &id, RelayConnectOptions::default()));
        }
        Ok(())
    }

    fn open_edit_utxo(&mut self, id: &str) {
        if let Some(u) = self.utxos.iter().find(|x| x.id == id) {
            self.edit_utxo_id = Some(u.id.clone());
            self.edit_utxo_address = u.address.as_deref().unwrap_or("").to_string();
            self.edit_utxo_label = u.label.as_deref().unwrap_or("").to_string();
            self.edit_utxo_amount = u.amount_sats.to_string();
            self.edit_utxo_received_at = u.received_at.as_deref().unwrap_or("").to_string();
            self.edit_utxo_wallet_id = u.wallet_id.as_deref().unwrap_or("").to_string();
            self.edit_utxo_fund_id = u.fund_id.as_deref().unwrap_or("").to_string();
            self.edit_utxo_error.clear();
        }
    }

    fn save_edit_utxo_submit(&mut self) {
        let id = match &self.edit_utxo_id {
            Some(i) => i.clone(),
            None => return,
        };
        let amount_sats: u64 = match self.edit_utxo_amount.trim().parse() {
            Ok(n) => n,
            Err(_) => {
                self.edit_utxo_error = "Invalid amount".to_string();
                return;
            }
        };
        let address = self.edit_utxo_address.trim();
        let address = if address.is_empty() {
            None
        } else {
            Some(address.to_string())
        };
        let label = self.edit_utxo_label.trim();
        let label = if label.is_empty() {
            None
        } else {
            Some(label.to_string())
        };
        let wallet_id = self.edit_utxo_wallet_id.trim();
        let wallet_id = if wallet_id.is_empty() {
            None
        } else {
            Some(wallet_id.to_string())
        };
        let received_at = self.edit_utxo_received_at.trim();
        let received_at = if received_at.is_empty() {
            None
        } else {
            Some(received_at.to_string())
        };
        let fund_id = self.edit_utxo_fund_id.trim();
        let fund_id = if fund_id.is_empty() {
            None
        } else {
            Some(fund_id.to_string())
        };
        if let Some(u) = self.utxos.iter_mut().find(|x| x.id == id) {
            u.address = address;
            u.label = label;
            u.amount_sats = amount_sats;
            u.received_at = received_at;
            u.wallet_id = wallet_id;
            u.fund_id = fund_id;
        }
        let list = self.utxos.clone();
        match self.save_utxos_to_relay(&list) {
            Ok(()) => {
                self.edit_utxo_id = None;
                self.edit_utxo_error.clear();
            }
            Err(e) => self.edit_utxo_error = e,
        }
    }

    fn delete_utxo_submit(&mut self, utxo_id: &str) {
        let group_id = self
            .utxos
            .iter()
            .find(|u| u.id == utxo_id)
            .and_then(|u| u.group_id.clone());
        self.utxos.retain(|u| u.id != utxo_id);
        if let Some(gid) = &group_id {
            for p in &mut self.purchases {
                if p.group_id.as_deref() == Some(gid.as_str()) {
                    p.group_id = None;
                }
            }
            self.purchase_groups.retain(|g| g.id != *gid);
            let plist = self.purchases.clone();
            let _ = self.save_purchases_to_relay(&plist);
            let _ = self.save_purchase_groups_to_relay();
        }
        let list = self.utxos.clone();
        match self.save_utxos_to_relay(&list) {
            Ok(()) => self.delete_confirm_utxo_id = None,
            Err(e) => self.edit_utxo_error = e,
        }
    }

    fn save_purchase_groups_to_relay(&mut self) -> Result<(), String> {
        let keys = self.keys.as_ref().ok_or("Not logged in")?;
        let url = self.relay_url.clone();
        let events = self
            .rt
            .block_on(fetch_app_data_events(keys, &url, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())?;
        let old_event = events
            .iter()
            .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_PURCHASE_GROUPS));
        let old_id = old_event.map(|e| e.id);
        let payload = PurchaseGroupListPayload {
            v: 1,
            updated_at: chrono::Utc::now().to_rfc3339(),
            groups: self.purchase_groups.clone(),
        };
        let ciphertext = encrypt_to_self(keys, &payload).map_err(|e| e.to_string())?;
        let event = EventBuilder::new(Kind::Custom(KIND_APP_DATA), &ciphertext)
            .tag(Tag::identifier(D_TAG_PURCHASE_GROUPS))
            .sign_with_keys(keys)
            .map_err(|e| e.to_string())?;
        self.rt
            .block_on(send_event(keys, &url, &event, RelayConnectOptions::default()))
            .map_err(|e| e.to_string())?;
        if let Some(id) = old_id {
            let _ = self.rt.block_on(send_deletion_event(keys, &url, &id, RelayConnectOptions::default()));
        }
        Ok(())
    }

    fn add_purchase_submit(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        let exchange = self.add_exchange.trim().to_string();
        let date = self.add_date.trim().to_string();
        let sats: u64 = match self.add_sats.trim().parse() {
            Ok(n) => n,
            Err(_) => {
                self.add_error = "Invalid sats (number)".to_string();
                return;
            }
        };
        let price: f64 = match self.add_price_usd.trim().parse() {
            Ok(n) => n,
            Err(_) => {
                self.add_error = "Invalid price (number)".to_string();
                return;
            }
        };
        let reference = self.add_ref.trim();
        let reference = if reference.is_empty() {
            None
        } else {
            Some(reference.to_string())
        };

        if exchange.is_empty() || date.is_empty() {
            self.add_error = "Exchange and date required".to_string();
            return;
        }

        self.add_pending = true;
        self.add_error.clear();

        let events = self.rt.block_on(fetch_app_data_events(&keys, &url, RelayConnectOptions::default()));
        let events = match events {
            Ok(ev) => ev,
            Err(e) => {
                self.add_error = format!("Fetch: {}", e);
                self.add_pending = false;
                return;
            }
        };

        let mut purchases = match fetch_purchases_from_events(&events, &keys) {
            Ok(p) => p,
            Err(e) => {
                self.add_error = format!("Purchases: {}", e);
                self.add_pending = false;
                return;
            }
        };

        let id = uuid::Uuid::new_v4().to_string();
        let new_purchase = Purchase {
            id: id.clone(),
            exchange,
            purchase_date: date,
            btc_amount_sats: sats,
            btc_price_usd: price,
            reference_number: reference,
            group_id: None,
        };
        purchases.push(new_purchase);

        match self.save_purchases_to_relay(&purchases) {
            Ok(()) => {
                self.add_exchange.clear();
                self.add_date.clear();
                self.add_sats.clear();
                self.add_price_usd.clear();
                self.add_ref.clear();
                self.add_error.clear();
                self.fetch_purchases();
            }
            Err(e) => self.add_error = e,
        }
        self.add_pending = false;
    }

    /// Import purchases from a CSV file (Linux only). CSV must have headers: exchange, date, btc amount (or sats), price, reference (optional).
    fn csv_import_submit(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let path = self.csv_import_path.trim();
        if path.is_empty() {
            self.csv_import_error = "Enter path to CSV file".to_string();
            return;
        }
        let path = if path.starts_with("~/") {
            dirs::home_dir()
                .map(|h| h.join(path.trim_start_matches("~/")))
                .and_then(|p| p.to_str().map(String::from))
                .unwrap_or_else(|| path.to_string())
        } else if path == "~" {
            dirs::home_dir()
                .and_then(|p| p.to_str().map(String::from))
                .unwrap_or_else(|| path.to_string())
        } else {
            path.to_string()
        };
        self.csv_import_pending = true;
        self.csv_import_error.clear();

        let file_contents = match std::fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                self.csv_import_error = format!("Read file: {}", e);
                self.csv_import_pending = false;
                return;
            }
        };

        let mut reader = match ReaderBuilder::new()
            .has_headers(true)
            .from_reader(file_contents.as_bytes())
        {
            r => r,
        };
        let headers = match reader.headers() {
            Ok(h) => h.clone(),
            Err(e) => {
                self.csv_import_error = format!("CSV headers: {}", e);
                self.csv_import_pending = false;
                return;
            }
        };
        let lower: Vec<String> = headers
            .iter()
            .map(|s| s.to_lowercase().trim().to_string())
            .collect();
        let col = |name: &str| -> Option<usize> {
            let n = name.to_lowercase();
            lower
                .iter()
                .position(|h| h == &n || h.replace(' ', "_") == n || h.replace('_', " ") == n)
        };
        let idx_exchange = col("exchange").or_else(|| col("exchange_name"));
        let idx_date = col("date").or_else(|| col("purchase_date"));
        let idx_sats = col("btc amount")
            .or_else(|| col("sats"))
            .or_else(|| col("btc_amount_sats"))
            .or_else(|| col("amount"));
        let idx_price = col("price")
            .or_else(|| col("btc_price_usd"))
            .or_else(|| col("price_usd"));
        let idx_ref = col("reference")
            .or_else(|| col("reference_number"))
            .or_else(|| col("ref"));

        if idx_exchange.is_none() || idx_date.is_none() || idx_sats.is_none() || idx_price.is_none()
        {
            self.csv_import_error = "CSV must have columns: exchange, date, btc amount (or sats), price. Optional: reference.".to_string();
            self.csv_import_pending = false;
            return;
        }
        let idx_exchange = idx_exchange.unwrap();
        let idx_date = idx_date.unwrap();
        let idx_sats = idx_sats.unwrap();
        let idx_price = idx_price.unwrap();
        let idx_ref = idx_ref.unwrap_or(usize::MAX);

        let mut new_purchases: Vec<Purchase> = Vec::new();
        for (row_num, result) in reader.records().enumerate() {
            let record = match result {
                Ok(r) => r,
                Err(e) => {
                    self.csv_import_error = format!("CSV row {}: {}", row_num + 2, e);
                    self.csv_import_pending = false;
                    return;
                }
            };
            let exchange = record.get(idx_exchange).unwrap_or("").trim().to_string();
            let date = record.get(idx_date).unwrap_or("").trim().to_string();
            let sats_str = record.get(idx_sats).unwrap_or("").trim();
            let price_str = record.get(idx_price).unwrap_or("").trim();
            let reference = if idx_ref < record.len() {
                record.get(idx_ref).unwrap_or("").trim()
            } else {
                ""
            };
            if exchange.is_empty() || date.is_empty() {
                continue;
            }
            let sats: u64 = match sats_str.parse() {
                Ok(n) => n,
                Err(_) => {
                    self.csv_import_error =
                        format!("Row {}: invalid sats '{}'", row_num + 2, sats_str);
                    self.csv_import_pending = false;
                    return;
                }
            };
            let price: f64 = match price_str.parse() {
                Ok(n) => n,
                Err(_) => {
                    self.csv_import_error =
                        format!("Row {}: invalid price '{}'", row_num + 2, price_str);
                    self.csv_import_pending = false;
                    return;
                }
            };
            let reference = if reference.is_empty() {
                None
            } else {
                Some(reference.to_string())
            };
            let id = uuid::Uuid::new_v4().to_string();
            new_purchases.push(Purchase {
                id: id.clone(),
                exchange,
                purchase_date: date,
                btc_amount_sats: sats,
                btc_price_usd: price,
                reference_number: reference,
                group_id: None,
            });
        }

        if new_purchases.is_empty() {
            self.csv_import_error = "No valid rows (need exchange and date per row)".to_string();
            self.csv_import_pending = false;
            return;
        }

        let url = self.relay_url.clone();
        let events = match self.rt.block_on(fetch_app_data_events(&keys, &url, RelayConnectOptions::default())) {
            Ok(ev) => ev,
            Err(e) => {
                self.csv_import_error = format!("Fetch: {}", e);
                self.csv_import_pending = false;
                return;
            }
        };
        let mut purchases = match fetch_purchases_from_events(&events, &keys) {
            Ok(p) => p,
            Err(_) => vec![],
        };
        purchases.append(&mut new_purchases);
        match self.save_purchases_to_relay(&purchases) {
            Ok(()) => {
                self.csv_import_path.clear();
                self.csv_import_error.clear();
                self.fetch_purchases();
            }
            Err(e) => self.csv_import_error = e,
        }
        self.csv_import_pending = false;
    }

    /// Assign selected unassigned purchases: create a new UTXO with address, label, auto amount, wallet; update purchases and groups on relay.
    fn assign_submit(&mut self) {
        let keys = match &self.keys {
            Some(k) => k.clone(),
            None => return,
        };
        let url = self.relay_url.clone();
        if self.selected_unassigned_purchase_ids.is_empty() {
            self.assign_error = "Select at least one purchase".to_string();
            return;
        }
        if self.assign_wallet_id.is_empty() {
            self.assign_error = "Select a wallet".to_string();
            return;
        }
        let utxo_amount_sats: u64 = match self.assign_utxo_amount.trim().parse() {
            Ok(n) => n,
            Err(_) => {
                self.assign_error = "Enter a valid UTXO amount (sats)".to_string();
                return;
            }
        };
        let selected_ids: Vec<String> = self
            .selected_unassigned_purchase_ids
            .iter()
            .cloned()
            .collect();
        let group_id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();

        // Volume-weighted average cost basis (USD per BTC) for tax decisions: total USD spent / total sats * 100M
        let total_usd_spent: f64 = self
            .purchases
            .iter()
            .filter(|p| selected_ids.contains(&p.id))
            .map(|p| p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0))
            .sum();
        let total_purchase_sats: u64 = self
            .purchases
            .iter()
            .filter(|p| selected_ids.contains(&p.id))
            .map(|p| p.btc_amount_sats)
            .sum();
        let cost_basis_usd: f64 = if total_purchase_sats > 0 {
            total_usd_spent / (total_purchase_sats as f64) * 100_000_000.0
        } else {
            0.0
        };
        let fees_sats = total_purchase_sats.saturating_sub(utxo_amount_sats);

        // Update purchases: set group_id for selected
        for p in &mut self.purchases {
            if self.selected_unassigned_purchase_ids.contains(&p.id) {
                p.group_id = Some(group_id.clone());
            }
        }

        // Create new UTXO (pending until real txid/vout known)
        let utxo_id = format!("pending#{}", uuid::Uuid::new_v4());
        let address = self.assign_address.trim();
        let address = if address.is_empty() {
            None
        } else {
            Some(address.to_string())
        };
        let label = self.assign_label.trim();
        let label = if label.is_empty() {
            None
        } else {
            Some(label.to_string())
        };
        let received_at = self.assign_received_at.trim();
        let received_at = if received_at.is_empty() {
            None
        } else {
            Some(received_at.to_string())
        };
        let fund_id = if self.assign_fund_id.is_empty() {
            None
        } else {
            Some(self.assign_fund_id.clone())
        };
        self.utxos.push(Utxo {
            id: utxo_id.clone(),
            txid: "pending".to_string(),
            vout: 0,
            amount_sats: utxo_amount_sats,
            label,
            block_height: None,
            derivation_hint: None,
            wallet_id: Some(self.assign_wallet_id.clone()),
            address,
            cost_basis_usd: Some(cost_basis_usd),
            fees_sats: Some(fees_sats),
            group_id: Some(group_id.clone()),
            received_at,
            fund_id,
        });

        // Add new group
        self.purchase_groups.push(PurchaseGroup {
            id: group_id.clone(),
            name: "Assigned".to_string(),
            purchase_ids: selected_ids.clone(),
            created_at: Some(now.clone()),
        });

        let events = match self.rt.block_on(fetch_app_data_events(&keys, &url, RelayConnectOptions::default())) {
            Ok(ev) => ev,
            Err(e) => {
                self.assign_error = format!("Fetch: {}", e);
                return;
            }
        };
        let (purchase_events, to_delete) =
            match save_purchases_plan(&keys, &events, &self.purchases) {
                Ok(x) => x,
                Err(e) => {
                    self.assign_error = format!("Purchases: {}", e);
                    return;
                }
            };
        for ev in &purchase_events {
            if let Err(e) = self.rt.block_on(send_event(&keys, &url, ev, RelayConnectOptions::default())) {
                self.assign_error = format!("Send purchases: {}", e);
                return;
            }
        }
        for id in &to_delete {
            let _ = self.rt.block_on(send_deletion_event(&keys, &url, id, RelayConnectOptions::default()));
        }

        let payload_utxos = UtxoListPayload {
            v: 2,
            updated_at: now.clone(),
            utxos: self.utxos.clone(),
        };
        let payload_groups = PurchaseGroupListPayload {
            v: 1,
            updated_at: now.clone(),
            groups: self.purchase_groups.clone(),
        };
        let c2 = match encrypt_to_self(&keys, &payload_utxos) {
            Ok(c) => c,
            Err(e) => {
                self.assign_error = format!("Encrypt utxos: {}", e);
                return;
            }
        };
        let e2 = match EventBuilder::new(Kind::Custom(KIND_APP_DATA), &c2)
            .tag(Tag::identifier(D_TAG_UTXOS))
            .sign_with_keys(&keys)
        {
            Ok(ev) => ev,
            Err(e) => {
                self.assign_error = format!("Sign: {}", e);
                return;
            }
        };
        if let Err(e) = self.rt.block_on(send_event(&keys, &url, &e2, RelayConnectOptions::default())) {
            self.assign_error = format!("Send utxos: {}", e);
            return;
        }
        let c3 = match encrypt_to_self(&keys, &payload_groups) {
            Ok(c) => c,
            Err(e) => {
                self.assign_error = format!("Encrypt groups: {}", e);
                return;
            }
        };
        let e3 = match EventBuilder::new(Kind::Custom(KIND_APP_DATA), &c3)
            .tag(Tag::identifier(D_TAG_PURCHASE_GROUPS))
            .sign_with_keys(&keys)
        {
            Ok(ev) => ev,
            Err(e) => {
                self.assign_error = format!("Sign: {}", e);
                return;
            }
        };
        if let Err(e) = self.rt.block_on(send_event(&keys, &url, &e3, RelayConnectOptions::default())) {
            self.assign_error = format!("Send groups: {}", e);
            return;
        }

        self.selected_unassigned_purchase_ids.clear();
        self.assign_address.clear();
        self.assign_label.clear();
        self.assign_utxo_amount.clear();
        self.assign_received_at.clear();
        self.assign_wallet_id.clear();
        self.assign_fund_id.clear();
        self.assign_error.clear();
        self.assign_modal_open = false;
    }
}

impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        while let Ok(price) = self.btc_price_rx.try_recv() {
            self.btc_price_display = Some(price);
            ctx.request_repaint();
        }

        // Auto-load purchases, wallets, and UTXOs when Main is first shown (so Purchases tab can show wallet)
        if matches!(&self.screen, Screen::Main) && !self.purchases_loaded {
            self.purchases_loaded = true;
            self.fetch_purchases();
            self.fetch_wallets();
            self.fetch_utxos();
        }
        // Auto-load wallets, UTXOs, funds, and purchase groups when Summary, Spends, or UTXO tab is first shown
        if matches!(&self.screen, Screen::Main)
            && (self.selected_tab == MainTab::Summary
                || self.selected_tab == MainTab::Spends
                || self.selected_tab == MainTab::UTXO)
        {
            if !self.wallets_loaded {
                self.fetch_wallets();
            }
            if !self.funds_loaded {
                self.fetch_funds();
            }
            if !self.utxos_loaded {
                self.fetch_utxos();
            }
            if !self.purchase_groups_loaded {
                self.fetch_purchase_groups();
            }
        }
        // Auto-load spends when Spends tab is first shown
        if matches!(&self.screen, Screen::Main) && self.selected_tab == MainTab::Spends {
            if !self.spends_loaded {
                self.fetch_spends();
            }
        }

        if matches!(&self.screen, Screen::Main) {
            egui::TopBottomPanel::top("menu_bar").show(ctx, |ui| {
                ui.horizontal(|ui| {
                    // Tabs: Summary | Purchases | UTXO
                    if ui
                        .selectable_label(self.selected_tab == MainTab::Summary, "Summary")
                        .clicked()
                    {
                        self.selected_tab = MainTab::Summary;
                    }
                    if ui
                        .selectable_label(self.selected_tab == MainTab::Purchases, "Purchases")
                        .clicked()
                    {
                        self.selected_tab = MainTab::Purchases;
                    }
                    if ui
                        .selectable_label(self.selected_tab == MainTab::Spends, "Spends")
                        .clicked()
                    {
                        self.selected_tab = MainTab::Spends;
                    }
                    if ui
                        .selectable_label(self.selected_tab == MainTab::UTXO, "UTXO")
                        .clicked()
                    {
                        self.selected_tab = MainTab::UTXO;
                    }
                    ui.separator();
                    if ui.button("Tax calculator").clicked() {
                        self.show_calculator_window = true;
                        self.calc_result = None;
                        if self.calc_fund_id.is_none() {
                            self.calc_fund_id = self.funds.first().map(|f| f.id.clone());
                        }
                        if self.calc_price_usd_str.is_empty() {
                            if let Some(p) = self.btc_price_display {
                                self.calc_price_usd_str = format_usd(p);
                            }
                        }
                        if !self.funds_loaded {
                            self.fetch_funds();
                        }
                        if !self.utxos_loaded {
                            self.fetch_utxos();
                        }
                        if !self.purchase_groups_loaded {
                            self.fetch_purchase_groups();
                        }
                        if !self.spends_loaded {
                            self.fetch_spends();
                        }
                    }
                    egui::menu::bar(ui, |ui| {
                        ui.menu_button("Settings", |ui| {
                            if ui.button("Relay settings").clicked() {
                                self.show_relay_settings = true;
                                self.reload_relay_list();
                                self.relay_statuses = self
                                    .relay_urls
                                    .iter()
                                    .cloned()
                                    .map(|u| (u, RelayStatus::Unknown))
                                    .collect();
                                ui.close_menu();
                            }
                            if ui.button("Wallet config").clicked() {
                                self.show_wallet_config = true;
                                self.wallet_config_error.clear();
                                if !self.wallets_loaded {
                                    self.fetch_wallets();
                                }
                                ui.close_menu();
                            }
                            if ui.button("Fund config").clicked() {
                                self.show_fund_config = true;
                                self.fund_config_error.clear();
                                if !self.funds_loaded {
                                    self.fetch_funds();
                                }
                                ui.close_menu();
                            }
                            if ui.button("Log out").clicked() {
                                let _ = credentials::logout_credentials();
                                self.keys = None;
                                self.relay_url.clear();
                                self.relay_urls.clear();
                                self.relay_statuses.clear();
                                self.show_relay_settings = false;
                                self.show_wallet_config = false;
                                self.show_fund_config = false;
                                self.purchases_loaded = false;
                                self.wallets_loaded = false;
                                self.funds_loaded = false;
                                self.spends_loaded = false;
                                self.utxos_loaded = false;
                                self.purchase_groups_loaded = false;
                                self.screen = Screen::Login;
                                self.nsec_input.clear();
                                self.generated_nsec.clear();
                                self.generated_npub.clear();
                                self.generated_saved_confirmed = false;
                                self.purchases.clear();
                                self.wallets.clear();
                                self.funds.clear();
                                self.spends.clear();
                                self.utxos.clear();
                                self.purchase_groups.clear();
                                self.selected_unassigned_purchase_ids.clear();
                                self.assign_modal_open = false;
                                ui.close_menu();
                            }
                        });
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        // UTXO tab: two separate dropdowns — Wallet and Fund (wallet and fund are different things)
                        if self.selected_tab == MainTab::UTXO {
                            // Fund dropdown: All + all funds from relay, plus any fund_id assigned on a UTXO (so assigned fund always shows)
                            let fund_ids_from_utxos: HashSet<String> = self
                                .utxos
                                .iter()
                                .filter_map(|u| u.fund_id.clone())
                                .collect();
                            let fund_options: Vec<(String, String)> = self
                                .funds
                                .iter()
                                .map(|f| (f.id.clone(), f.name.clone()))
                                .chain(
                                    fund_ids_from_utxos
                                        .into_iter()
                                        .filter(|id| !self.funds.iter().any(|f| &f.id == id))
                                        .map(|id| (id.clone(), format!("Fund: {}", id))),
                                )
                                .collect();
                            let current_fund = self
                                .selected_utxo_fund_id
                                .as_ref()
                                .map(|id| {
                                    fund_options
                                        .iter()
                                        .find(|(fid, _)| fid == id)
                                        .map(|(_, name)| name.clone())
                                        .unwrap_or_else(|| id.clone())
                                })
                                .unwrap_or_else(|| "All".to_string());
                            egui::ComboBox::from_id_salt("utxo_fund_filter")
                                .selected_text(&current_fund)
                                .show_ui(ui, |ui| {
                                    if ui
                                        .selectable_label(
                                            self.selected_utxo_fund_id.is_none(),
                                            "All",
                                        )
                                        .clicked()
                                    {
                                        self.selected_utxo_fund_id = None;
                                        ui.close_menu();
                                    }
                                    for (fid, name) in &fund_options {
                                        let selected =
                                            self.selected_utxo_fund_id.as_ref() == Some(fid);
                                        if ui.selectable_label(selected, name).clicked() {
                                            self.selected_utxo_fund_id = Some(fid.clone());
                                            ui.close_menu();
                                        }
                                    }
                                });
                            ui.add_space(8.0);
                            // Wallet dropdown: All | wallet names
                            let current_wallet = self
                                .selected_wallet_id
                                .as_ref()
                                .map(|id| {
                                    self.wallets
                                        .iter()
                                        .find(|w| w.id == *id)
                                        .map(|w| w.name.as_str())
                                        .unwrap_or("?")
                                })
                                .unwrap_or("All");
                            egui::ComboBox::from_id_salt("utxo_wallet_filter")
                                .selected_text(current_wallet)
                                .show_ui(ui, |ui| {
                                    if ui
                                        .selectable_label(self.selected_wallet_id.is_none(), "All")
                                        .clicked()
                                    {
                                        self.selected_wallet_id = None;
                                        ui.close_menu();
                                    }
                                    for w in &self.wallets {
                                        let selected =
                                            self.selected_wallet_id.as_ref() == Some(&w.id);
                                        if ui.selectable_label(selected, &w.name).clicked() {
                                            self.selected_wallet_id = Some(w.id.clone());
                                            ui.close_menu();
                                        }
                                    }
                                });
                            ui.add_space(8.0);
                        }
                        let price_text = self
                            .btc_price_display
                            .map(|p| format!("BTC {}", format_usd(p)))
                            .unwrap_or_else(|| "BTC —".to_string());
                        ui.colored_label(ACCENT, price_text);
                    });
                });
            });
        }

        if self.show_relay_settings {
            let mut open = true;
            egui::Window::new("Relay settings")
                .open(&mut open)
                .collapsible(false)
                .resizable(true)
                .default_width(480.0)
                .show(ctx, |ui| {
                    ui.add_space(4.0);
                    ui.label(
                        "Relay list is stored locally on this device (not on the relay). \
                         All data sent to relays is encrypted with NIP-44 (encrypt-to-self). \
                         Only add relays that use the wss:// prefix so that data is also encrypted \
                         in transit when fetched from the relay. ws:// connections are not allowed.",
                    );
                    ui.add_space(8.0);
                    ui.separator();
                    ui.add_space(6.0);
                    ui.label("Your relays:");
                    ui.add_space(4.0);
                    for (url, status) in &self.relay_statuses {
                        ui.horizontal(|ui| {
                            let (color, label) = match status {
                                RelayStatus::Unknown => (egui::Color32::YELLOW, "●"),
                                RelayStatus::Checking => (egui::Color32::YELLOW, "…"),
                                RelayStatus::Ok => (egui::Color32::GREEN, "●"),
                                RelayStatus::Failed => (egui::Color32::RED, "●"),
                            };
                            ui.colored_label(color, label);
                            ui.label(url);
                        });
                    }
                    if self.relay_urls.is_empty() {
                        ui.weak("No relays saved. Add one below or set one in Relay setup after login.");
                    }
                    ui.add_space(8.0);
                    if ui.button("Refresh status").clicked() {
                        self.refresh_all_relay_statuses();
                    }
                    ui.add_space(8.0);
                    ui.separator();
                    ui.add_space(6.0);
                    ui.label("Add relay (wss:// only):");
                    ui.horizontal(|ui| {
                        ui.add(
                            egui::TextEdit::singleline(&mut self.relay_settings_add_input)
                                .hint_text("wss://..."),
                        );
                        if ui.button("Add").clicked() {
                            let url = self.relay_settings_add_input.trim().to_string();
                            self.relay_settings_add_error.clear();
                            if !is_safe_relay_url(&url) {
                                self.relay_settings_add_error =
                                    "URL must start with wss://. ws:// is not allowed for security.".to_string();
                            } else if self.relay_urls.contains(&url) {
                                self.relay_settings_add_error = "Relay already in list.".to_string();
                            } else {
                                let mut list = self.relay_urls.clone();
                                list.push(url.clone());
                                if let Err(e) = write_relays(&list) {
                                    self.relay_settings_add_error = format!("Save failed: {}", e);
                                } else {
                                    self.relay_urls = list;
                                    self.relay_statuses.push((url, RelayStatus::Unknown));
                                    self.relay_settings_add_input.clear();
                                }
                            }
                        }
                    });
                    if !self.relay_settings_add_error.is_empty() {
                        ui.colored_label(egui::Color32::RED, &self.relay_settings_add_error);
                    }
                });
            if !open {
                self.show_relay_settings = false;
            }
        }

        let wallet_config_add_clicked = RefCell::new(false);
        if self.show_wallet_config {
            let wallet_config_add_name = &mut self.wallet_config_add_name;
            let wallet_config_error = &mut self.wallet_config_error;
            let wallets = self.wallets.clone();
            egui::Window::new("Wallet config")
                .open(&mut self.show_wallet_config)
                .collapsible(false)
                .resizable(true)
                .default_width(360.0)
                .show(ctx, |ui| {
                    ui.label("Wallets appear in the UTXO tab dropdown. Add a wallet below.");
                    ui.add_space(8.0);
                    ui.label("Current wallets:");
                    for w in &wallets {
                        ui.horizontal(|ui| {
                            ui.label(&w.name);
                        });
                    }
                    if wallets.is_empty() {
                        ui.weak("No wallets yet.");
                    }
                    ui.add_space(8.0);
                    ui.separator();
                    ui.add_space(6.0);
                    ui.label("Add wallet:");
                    ui.horizontal(|ui| {
                        ui.add(
                            egui::TextEdit::singleline(wallet_config_add_name)
                                .hint_text("Wallet name"),
                        );
                        if ui.button("Add").clicked() {
                            *wallet_config_add_clicked.borrow_mut() = true;
                        }
                    });
                    if !wallet_config_error.is_empty() {
                        ui.colored_label(Color32::RED, wallet_config_error);
                    }
                });
        }
        if *wallet_config_add_clicked.borrow() {
            self.add_wallet_submit();
        }

        let fund_config_add_clicked = RefCell::new(false);
        if self.show_fund_config {
            let fund_config_add_name = &mut self.fund_config_add_name;
            let fund_config_error = &mut self.fund_config_error;
            let funds = self.funds.clone();
            egui::Window::new("Fund config")
                .open(&mut self.show_fund_config)
                .collapsible(false)
                .resizable(true)
                .default_width(360.0)
                .show(ctx, |ui| {
                    ui.label("Funds let you group UTXOs (e.g. Emergency Fund, House Fund). Assign a fund on the UTXO page; filter Summary by fund.");
                    ui.add_space(8.0);
                    ui.label("Current funds:");
                    for f in &funds {
                        ui.horizontal(|ui| {
                            ui.label(&f.name);
                        });
                    }
                    if funds.is_empty() {
                        ui.weak("No funds yet.");
                    }
                    ui.add_space(8.0);
                    ui.separator();
                    ui.add_space(6.0);
                    ui.label("Add fund:");
                    ui.horizontal(|ui| {
                        ui.add(
                            egui::TextEdit::singleline(fund_config_add_name).hint_text("Fund name"),
                        );
                        if ui.button("Add").clicked() {
                            *fund_config_add_clicked.borrow_mut() = true;
                        }
                    });
                    if !fund_config_error.is_empty() {
                        ui.colored_label(Color32::RED, fund_config_error);
                    }
                });
        }
        if *fund_config_add_clicked.borrow() {
            self.add_fund_submit();
        }

        let assign_confirm_pending = RefCell::new(false);
        let assign_cancel_pending = RefCell::new(false);
        let assign_total_sats: u64 = self
            .purchases
            .iter()
            .filter(|p| self.selected_unassigned_purchase_ids.contains(&p.id))
            .map(|p| p.btc_amount_sats)
            .sum();
        if self.assign_modal_open {
            let assign_address = &mut self.assign_address;
            let assign_label = &mut self.assign_label;
            let assign_utxo_amount = &mut self.assign_utxo_amount;
            let assign_received_at = &mut self.assign_received_at;
            let assign_wallet_id = &mut self.assign_wallet_id;
            let assign_fund_id = &mut self.assign_fund_id;
            let assign_error = &mut self.assign_error;
            let wallets: Vec<Wallet> = self.wallets.clone();
            let funds: Vec<Fund> = self.funds.clone();
            let total_sats = assign_total_sats;
            egui::Window::new("Assign purchases to new UTXO")
                .open(&mut self.assign_modal_open)
                .collapsible(false)
                .resizable(false)
                .default_width(380.0)
                .show(ctx, |ui| {
                    ui.label("Enter the amount that arrived in your wallet (after fees), address, label, and wallet. Fees are calculated from the difference.");
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        ui.label("Total from selected purchases:");
                        let s: String = total_sats.to_string().as_bytes().rchunks(3).rev().map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join(",");
                        ui.monospace(format!("{} sats", s));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Amount received in wallet (sats):");
                        ui.add(
                            egui::TextEdit::singleline(assign_utxo_amount).hint_text("exact UTXO amount"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Address:");
                        ui.add(
                            egui::TextEdit::singleline(assign_address).hint_text("bc1q..."),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Label / descriptor:");
                        ui.add(
                            egui::TextEdit::singleline(assign_label).hint_text("optional"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Date UTXO created/received:");
                        ui.add(
                            egui::TextEdit::singleline(assign_received_at).hint_text("YYYY-MM-DD"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Wallet:");
                        let current_wallet = if assign_wallet_id.is_empty() {
                            "Select…".to_string()
                        } else {
                            wallets
                                .iter()
                                .find(|w| w.id == *assign_wallet_id)
                                .map(|w| w.name.clone())
                                .unwrap_or_else(|| assign_wallet_id.clone())
                        };
                        egui::ComboBox::from_id_salt("assign_wallet")
                            .selected_text(&current_wallet)
                            .show_ui(ui, |ui| {
                                for w in wallets {
                                    if ui.selectable_label(*assign_wallet_id == w.id, &w.name).clicked() {
                                        *assign_wallet_id = w.id.clone();
                                        ui.close_menu();
                                    }
                                }
                            });
                    });
                    ui.horizontal(|ui| {
                        ui.label("Fund:");
                        let current_fund = if assign_fund_id.is_empty() {
                            "None".to_string()
                        } else {
                            funds
                                .iter()
                                .find(|f| f.id == *assign_fund_id)
                                .map(|f| f.name.clone())
                                .unwrap_or_else(|| assign_fund_id.clone())
                        };
                        egui::ComboBox::from_id_salt("assign_fund")
                            .selected_text(&current_fund)
                            .show_ui(ui, |ui| {
                                if ui.selectable_label(assign_fund_id.is_empty(), "None").clicked() {
                                    *assign_fund_id = String::new();
                                    ui.close_menu();
                                }
                                for f in funds {
                                    if ui.selectable_label(*assign_fund_id == f.id, &f.name).clicked() {
                                        *assign_fund_id = f.id.clone();
                                        ui.close_menu();
                                    }
                                }
                            });
                    });
                    if !assign_error.is_empty() {
                        ui.colored_label(Color32::RED, assign_error);
                    }
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        if ui.button("Confirm").clicked() {
                            *assign_confirm_pending.borrow_mut() = true;
                        }
                        if ui.button("Cancel").clicked() {
                            *assign_cancel_pending.borrow_mut() = true;
                        }
                    });
                });
            if *assign_cancel_pending.borrow() {
                self.assign_modal_open = false;
                self.assign_error.clear();
            }
        }
        if *assign_confirm_pending.borrow() {
            self.assign_submit();
        }

        let add_spend_confirm_pending = RefCell::new(false);
        let add_spend_cancel_pending = RefCell::new(false);
        if self.add_spend_modal_open {
            let available_utxos: Vec<&Utxo> = self
                .utxos
                .iter()
                .filter(|u| utxo_selectable_for_new_spend(u, &self.spends))
                .collect();
            let total_sats_sel: u64 = self
                .utxos
                .iter()
                .filter(|u| self.add_spend_selected_utxo_ids.contains(&u.id))
                .map(|u| {
                    if self.add_spend_partial_mode.contains(&u.id) {
                        self.add_spend_partial_sats_str
                            .get(&u.id)
                            .and_then(|s| s.trim().parse::<u64>().ok())
                            .unwrap_or(0)
                    } else {
                        u.amount_sats
                    }
                })
                .sum();
            egui::Window::new("Add spend")
                .open(&mut self.add_spend_modal_open)
                .collapsible(false)
                .resizable(false)
                .default_width(440.0)
                .show(ctx, |ui| {
                    ui.label("Select UTXOs and how many sats you sold (entire UTXO vs partial). Remaining sats stay on the same row.");
                    if available_utxos.is_empty() {
                        ui.weak("No spendable UTXOs (add UTXOs on the UTXO tab, or fix legacy data if needed).");
                    } else {
                        egui::ScrollArea::vertical().max_height(260.0).show(ui, |ui| {
                            for u in &available_utxos {
                                let mut checked = self.add_spend_selected_utxo_ids.contains(&u.id);
                                let label = format!(
                                    "{} — {} sats",
                                    &u.id[..u.id.len().min(24)],
                                    format_int_comma(u.amount_sats)
                                );
                                if ui.checkbox(&mut checked, label).changed() {
                                    if checked {
                                        self.add_spend_selected_utxo_ids.insert(u.id.clone());
                                    } else {
                                        self.add_spend_selected_utxo_ids.remove(&u.id);
                                        self.add_spend_partial_mode.remove(&u.id);
                                        self.add_spend_partial_sats_str.remove(&u.id);
                                    }
                                }
                                if self.add_spend_selected_utxo_ids.contains(&u.id) {
                                    ui.indent(&u.id, |ui| {
                                        let mut entire = !self.add_spend_partial_mode.contains(&u.id);
                                        if ui.checkbox(&mut entire, "Entire UTXO").changed() {
                                            if entire {
                                                self.add_spend_partial_mode.remove(&u.id);
                                                self.add_spend_partial_sats_str.remove(&u.id);
                                            } else {
                                                self.add_spend_partial_mode.insert(u.id.clone());
                                            }
                                        }
                                        if self.add_spend_partial_mode.contains(&u.id) {
                                            ui.horizontal(|ui| {
                                                ui.label("Sats sold:");
                                                let edit = self
                                                    .add_spend_partial_sats_str
                                                    .entry(u.id.clone())
                                                    .or_default();
                                                ui.add(egui::TextEdit::singleline(edit).hint_text("0"));
                                            });
                                        }
                                    });
                                }
                            }
                        });
                    }
                    ui.label(format!("Total disposed: {} sats", format_int_comma(total_sats_sel)));
                    ui.horizontal(|ui| {
                        ui.label("Sell price (USD per BTC):");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.add_spend_sell_price_usd).hint_text("0"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Selling fees (USD, optional):");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.add_spend_sale_fees_usd).hint_text("0"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Vendor/Exchange:");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.add_spend_exchange_vendor)
                                .hint_text("e.g. Coinbase"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Reference (optional):");
                        ui.add(egui::TextEdit::singleline(&mut self.add_spend_reference).hint_text(""));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Spend date:");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.add_spend_date).hint_text("YYYY-MM-DD"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Note (optional):");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.add_spend_memo).hint_text("Memo"),
                        );
                    });
                    if !self.add_spend_error.is_empty() {
                        ui.colored_label(Color32::RED, &self.add_spend_error);
                    }
                    ui.horizontal(|ui| {
                        if ui.button("Confirm").clicked() {
                            *add_spend_confirm_pending.borrow_mut() = true;
                        }
                        if ui.button("Cancel").clicked() {
                            *add_spend_cancel_pending.borrow_mut() = true;
                        }
                    });
                });
            if *add_spend_cancel_pending.borrow() {
                self.add_spend_modal_open = false;
                self.add_spend_error.clear();
                self.add_spend_partial_mode.clear();
                self.add_spend_partial_sats_str.clear();
                self.add_spend_memo.clear();
            }
        }
        if *add_spend_confirm_pending.borrow() {
            self.add_spend_submit();
        }

        let edit_spend_save_clicked = RefCell::new(false);
        let edit_spend_cancel_clicked = RefCell::new(false);
        let mut edit_spend_open = self.edit_spend_id.is_some();
        if edit_spend_open {
            let p = &mut self.edit_spend_sell_price_usd;
            let fees = &mut self.edit_spend_sale_fees_usd;
            let vendor = &mut self.edit_spend_exchange_vendor;
            let r = &mut self.edit_spend_reference;
            let date = &mut self.edit_spend_date;
            let memo = &mut self.edit_spend_memo;
            let err = &mut self.edit_spend_error;
            egui::Window::new("Edit spend")
                .open(&mut edit_spend_open)
                .collapsible(false)
                .default_width(360.0)
                .show(ctx, |ui| {
                    ui.label("Edits price, fees, vendor, reference, date, and note only. UTXO amounts are unchanged.");
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        ui.label("Sell price (USD/BTC):");
                        ui.add(egui::TextEdit::singleline(p).hint_text("0"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Selling fees (USD):");
                        ui.add(egui::TextEdit::singleline(fees).hint_text("optional"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Vendor/Exchange:");
                        ui.add(egui::TextEdit::singleline(vendor).hint_text(""));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Reference:");
                        ui.add(egui::TextEdit::singleline(r).hint_text("optional"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Spend date:");
                        ui.add(egui::TextEdit::singleline(date).hint_text("YYYY-MM-DD"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Note:");
                        ui.add(egui::TextEdit::singleline(memo).hint_text("optional"));
                    });
                    if !err.is_empty() {
                        ui.colored_label(Color32::RED, err.as_str());
                    }
                    ui.horizontal(|ui| {
                        if ui.button("Save").clicked() {
                            *edit_spend_save_clicked.borrow_mut() = true;
                        }
                        if ui.button("Cancel").clicked() {
                            *edit_spend_cancel_clicked.borrow_mut() = true;
                        }
                    });
                });
        }
        if *edit_spend_cancel_clicked.borrow() {
            self.edit_spend_id = None;
        }
        if !edit_spend_open {
            self.edit_spend_id = None;
        }
        if *edit_spend_save_clicked.borrow() {
            self.save_edit_spend_submit();
        }

        let edit_purchase_save_clicked = RefCell::new(false);
        let edit_purchase_cancel_clicked = RefCell::new(false);
        let mut edit_purchase_open = self.edit_purchase_id.is_some();
        if edit_purchase_open {
            let ex = &mut self.edit_purchase_exchange;
            let date = &mut self.edit_purchase_date;
            let sats = &mut self.edit_purchase_sats;
            let price = &mut self.edit_purchase_price;
            let r = &mut self.edit_purchase_ref;
            let err = &mut self.edit_purchase_error;
            egui::Window::new("Edit purchase")
                .open(&mut edit_purchase_open)
                .collapsible(false)
                .default_width(320.0)
                .show(ctx, |ui| {
                    ui.horizontal(|ui| {
                        ui.label("Exchange:");
                        ui.add(egui::TextEdit::singleline(ex).hint_text(""));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Date:");
                        ui.add(egui::TextEdit::singleline(date).hint_text("YYYY-MM-DD"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Sats:");
                        ui.add(egui::TextEdit::singleline(sats).hint_text("0"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Price (USD):");
                        ui.add(egui::TextEdit::singleline(price).hint_text("0"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Reference:");
                        ui.add(egui::TextEdit::singleline(r).hint_text("optional"));
                    });
                    if !err.is_empty() {
                        ui.colored_label(Color32::RED, err);
                    }
                    ui.horizontal(|ui| {
                        if ui.button("Save").clicked() {
                            *edit_purchase_save_clicked.borrow_mut() = true;
                        }
                        if ui.button("Cancel").clicked() {
                            *edit_purchase_cancel_clicked.borrow_mut() = true;
                        }
                    });
                });
        }
        if *edit_purchase_cancel_clicked.borrow() {
            self.edit_purchase_id = None;
        }
        if !edit_purchase_open {
            self.edit_purchase_id = None;
        }
        if *edit_purchase_save_clicked.borrow() {
            self.save_edit_purchase_submit();
        }

        let delete_purchase_cancel = RefCell::new(false);
        if let Some(ref ids) = self.delete_confirm_purchase_ids {
            let mut open = true;
            let n = ids.len();
            let ids_clone = ids.clone();
            let title = if n == 1 {
                "Delete purchase?".to_string()
            } else {
                format!("Delete {} purchases?", n)
            };
            egui::Window::new(title)
                .open(&mut open)
                .collapsible(false)
                .resizable(false)
                .show(ctx, |ui| {
                    if n == 1 {
                        ui.label("This will remove the purchase from the list.");
                    } else {
                        ui.label("This will remove the selected purchases from the list.");
                    }
                    ui.horizontal(|ui| {
                        if ui.button("Delete").clicked() {
                            self.delete_purchases_submit(&ids_clone);
                        }
                        if ui.button("Cancel").clicked() {
                            *delete_purchase_cancel.borrow_mut() = true;
                        }
                    });
                });
            if !open || *delete_purchase_cancel.borrow() {
                self.delete_confirm_purchase_ids = None;
            }
        }

        let edit_utxo_save_clicked = RefCell::new(false);
        let edit_utxo_cancel_clicked = RefCell::new(false);
        let mut edit_utxo_open = self.edit_utxo_id.is_some();
        if edit_utxo_open {
            let addr = &mut self.edit_utxo_address;
            let label = &mut self.edit_utxo_label;
            let amt = &mut self.edit_utxo_amount;
            let received_at = &mut self.edit_utxo_received_at;
            let wid = &mut self.edit_utxo_wallet_id;
            let fid = &mut self.edit_utxo_fund_id;
            let err = &mut self.edit_utxo_error;
            let wallets = self.wallets.clone();
            let funds = self.funds.clone();
            egui::Window::new("Edit UTXO")
                .open(&mut edit_utxo_open)
                .collapsible(false)
                .default_width(320.0)
                .show(ctx, |ui| {
                    ui.horizontal(|ui| {
                        ui.label("Address:");
                        ui.add(egui::TextEdit::singleline(addr).hint_text("bc1q..."));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Label:");
                        ui.add(egui::TextEdit::singleline(label).hint_text(""));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Amount (sats):");
                        ui.add(egui::TextEdit::singleline(amt).hint_text("0"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Date created:");
                        ui.add(egui::TextEdit::singleline(received_at).hint_text("YYYY-MM-DD"));
                    });
                    ui.horizontal(|ui| {
                        ui.label("Wallet:");
                        let cur = if wid.is_empty() {
                            "None".to_string()
                        } else {
                            wallets
                                .iter()
                                .find(|w| w.id == *wid)
                                .map(|w| w.name.clone())
                                .unwrap_or_else(|| wid.clone())
                        };
                        egui::ComboBox::from_id_salt("edit_utxo_wallet")
                            .selected_text(&cur)
                            .show_ui(ui, |ui| {
                                if ui.selectable_label(wid.is_empty(), "None").clicked() {
                                    *wid = String::new();
                                    ui.close_menu();
                                }
                                for w in &wallets {
                                    if ui.selectable_label(*wid == w.id, &w.name).clicked() {
                                        *wid = w.id.clone();
                                        ui.close_menu();
                                    }
                                }
                            });
                    });
                    ui.horizontal(|ui| {
                        ui.label("Fund:");
                        let cur_fund = if fid.is_empty() {
                            "None".to_string()
                        } else {
                            funds
                                .iter()
                                .find(|f| f.id == *fid)
                                .map(|f| f.name.clone())
                                .unwrap_or_else(|| fid.clone())
                        };
                        egui::ComboBox::from_id_salt("edit_utxo_fund")
                            .selected_text(&cur_fund)
                            .show_ui(ui, |ui| {
                                if ui.selectable_label(fid.is_empty(), "None").clicked() {
                                    *fid = String::new();
                                    ui.close_menu();
                                }
                                for f in &funds {
                                    if ui.selectable_label(*fid == f.id, &f.name).clicked() {
                                        *fid = f.id.clone();
                                        ui.close_menu();
                                    }
                                }
                            });
                    });
                    if !err.is_empty() {
                        ui.colored_label(Color32::RED, err);
                    }
                    ui.horizontal(|ui| {
                        if ui.button("Save").clicked() {
                            *edit_utxo_save_clicked.borrow_mut() = true;
                        }
                        if ui.button("Cancel").clicked() {
                            *edit_utxo_cancel_clicked.borrow_mut() = true;
                        }
                    });
                });
        }
        if *edit_utxo_cancel_clicked.borrow() || !edit_utxo_open {
            self.edit_utxo_id = None;
        }
        if *edit_utxo_save_clicked.borrow() {
            self.save_edit_utxo_submit();
        }

        let delete_utxo_cancel = RefCell::new(false);
        if let Some(ref id) = self.delete_confirm_utxo_id {
            let mut open = true;
            let id = id.clone();
            egui::Window::new("Delete UTXO?")
                .open(&mut open)
                .collapsible(false)
                .resizable(false)
                .show(ctx, |ui| {
                    ui.label("This will remove the UTXO and send a NIP-09 deletion event. Assigned purchases will be unassigned.");
                    ui.horizontal(|ui| {
                        if ui.button("Delete").clicked() {
                            self.delete_utxo_submit(&id);
                        }
                        if ui.button("Cancel").clicked() {
                            *delete_utxo_cancel.borrow_mut() = true;
                        }
                    });
                });
            if !open || *delete_utxo_cancel.borrow() {
                self.delete_confirm_utxo_id = None;
            }
        }

        let delete_spend_cancel = RefCell::new(false);
        if let Some(ref sid) = self.delete_confirm_spend_id {
            let mut open = true;
            let sid = sid.clone();
            egui::Window::new("Delete spend?")
                .open(&mut open)
                .collapsible(false)
                .resizable(false)
                .show(ctx, |ui| {
                    ui.label(
                        "This removes the spend and restores disposed sats to your UTXO list on the relay.",
                    );
                    ui.horizontal(|ui| {
                        if ui.button("Delete").clicked() {
                            self.delete_spend_submit(&sid);
                        }
                        if ui.button("Cancel").clicked() {
                            *delete_spend_cancel.borrow_mut() = true;
                        }
                    });
                });
            if !open || *delete_spend_cancel.borrow() {
                self.delete_confirm_spend_id = None;
            }
        }

        // Tax calculator window
        if self.show_calculator_window {
            let mut open = true;
            let funds = self.funds.clone();
            egui::Window::new("Tax Calculator")
                .open(&mut open)
                .default_width(440.0)
                .default_height(520.0)
                .show(ctx, |ui| {
                    egui::ScrollArea::vertical().show(ui, |ui| {
                        ui.label(egui::RichText::new("Purchase size").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                        ui.horizontal(|ui| {
                            if ui.radio(self.calc_purchase_size_large, "Large purchase (annual income used for brackets)").clicked() {
                                self.calc_purchase_size_large = true;
                            }
                        });
                        ui.horizontal(|ui| {
                            if ui.radio(!self.calc_purchase_size_large, "Small purchase").clicked() {
                                self.calc_purchase_size_large = false;
                            }
                        });
                        if self.calc_purchase_size_large {
                            ui.horizontal(|ui| {
                                ui.label("Annual income (USD):");
                                ui.add(egui::TextEdit::singleline(&mut self.calc_annual_income_str).hint_text("e.g. 120000"));
                            });
                        }
                        ui.add_space(8.0);
                        ui.label(egui::RichText::new("Funding source (fund)").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                        if funds.is_empty() {
                            ui.colored_label(Color32::RED, "No funds. Create a fund and assign UTXOs first.");
                        } else {
                            for f in &funds {
                                let selected = self.calc_fund_id.as_ref().map_or(false, |id| id == &f.id);
                                if ui.radio(selected, &f.name).clicked() {
                                    self.calc_fund_id = Some(f.id.clone());
                                    self.calc_result = None;
                                }
                            }
                        }
                        ui.add_space(8.0);
                        ui.label(egui::RichText::new("MD county (local tax)").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                        egui::ComboBox::from_id_salt("calc_county")
                            .selected_text(MD_COUNTIES[self.calc_county_index].0)
                            .show_ui(ui, |ui| {
                                for (i, (label, rate)) in MD_COUNTIES.iter().enumerate() {
                                    let text = if *rate == 0.0 { (*label).to_string() } else { format!("{} ({}%)", label, (*rate * 100.0) as i32) };
                                    if ui.selectable_label(self.calc_county_index == i, &text).clicked() {
                                        self.calc_county_index = i;
                                        ui.close_menu();
                                    }
                                }
                            });
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            ui.label("Amount to sell (sats):");
                            ui.add(egui::TextEdit::singleline(&mut self.calc_amount_sats_str).hint_text("e.g. 1000000"));
                            if let Some(ref fid) = self.calc_fund_id {
                                let max_sats: u64 = self
                                    .utxos
                                    .iter()
                                    .filter(|u| {
                                        u.fund_id.as_deref() == Some(fid.as_str())
                                            && u.amount_sats > 0
                                            && !is_legacy_full_spend_utxo(&u.id, &self.spends)
                                    })
                                    .map(|u| u.amount_sats)
                                    .sum();
                                if max_sats > 0 && ui.button("All").clicked() {
                                    self.calc_amount_sats_str = max_sats.to_string();
                                }
                            }
                        });
                        ui.horizontal(|ui| {
                            ui.label("Hypothetical BTC price (USD):");
                            ui.add(egui::TextEdit::singleline(&mut self.calc_price_usd_str).hint_text("e.g. 100000"));
                        });
                        if ui.button("Calculate").clicked() {
                            let fid = self.calc_fund_id.as_ref().or_else(|| funds.first().map(|f| &f.id)).map(String::clone);
                            let fund_name = fid.as_ref().and_then(|id| funds.iter().find(|f| &f.id == id).map(|f| f.name.clone())).unwrap_or_default();
                            if let Some(ref fid) = fid {
                                let sats = self.calc_amount_sats_str.replace(',', "").parse::<u64>().ok();
                                let price_str = self.calc_price_usd_str.replace(',', "");
                                let price = price_str.parse::<f64>().ok();
                                if let (Some(s), Some(p)) = (sats, price) {
                                    if s > 0 && p > 0.0 {
                                        let income = if self.calc_purchase_size_large {
                                            self.calc_annual_income_str.replace(',', "").parse::<f64>().unwrap_or(0.0).max(0.0)
                                        } else {
                                            0.0
                                        };
                                        let (selected, ltcg, stcg) = select_utxos_tax_optimal(
                                            fid,
                                            s,
                                            p,
                                            &self.utxos,
                                            &self.purchases,
                                            &self.spends,
                                        );
                                        let total_gain = ltcg + stcg;
                                        let taxable_ltcg = ltcg.max(0.0);
                                        let taxable_stcg = stcg.max(0.0);
                                        let taxable_gain = total_gain.max(0.0);

                                        let (federal_stcg_tax, federal_ltcg_tax, niit, md_tax);
                                        if self.calc_purchase_size_large {
                                            // Full bracket calculation with user-supplied income
                                            federal_stcg_tax = (tax_ordinary(income + taxable_stcg) - tax_ordinary(income)).max(0.0);
                                            federal_ltcg_tax = tax_ltcg_portion(income + taxable_stcg, taxable_ltcg);
                                            let magi = income + taxable_gain;
                                            let magi_over = (magi - NIIT_THRESHOLD_SINGLE).max(0.0);
                                            niit = if magi_over > 0.0 { NIIT_RATE * taxable_gain.min(magi_over) } else { 0.0 };
                                            md_tax = (tax_md(income + taxable_gain) - tax_md(income)).max(0.0);
                                        } else {
                                            // Flat conservative rates (no income needed)
                                            // 22% STCG (median ordinary bracket), 15% LTCG (most common rate)
                                            federal_stcg_tax = taxable_stcg * 0.22;
                                            federal_ltcg_tax = taxable_ltcg * 0.15;
                                            let magi_over = (taxable_gain - NIIT_THRESHOLD_SINGLE).max(0.0);
                                            niit = if magi_over > 0.0 { NIIT_RATE * taxable_gain.min(magi_over) } else { 0.0 };
                                            md_tax = tax_md(taxable_gain);
                                        }

                                        let county_rate = MD_COUNTIES[self.calc_county_index].1;
                                        let md_county_tax = taxable_gain * county_rate;
                                        let total_tax = federal_stcg_tax + federal_ltcg_tax + niit + md_tax + md_county_tax;
                                        let total_selected_sats: u64 = selected.iter().map(|r| r.used_sats).sum();
                                        let total_proceeds_usd: f64 = selected.iter().map(|r| r.used_sats as f64 * (p / 100_000_000.0)).sum();
                                        self.calc_result = Some(TaxCalcResult {
                                            selected,
                                            requested_sats: s,
                                            total_selected_sats,
                                            total_proceeds_usd,
                                            selected_fund_name: fund_name,
                                            ltcg_usd: ltcg,
                                            stcg_usd: stcg,
                                            federal_ltcg_tax,
                                            federal_stcg_tax,
                                            niit,
                                            md_tax,
                                            md_county_tax,
                                            county_label: MD_COUNTIES[self.calc_county_index].0.to_string(),
                                            total_tax,
                                        });
                                    }
                                }
                            }
                        }
                        if let Some(ref r) = self.calc_result {
                            ui.add_space(12.0);
                            ui.label(egui::RichText::new("Disclaimer: Tax rules and brackets change. This uses 2026 federal + MD as currently understood. Consult a tax professional.").size(11.0).color(ui.visuals().weak_text_color()));
                            ui.add_space(8.0);
                            egui::Frame::group(ui.style()).inner_margin(8.0).show(ui, |ui| {
                                ui.label(format!("Funding source: {}", r.selected_fund_name));
                                ui.add_space(4.0);
                                if r.total_selected_sats < r.requested_sats {
                                    ui.colored_label(Color32::RED, &format!("Insufficient unspent UTXOs in this fund. Only {} sats available ({} requested).", format_int_comma(r.total_selected_sats), format_int_comma(r.requested_sats)));
                                    ui.add_space(8.0);
                                }
                                ui.label(egui::RichText::new("Total sale (gross proceeds)").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                                ui.label(egui::RichText::new(format_usd(r.total_proceeds_usd)).size(16.0));
                                ui.add_space(12.0);
                                let total_gain = r.ltcg_usd + r.stcg_usd;
                                let eff = |tax: f64| -> String {
                                    if total_gain > 0.0 { format!(" ({}%)", (tax / total_gain * 100.0) as i32) } else { String::new() }
                                };
                                ui.label(egui::RichText::new("Tax breakdown").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                                ui.label(format!("Federal (LTCG){}: {}", eff(r.federal_ltcg_tax), format_usd(r.federal_ltcg_tax)));
                                ui.label(format!("Federal (STCG){}: {}", eff(r.federal_stcg_tax), format_usd(r.federal_stcg_tax)));
                                if r.niit > 0.0 {
                                    ui.label(format!("Federal (NIIT 3.8%){}: {}", eff(r.niit), format_usd(r.niit)));
                                }
                                ui.label(format!("State (MD){}: {}", eff(r.md_tax), format_usd(r.md_tax)));
                                if r.md_county_tax > 0.0 {
                                    ui.label(format!("Local ({}){}: {}", r.county_label, eff(r.md_county_tax), format_usd(r.md_county_tax)));
                                }
                                ui.add_space(8.0);
                                ui.label(egui::RichText::new(format!("Total estimated tax: {}", format_usd(r.total_tax.abs()))).size(TAB_BODY_FONT_SIZE));
                                ui.add_space(12.0);
                                ui.label(egui::RichText::new("Net after taxes (spendable)").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                                let net = r.total_proceeds_usd - r.total_tax.abs();
                                ui.label(egui::RichText::new(format_usd(net)).size(16.0));
                                ui.label(egui::RichText::new("This is the amount you can spend without owing additional tax.").size(11.0).color(ui.visuals().weak_text_color()));
                                ui.add_space(12.0);
                                ui.label(egui::RichText::new("Selected UTXOs (tax-advantageous order)").color(ACCENT).size(TAB_BODY_FONT_SIZE));
                                for s in &r.selected {
                                    let term = if s.is_long_term { "LTCG" } else { "STCG" };
                                    ui.horizontal(|ui| {
                                        ui.label(format!("{} · {} sats · {}", s.label, format_int_comma(s.used_sats), term));
                                    });
                                    let gain_label = if s.gain_usd >= 0.0 { "Gain" } else { "Loss" };
                                    ui.horizontal(|ui| {
                                        ui.label(format!("Cost basis ($/BTC): {}", format_usd(s.cost_basis_per_btc_usd)));
                                        ui.label(format!("{}: {}", gain_label, format_usd(s.gain_usd.abs())));
                                    });
                                }
                                ui.add_space(8.0);
                                ui.label(format!("Total LTCG: {}", format_usd(r.ltcg_usd)));
                                ui.label(format!("Total STCG: {}", format_usd(r.stcg_usd)));
                            });
                        }
                    });
                });
            if !open {
                self.show_calculator_window = false;
            }
        }

        egui::CentralPanel::default().show(ctx, |ui| {
            match &self.screen {
                Screen::Login => {
                    ui.heading("Login");
                    ui.label("Secret key (nsec1... or hex). Not sent to any server except your relay.");
                    ui.add(
                        egui::TextEdit::singleline(&mut self.nsec_input)
                            .password(true)
                            .hint_text("nsec1..."),
                    );
                    if ui.button("Login").clicked() {
                        let nsec = self.nsec_input.trim();
                        if nsec.is_empty() {
                            return;
                        }
                        match Keys::parse(nsec) {
                            Ok(keys) => {
                                self.keys = Some(keys);
                                self.screen = Screen::RelaySetup {
                                    nsec: nsec.to_string(),
                                };
                                self.relay_input = self.relay_url.clone();
                                self.relay_status.clear();
                            }
                            Err(e) => {
                                self.relay_status = format!("Invalid key: {}", e);
                            }
                        }
                    }
                    ui.separator();
                    ui.label("Don't have a Nostr key? Create a private identity used only for NoMoXcel.");
                    if ui.button("Create new identity").clicked() {
                        let (keys, nsec, npub) = generate_identity_keys();
                        self.keys = Some(keys);
                        self.generated_nsec = nsec;
                        self.generated_npub = npub;
                        self.generated_saved_confirmed = false;
                        self.relay_status.clear();
                        self.screen = Screen::NewIdentity;
                    }
                    if !self.relay_status.is_empty() {
                        ui.colored_label(egui::Color32::RED, &self.relay_status);
                    }
                }
                Screen::NewIdentity => {
                    ui.heading("Your new identity");
                    ui.colored_label(
                        egui::Color32::YELLOW,
                        "Save your secret key now. If you lose it, your encrypted data cannot be recovered.",
                    );
                    ui.label("This key is generated locally and never sent anywhere until you connect to your relay.");
                    ui.add_space(8.0);
                    ui.label("Public key (npub):");
                    ui.horizontal(|ui| {
                        ui.add(egui::Label::new(&self.generated_npub).selectable(true));
                        if ui.button("Copy").clicked() {
                            ui.ctx().copy_text(self.generated_npub.clone());
                        }
                    });
                    ui.label("Secret key (nsec):");
                    ui.horizontal(|ui| {
                        ui.add(egui::Label::new(&self.generated_nsec).selectable(true));
                        if ui.button("Copy").clicked() {
                            ui.ctx().copy_text(self.generated_nsec.clone());
                        }
                    });
                    ui.add_space(8.0);
                    ui.checkbox(
                        &mut self.generated_saved_confirmed,
                        "I have saved my secret key in a secure place",
                    );
                    ui.horizontal(|ui| {
                        if ui.button("Back").clicked() {
                            self.keys = None;
                            self.nsec_input.clear();
                            self.generated_nsec.clear();
                            self.generated_npub.clear();
                            self.generated_saved_confirmed = false;
                            self.screen = Screen::Login;
                        }
                        ui.add_enabled_ui(self.generated_saved_confirmed, |ui| {
                            if ui.button("Continue to relay setup").clicked() {
                                let nsec = self.generated_nsec.clone();
                                self.screen = Screen::RelaySetup { nsec };
                                self.relay_input = self.relay_url.clone();
                                self.relay_status.clear();
                            }
                        });
                    });
                }
                Screen::RelaySetup { nsec } => {
                    ui.heading("Relay");
                    ui.label("Do not use public relays for sensitive data. Use a relay you control or trust.");
                    ui.label("Only wss:// URLs are accepted (encrypted connection). ws:// is not allowed for your data.");
                    ui.horizontal(|ui| {
                        ui.label("URL:");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.relay_input)
                                .hint_text("wss://..."),
                        );
                    });
                    if ui.button("Connect and save").clicked() {
                        let url = self.relay_input.trim();
                        if !is_safe_relay_url(url) {
                            self.relay_status = "URL must start with wss:// for encrypted connections. ws:// is not allowed.".to_string();
                        } else {
                            self.relay_status = "Connecting…".to_string();
                            ctx.request_repaint();
                            let keys = self.keys.clone().unwrap();
                            let url = url.to_string();
                            let connected = self.rt.block_on(async {
                                let client = nostr_sdk::Client::new(keys);
                                if client.add_relay(&url).await.is_err() {
                                    return Err("Add relay failed");
                                }
                                client.connect().await;
                                client.wait_for_connection(std::time::Duration::from_secs(15)).await;
                                client.shutdown().await;
                                Ok(())
                            });
                            match connected {
                                Ok(()) => {
                                    if !nsec.is_empty() {
                                        if let Err(e) = write_credentials(nsec, &url) {
                                            self.relay_status = format!("Save failed: {}", e);
                                            return;
                                        }
                                    }
                                    let _ = write_relays(&[url.clone()]);
                                    self.relay_urls = vec![url.clone()];
                                    self.relay_url = url;
                                    self.screen = Screen::Main;
                                    self.relay_status.clear();
                                    self.purchases_loaded = true;
                                    self.fetch_purchases();
                                }
                                Err(e) => self.relay_status = format!("Connect failed: {}", e),
                            }
                        }
                    }
                    if !self.relay_status.is_empty() {
                        ui.colored_label(egui::Color32::RED, &self.relay_status);
                    }
                }
                Screen::Main => {
                    match self.selected_tab {
                        MainTab::Purchases => {
                            let layout = egui::Layout::top_down(egui::Align::Center).with_cross_justify(true);
                            ui.with_layout(layout, |ui| {
                            // —— Add purchase (top) ——
                            ui.with_layout(egui::Layout::top_down(egui::Align::Center), |ui| {
                                ui.label(
                                    egui::RichText::new("Add Purchase")
                                        .color(ACCENT)
                                        .size(20.0)
                                        .underline(),
                                );
                            });
                            ui.add_space(4.0);
                            let form_label = |ui: &mut egui::Ui, t: &str| {
                                ui.label(egui::RichText::new(t).size(TAB_BODY_FONT_SIZE));
                            };
                            ui.horizontal(|ui| {
                                form_label(ui, "Exchange:");
                                ui.add(egui::TextEdit::singleline(&mut self.add_exchange).hint_text("e.g. Coinbase"));
                            });
                            ui.horizontal(|ui| {
                                form_label(ui, "Date:");
                                ui.add(egui::TextEdit::singleline(&mut self.add_date).hint_text("YYYY-MM-DD"));
                            });
                            ui.horizontal(|ui| {
                                form_label(ui, "Sats:");
                                ui.add(egui::TextEdit::singleline(&mut self.add_sats).hint_text("0"));
                            });
                            ui.horizontal(|ui| {
                                form_label(ui, "Price (USD):");
                                ui.add(egui::TextEdit::singleline(&mut self.add_price_usd).hint_text("0"));
                            });
                            ui.horizontal(|ui| {
                                form_label(ui, "Reference:");
                                ui.add(egui::TextEdit::singleline(&mut self.add_ref).hint_text("optional"));
                            });
                            if !self.add_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.add_error);
                            }
                            ui.horizontal(|ui| {
                                let add_btn = ui.add_enabled(
                                    !self.add_pending,
                                    egui::Button::new(if self.add_pending { "Adding…" } else { "Add" }),
                                );
                                if add_btn.clicked() {
                                    self.add_purchase_submit();
                                }
                            });

                            ui.add_space(12.0);
                            ui.separator();
                            ui.add_space(8.0);
                            // —— Import from CSV (Linux only) ——
                            ui.label(
                                egui::RichText::new("Import from CSV")
                                    .color(ACCENT)
                                    .size(TAB_BODY_FONT_SIZE)
                                    .underline(),
                            );
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                form_label(ui, "CSV path:");
                                ui.add(egui::TextEdit::singleline(&mut self.csv_import_path).hint_text("~/Documents/purchases.csv"));
                            });
                            ui.label(egui::RichText::new("Columns: exchange, date, btc amount (or sats), price, reference (optional). First row = headers. Large lists are stored in chunks automatically.").size(12.0).color(ui.visuals().weak_text_color()));
                            if !self.csv_import_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.csv_import_error);
                            }
                            ui.horizontal(|ui| {
                                let import_btn = ui.add_enabled(
                                    !self.csv_import_pending,
                                    egui::Button::new(if self.csv_import_pending { "Importing…" } else { "Import" }),
                                );
                                if import_btn.clicked() {
                                    self.csv_import_submit();
                                }
                            });

                            ui.add_space(12.0);
                            ui.separator();
                            ui.add_space(8.0);

                            // Purchases section: centered in window, with big underlined header
                            let purchases_layout = egui::Layout::top_down(egui::Align::Center);
                            ui.with_layout(purchases_layout, |ui| {
                            ui.with_layout(egui::Layout::top_down(egui::Align::Center), |ui| {
                                ui.label(
                                    egui::RichText::new("Purchases")
                                        .color(ACCENT)
                                        .size(20.0)
                                        .underline(),
                                );
                            });
                            ui.add_space(6.0);
                            ui.horizontal(|ui| {
                                if ui.button("Refresh").clicked() {
                                    self.fetch_purchases();
                                }
                            });
                            if !self.fetch_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.fetch_error);
                            }
                            let purchases_years: Vec<String> = {
                                let mut y: Vec<String> = self.purchases.iter().filter_map(|p| p.purchase_date.get(..4).map(|s| s.to_string())).collect::<HashSet<_>>().into_iter().collect();
                                y.sort_by(|a, b| b.cmp(a));
                                y
                            };
                            let purchases_exchanges: Vec<String> = {
                                let mut ex: Vec<String> = self.purchases.iter().map(|p| p.exchange.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string()).collect::<HashSet<_>>().into_iter().collect();
                                ex.sort();
                                ex
                            };
                            ui.horizontal(|ui| {
                                ui.label("Exchange:");
                                if ui.selectable_label(self.purchases_filter_exchange.is_none(), "All").clicked() {
                                    self.purchases_filter_exchange = None;
                                }
                                for ex in &purchases_exchanges {
                                    let sel = self.purchases_filter_exchange.as_ref() == Some(ex);
                                    if ui.selectable_label(sel, ex.as_str()).clicked() {
                                        self.purchases_filter_exchange = Some(ex.clone());
                                    }
                                }
                            });
                            ui.horizontal(|ui| {
                                ui.label("Year:");
                                if ui.selectable_label(self.purchases_filter_year.is_none(), "All").clicked() {
                                    self.purchases_filter_year = None;
                                }
                                for y in &purchases_years {
                                    let sel = self.purchases_filter_year.as_deref() == Some(y.as_str());
                                    if ui.selectable_label(sel, y.as_str()).clicked() {
                                        self.purchases_filter_year = Some(y.clone());
                                    }
                                }
                            });
                            ui.add_space(4.0);
                            let edit_purchase_pending = RefCell::new(None::<String>);
                            // Centered cell for header (larger font) — table-like without grid lines
                            let cell_header = |ui: &mut egui::Ui, w: f32, text: &str| {
                                ui.allocate_ui(egui::vec2(w, ROW_HEADER_HEIGHT), |ui| {
                                    ui.with_layout(
                                        egui::Layout::top_down(egui::Align::Center).with_cross_justify(true),
                                        |ui| {
                                            ui.label(
                                                egui::RichText::new(text).color(ACCENT).size(HEADER_FONT_SIZE),
                                            );
                                        },
                                    );
                                });
                            };
                            // Centered cell for data (same width as header, truncate if needed)
                            let cell_data = |ui: &mut egui::Ui, w: f32, text: &str| {
                                ui.allocate_ui(egui::vec2(w, ROW_HEIGHT), |ui| {
                                    ui.with_layout(
                                        egui::Layout::top_down(egui::Align::Center).with_cross_justify(true),
                                        |ui| {
                                            ui.add(
                                                egui::Label::new(egui::RichText::new(text).size(TABLE_DATA_FONT_SIZE))
                                                    .truncate(),
                                            );
                                        },
                                    );
                                });
                            };
                            // Build filtered then sorted row order (before header so Select all applies to this set)
                            let mut indices: Vec<usize> = (0..self.purchases.len()).filter(|&i| {
                                let p = &self.purchases[i];
                                let ex_ok = self.purchases_filter_exchange.as_ref().map_or(true, |e| p.exchange == *e);
                                let year_ok = self.purchases_filter_year.as_ref().map_or(true, |y| p.purchase_date.starts_with(y));
                                ex_ok && year_ok
                            }).collect();
                            if let Some(sort_by) = self.purchases_sort_by {
                                indices.sort_by(|&a, &b| {
                                    let pa = &self.purchases[a];
                                    let pb = &self.purchases[b];
                                    let ord = match sort_by {
                                        PurchaseSortBy::Exchange => pa.exchange.cmp(&pb.exchange),
                                        PurchaseSortBy::Date => cmp_purchase_date(&pa.purchase_date, &pb.purchase_date),
                                        PurchaseSortBy::Wallet => {
                                            self.purchase_wallet_name(pa).cmp(&self.purchase_wallet_name(pb))
                                        }
                                    };
                                    if self.purchases_sort_asc {
                                        ord
                                    } else {
                                        ord.reverse()
                                    }
                                });
                            }
                            let filtered_ids: Vec<String> = indices.iter().map(|&i| self.purchases[i].id.clone()).collect();
                            let all_filtered_selected = !filtered_ids.is_empty() && filtered_ids.iter().all(|id| self.selected_purchase_ids_for_delete.contains(id));
                            // Sortable column headers (Exchange, Date, Wallet) — closure defined after using self for indices/sort
                            let mut sort_btn = |ui: &mut egui::Ui, col: PurchaseSortBy, label: &str, w: f32| {
                                let active = self.purchases_sort_by == Some(col);
                                let arrow = if active {
                                    if self.purchases_sort_asc { " ↑" } else { " ↓" }
                                } else {
                                    ""
                                };
                                let resp = ui.allocate_ui(egui::vec2(w, ROW_HEADER_HEIGHT), |ui| {
                                    ui.with_layout(
                                        egui::Layout::top_down(egui::Align::Center).with_cross_justify(true),
                                        |ui| {
                                            ui.add(
                                                egui::Button::new(
                                                    egui::RichText::new(format!("{}{}", label, arrow))
                                                        .color(ACCENT)
                                                        .size(HEADER_FONT_SIZE),
                                                ),
                                            )
                                        },
                                    )
                                });
                                let clicked = resp.inner.inner.clicked();
                                if clicked {
                                    if self.purchases_sort_by == Some(col) {
                                        self.purchases_sort_asc = !self.purchases_sort_asc;
                                    } else {
                                        self.purchases_sort_by = Some(col);
                                        self.purchases_sort_asc = true;
                                    }
                                }
                            };
                            ui.horizontal(|ui| {
                                ui.allocate_ui(egui::vec2(COL_SELECT, ROW_HEADER_HEIGHT), |ui| {
                                    let mut all = all_filtered_selected;
                                    if ui.checkbox(&mut all, "").on_hover_text("Select all visible").changed() {
                                        if all {
                                            for id in &filtered_ids {
                                                self.selected_purchase_ids_for_delete.insert(id.clone());
                                            }
                                        } else {
                                            for id in &filtered_ids {
                                                self.selected_purchase_ids_for_delete.remove(id);
                                            }
                                        }
                                    }
                                });
                                if !self.selected_purchase_ids_for_delete.is_empty() {
                                    if ui.small_button("Delete selected").clicked() {
                                        self.delete_confirm_purchase_ids = Some(self.selected_purchase_ids_for_delete.iter().cloned().collect());
                                    }
                                }
                                sort_btn(ui, PurchaseSortBy::Exchange, "Exchange", COL_EXCHANGE);
                                sort_btn(ui, PurchaseSortBy::Date, "Date", COL_DATE);
                                cell_header(ui, COL_SATS, "Sats");
                                cell_header(ui, COL_PRICE, "Price (USD)");
                                cell_header(ui, COL_USD, "≈USD");
                                cell_header(ui, COL_REF, "Reference");
                                sort_btn(ui, PurchaseSortBy::Wallet, "Wallet", COL_WALLET);
                                ui.allocate_ui(egui::vec2(COL_ACTIONS, ROW_HEADER_HEIGHT), |_| {});
                            });
                            ui.add_space(2.0);
                            egui::ScrollArea::vertical().show(ui, |ui| {
                                for (row, &idx) in indices.iter().enumerate() {
                                    let p = &self.purchases[idx];
                                    let usd =
                                        p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0);
                                    let ref_display = p.reference_number.as_deref().unwrap_or("—");
                                    let wallet_display = self.purchase_wallet_name(p);
                                    ui.horizontal(|ui| {
                                        ui.allocate_ui(egui::vec2(COL_SELECT, ROW_HEIGHT), |ui| {
                                            let pid = p.id.clone();
                                            let mut checked = self.selected_purchase_ids_for_delete.contains(&pid);
                                            if ui.checkbox(&mut checked, "").on_hover_text("Select for bulk delete").changed() {
                                                if checked {
                                                    self.selected_purchase_ids_for_delete.insert(pid);
                                                } else {
                                                    self.selected_purchase_ids_for_delete.remove(&pid);
                                                }
                                            }
                                        });
                                        cell_data(ui, COL_EXCHANGE, &p.exchange);
                                        cell_data(ui, COL_DATE, &p.purchase_date);
                                        cell_data(ui, COL_SATS, &format_int_comma(p.btc_amount_sats));
                                        cell_data(ui, COL_PRICE, &format_usd(p.btc_price_usd));
                                        cell_data(ui, COL_USD, &format_usd(usd));
                                        cell_data(ui, COL_REF, ref_display);
                                        cell_data(ui, COL_WALLET, &wallet_display);
                                        ui.allocate_ui(egui::vec2(COL_ACTIONS, ROW_HEIGHT), |ui| {
                                            let pid = p.id.clone();
                                            if ui.small_button("Edit").clicked() {
                                                *edit_purchase_pending.borrow_mut() = Some(pid.clone());
                                            }
                                            if ui.small_button("Delete").clicked() {
                                                self.delete_confirm_purchase_ids = Some(vec![pid]);
                                            }
                                        });
                                    });
                                    if row + 1 < indices.len() {
                                        ui.add_space(2.0);
                                    }
                                }
                            });
                            let edit_id = edit_purchase_pending.borrow().clone();
                            if let Some(id) = edit_id {
                                self.open_edit_purchase(&id);
                            }
                            }); // purchases_layout — centered section
                            });
                        }
                        MainTab::Spends => {
                            if ui.button("Refresh").clicked() {
                                self.fetch_spends();
                                self.fetch_utxos();
                            }
                            if !self.spends_fetch_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.spends_fetch_error);
                            }
                            let unique_years: Vec<String> = {
                                let mut y: Vec<String> = self
                                    .spends
                                    .iter()
                                    .filter_map(|s| s.spend_date.as_ref().and_then(|d| d.get(..4)))
                                    .map(|s| s.to_string())
                                    .collect::<std::collections::HashSet<_>>()
                                    .into_iter()
                                    .collect();
                                y.sort_by(|a, b| b.cmp(a));
                                y
                            };
                            let unique_exchanges: Vec<String> = {
                                let mut ex: Vec<String> = self
                                    .spends
                                    .iter()
                                    .map(|s| s.exchange_vendor.as_str())
                                    .filter(|s| !s.is_empty())
                                    .map(|s| s.to_string())
                                    .collect::<std::collections::HashSet<_>>()
                                    .into_iter()
                                    .collect();
                                ex.sort();
                                ex
                            };
                            ui.horizontal(|ui| {
                                ui.label("Vendor/Exchange:");
                                if ui.selectable_label(self.spends_filter_exchange.is_none(), "All").clicked() {
                                    self.spends_filter_exchange = None;
                                }
                                for ex in &unique_exchanges {
                                    let sel = self.spends_filter_exchange.as_ref() == Some(ex);
                                    if ui.selectable_label(sel, ex.as_str()).clicked() {
                                        self.spends_filter_exchange = Some(ex.clone());
                                    }
                                }
                            });
                            ui.horizontal(|ui| {
                                ui.label("Year:");
                                if ui.selectable_label(self.spends_filter_year.is_none(), "All").clicked() {
                                    self.spends_filter_year = None;
                                }
                                for y in &unique_years {
                                    let sel = self.spends_filter_year.as_deref() == Some(y.as_str());
                                    if ui.selectable_label(sel, y.as_str()).clicked() {
                                        self.spends_filter_year = Some(y.clone());
                                    }
                                }
                            });
                            ui.add_space(8.0);
                            ui.horizontal(|ui| {
                                if ui.button("Add spend").clicked() {
                                    self.add_spend_modal_open = true;
                                    self.add_spend_error.clear();
                                    self.add_spend_selected_utxo_ids.clear();
                                    self.add_spend_partial_mode.clear();
                                    self.add_spend_partial_sats_str.clear();
                                    self.add_spend_sell_price_usd.clear();
                                    self.add_spend_sale_fees_usd.clear();
                                    self.add_spend_exchange_vendor.clear();
                                    self.add_spend_reference.clear();
                                    self.add_spend_memo.clear();
                                    self.add_spend_date = chrono::Utc::now().format("%Y-%m-%d").to_string();
                                }
                                ui.separator();
                                let export_label = if self.form8949_show_export {
                                    "Hide Form 8949 Export"
                                } else {
                                    "Export Form 8949 (CSV)"
                                };
                                if ui.button(export_label).clicked() {
                                    self.form8949_show_export = !self.form8949_show_export;
                                    self.form8949_export_error.clear();
                                    self.form8949_export_success.clear();
                                    if !self.purchases_loaded {
                                        self.fetch_purchases();
                                    }
                                }
                            });
                            if self.form8949_show_export {
                                ui.add_space(4.0);
                                ui.group(|ui| {
                                    ui.label("Export spends as IRS Form 8949 CSV (for TurboTax, H&R Block, etc.)");
                                    ui.add_space(4.0);
                                    ui.horizontal(|ui| {
                                        ui.label("Tax year:");
                                        let year_label = self
                                            .form8949_export_year
                                            .as_deref()
                                            .unwrap_or("All");
                                        egui::ComboBox::from_id_salt("form8949_year")
                                            .selected_text(year_label)
                                            .show_ui(ui, |ui| {
                                                if ui
                                                    .selectable_label(
                                                        self.form8949_export_year.is_none(),
                                                        "All",
                                                    )
                                                    .clicked()
                                                {
                                                    self.form8949_export_year = None;
                                                    ui.close_menu();
                                                }
                                                for y in &unique_years {
                                                    let sel = self
                                                        .form8949_export_year
                                                        .as_deref()
                                                        == Some(y.as_str());
                                                    if ui
                                                        .selectable_label(sel, y.as_str())
                                                        .clicked()
                                                    {
                                                        self.form8949_export_year =
                                                            Some(y.clone());
                                                        ui.close_menu();
                                                    }
                                                }
                                            });
                                    });
                                    ui.horizontal(|ui| {
                                        ui.label("Save to:");
                                        ui.add(
                                            egui::TextEdit::singleline(
                                                &mut self.form8949_export_path,
                                            )
                                            .hint_text("~/Documents/form_8949_export.csv")
                                            .desired_width(320.0),
                                        );
                                    });
                                    ui.add_space(4.0);
                                    if ui.button("Export").clicked() {
                                        self.export_form_8949();
                                    }
                                    if !self.form8949_export_error.is_empty() {
                                        ui.colored_label(
                                            Color32::RED,
                                            &self.form8949_export_error,
                                        );
                                    }
                                    if !self.form8949_export_success.is_empty() {
                                        ui.colored_label(
                                            Color32::GREEN,
                                            &self.form8949_export_success,
                                        );
                                    }
                                });
                            }
                            ui.add_space(8.0);
                            let filtered_spends: Vec<Spend> = self
                                .spends
                                .iter()
                                .filter(|s| {
                                    let year_ok = self.spends_filter_year.as_ref().map_or(true, |yr| {
                                        s.spend_date.as_ref().map_or(false, |d| d.starts_with(yr))
                                    });
                                    let ex_ok = self.spends_filter_exchange.as_ref().map_or(true, |ex| {
                                        s.exchange_vendor == *ex
                                    });
                                    year_ok && ex_ok
                                })
                                .cloned()
                                .collect();
                            let utxo_by_id: HashMap<String, Utxo> =
                                self.utxos.iter().cloned().map(|u| (u.id.clone(), u)).collect();
                            let purchases_for_spends_list = self.purchases.clone();
                            egui::ScrollArea::vertical().show(ui, |ui| {
                                for s in &filtered_spends {
                                    let can_delete = s
                                        .utxo_disposals
                                        .as_ref()
                                        .map_or(false, |d| !d.is_empty());
                                    let slices = spend_metric_slices(
                                        s,
                                        &utxo_by_id,
                                        &purchases_for_spends_list,
                                    );
                                    ui.group(|ui| {
                                        ui.horizontal(|ui| {
                                            ui.label(s.spend_date.as_deref().unwrap_or("—"));
                                            ui.label(&s.exchange_vendor);
                                            ui.label(format_int_comma(s.total_sats));
                                            ui.label("sats");
                                            ui.label(format_usd(s.sell_price_usd));
                                            if let Some(f) = s.sale_fees_usd {
                                                ui.label(format!("fees {}", format_usd(f)));
                                            }
                                            ui.label(s.reference_number.as_deref().unwrap_or("—"));
                                            if ui.small_button("Edit").clicked() {
                                                self.open_edit_spend(s);
                                            }
                                            let del = ui.add_enabled(
                                                can_delete,
                                                egui::Button::new("Delete"),
                                            );
                                            if del.clicked() {
                                                self.delete_confirm_spend_id = Some(s.id.clone());
                                            }
                                            if !can_delete {
                                                del.on_hover_text(
                                                    "This spend has no per-UTXO breakdown; delete is disabled.",
                                                );
                                            }
                                        });
                                        if let Some(m) = s.memo.as_ref().filter(|t| !t.is_empty()) {
                                            ui.horizontal(|ui| {
                                                ui.weak("Note:");
                                                ui.label(m.as_str());
                                            });
                                        }
                                        let header = egui::CollapsingHeader::new("UTXO breakdown")
                                            .id_salt(format!("spend_bd_{}", s.id));
                                        header.show(ui, |ui| {
                                            if slices.is_empty() {
                                                ui.weak("No per-UTXO data for this spend.");
                                            } else {
                                                for (uid, sats, basis) in &slices {
                                                    let short = if uid.len() > 28 {
                                                        format!("{}…", &uid[..28])
                                                    } else {
                                                        uid.clone()
                                                    };
                                                    ui.label(format!(
                                                        "{} — {} sats, basis {}",
                                                        short,
                                                        format_int_comma(*sats),
                                                        format_usd(*basis)
                                                    ));
                                                }
                                            }
                                        });
                                    });
                                }
                                if filtered_spends.is_empty() && self.spends.is_empty() {
                                    ui.weak("No spends. Add UTXOs on the UTXO tab, then record a spend here.");
                                } else if filtered_spends.is_empty() {
                                    ui.weak("No spends match the current filters.");
                                }
                            });
                        }
                        MainTab::Summary => {
                            if ui.button("Refresh").clicked() {
                                self.fetch_purchases();
                                self.fetch_wallets();
                                self.fetch_funds();
                                self.fetch_utxos();
                            }
                            if !self.utxos_fetch_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.utxos_fetch_error);
                            }
                            // Scope: Current (unspent only) or All Time (all purchases)
                            ui.horizontal(|ui| {
                                ui.label("Scope:");
                                let scope_label = match self.summary_scope {
                                    SummaryScope::Current => "Current",
                                    SummaryScope::AllTime => "All Time",
                                };
                                egui::ComboBox::from_id_salt("summary_scope")
                                    .selected_text(scope_label)
                                    .show_ui(ui, |ui| {
                                        if ui.selectable_label(self.summary_scope == SummaryScope::Current, "Current").clicked() {
                                            self.summary_scope = SummaryScope::Current;
                                            ui.close_menu();
                                        }
                                        if ui.selectable_label(self.summary_scope == SummaryScope::AllTime, "All Time").clicked() {
                                            self.summary_scope = SummaryScope::AllTime;
                                            ui.close_menu();
                                        }
                                    });
                            });
                            // Fund filter: "All" or a specific fund; stats apply to that set only
                            ui.horizontal(|ui| {
                                ui.label("Show stats for:");
                                let current_fund_label = self
                                    .summary_selected_fund_id
                                    .as_ref()
                                    .and_then(|id| self.funds.iter().find(|f| f.id == *id).map(|f| f.name.as_str()))
                                    .unwrap_or("All");
                                egui::ComboBox::from_id_salt("summary_fund")
                                    .selected_text(current_fund_label)
                                    .show_ui(ui, |ui| {
                                        if ui.selectable_label(self.summary_selected_fund_id.is_none(), "All").clicked() {
                                            self.summary_selected_fund_id = None;
                                            ui.close_menu();
                                        }
                                        for f in &self.funds {
                                            let selected = self.summary_selected_fund_id.as_ref() == Some(&f.id);
                                            if ui.selectable_label(selected, &f.name).clicked() {
                                                self.summary_selected_fund_id = Some(f.id.clone());
                                                ui.close_menu();
                                            }
                                        }
                                    });
                            });
                            // Year filter: All or specific year (from purchases, UTXOs, and spends)
                            let summary_years: Vec<String> = {
                                let y: HashSet<String> = self
                                    .purchases
                                    .iter()
                                    .filter_map(|p| p.purchase_date.get(..4).map(|s| s.to_string()))
                                    .chain(
                                        self.utxos.iter().filter_map(|u| {
                                            u.received_at.as_ref().and_then(|d| d.get(..4).map(|s| s.to_string()))
                                        }),
                                    )
                                    .chain(
                                        self.spends.iter().filter_map(|s| {
                                            s.spend_date.as_ref().and_then(|d| d.get(..4).map(|s| s.to_string()))
                                        }),
                                    )
                                    .collect();
                                let mut v: Vec<String> = y.into_iter().collect();
                                v.sort_by(|a, b| b.cmp(a));
                                v
                            };
                            ui.horizontal(|ui| {
                                ui.label("Year:");
                                let year_label = self
                                    .summary_selected_year
                                    .as_deref()
                                    .unwrap_or("All");
                                egui::ComboBox::from_id_salt("summary_year")
                                    .selected_text(year_label)
                                    .show_ui(ui, |ui| {
                                        if ui.selectable_label(self.summary_selected_year.is_none(), "All").clicked() {
                                            self.summary_selected_year = None;
                                            ui.close_menu();
                                        }
                                        for y in &summary_years {
                                            let sel = self.summary_selected_year.as_deref() == Some(y.as_str());
                                            if ui.selectable_label(sel, y.as_str()).clicked() {
                                                self.summary_selected_year = Some(y.clone());
                                                ui.close_menu();
                                            }
                                        }
                                    });
                            });
                            // Wallet filter: All or specific wallet
                            ui.horizontal(|ui| {
                                ui.label("Wallet:");
                                let wallet_label = self
                                    .summary_selected_wallet_id
                                    .as_ref()
                                    .and_then(|id| self.wallets.iter().find(|w| w.id == *id).map(|w| w.name.as_str()))
                                    .unwrap_or("All");
                                egui::ComboBox::from_id_salt("summary_wallet")
                                    .selected_text(wallet_label)
                                    .show_ui(ui, |ui| {
                                        if ui.selectable_label(self.summary_selected_wallet_id.is_none(), "All").clicked() {
                                            self.summary_selected_wallet_id = None;
                                            ui.close_menu();
                                        }
                                        for w in &self.wallets {
                                            let selected = self.summary_selected_wallet_id.as_ref() == Some(&w.id);
                                            if ui.selectable_label(selected, &w.name).clicked() {
                                                self.summary_selected_wallet_id = Some(w.id.clone());
                                                ui.close_menu();
                                            }
                                        }
                                    });
                            });
                            let year_opt = self.summary_selected_year.as_deref();
                            let fund_id = self.summary_selected_fund_id.as_deref();
                            let wallet_id = self.summary_selected_wallet_id.as_deref();
                            // UTXOs in this fund/wallet only (no year) — used to decide which purchase groups belong to the fund
                            let utxos_in_fund: Vec<&Utxo> = self.utxos.iter().filter(|u| {
                                let fund_ok = fund_id.map_or(true, |f| u.fund_id.as_deref() == Some(f));
                                let wallet_ok = wallet_id.map_or(true, |w| u.wallet_id.as_deref() == Some(w));
                                fund_ok && wallet_ok
                            }).collect();
                            let group_ids: HashSet<String> = utxos_in_fund.iter().filter_map(|u| u.group_id.clone()).collect();
                            let filtered_utxos: Vec<&Utxo> = self.utxos.iter().filter(|u| {
                                let fund_ok = fund_id.map_or(true, |f| u.fund_id.as_deref() == Some(f));
                                let wallet_ok = wallet_id.map_or(true, |w| u.wallet_id.as_deref() == Some(w));
                                let year_ok = year_opt.map_or(true, |yr| {
                                    u.received_at.as_ref().map_or(false, |d| d.starts_with(yr))
                                });
                                fund_ok && wallet_ok && year_ok
                            }).collect();
                            let purchases_filtered: Vec<&Purchase> = if fund_id.is_none() && wallet_id.is_none() {
                                self.purchases.iter().filter(|p| year_opt.map_or(true, |yr| p.purchase_date.starts_with(yr))).collect()
                            } else {
                                self.purchases.iter().filter(|p| {
                                    let in_group = p.group_id.as_ref().map_or(false, |gid| group_ids.contains(gid));
                                    let year_ok = year_opt.map_or(true, |yr| p.purchase_date.starts_with(yr));
                                    in_group && year_ok
                                }).collect()
                            };

                            // When a year is selected: optional "Spends in {year}" metrics (only if there are spends in that year)
                            let spends_in_year_opt: Option<(u64, f64, f64, f64)> = year_opt.and_then(|yr| {
                                let filtered_utxos_fw: Vec<&Utxo> = self.utxos.iter().filter(|u| {
                                    let fund_ok = fund_id.map_or(true, |f| u.fund_id.as_deref() == Some(f));
                                    let wallet_ok = wallet_id.map_or(true, |w| u.wallet_id.as_deref() == Some(w));
                                    fund_ok && wallet_ok
                                }).collect();
                                let utxo_by_id: HashMap<String, Utxo> = filtered_utxos_fw
                                    .iter()
                                    .map(|u| ((*u).id.clone(), (*u).clone()))
                                    .collect();
                                let spends_in_year: Vec<&Spend> = self.spends.iter()
                                    .filter(|s| s.spend_date.as_ref().map_or(false, |d| d.starts_with(yr)))
                                    .filter(|s| fund_id.map_or(true, |_| s.utxo_ids.iter().any(|id| utxo_by_id.contains_key(id))))
                                    .collect();
                                if spends_in_year.is_empty() {
                                    return None;
                                }
                                let mut sats_spent = 0u64;
                                let mut cost_basis = 0.0;
                                let mut proceeds = 0.0;
                                for s in &spends_in_year {
                                    let slices = spend_metric_slices(s, &utxo_by_id, &self.purchases);
                                    if slices.is_empty() {
                                        continue;
                                    }
                                    let net_proceeds = s.total_sats as f64 * (s.sell_price_usd / 100_000_000.0)
                                        - s.sale_fees_usd.unwrap_or(0.0);
                                    for (_uid, sats, basis) in slices {
                                        sats_spent += sats;
                                        cost_basis += basis;
                                        let share = if s.total_sats > 0 {
                                            sats as f64 / s.total_sats as f64
                                        } else {
                                            0.0
                                        };
                                        proceeds += net_proceeds * share;
                                    }
                                }
                                let pl = proceeds - cost_basis;
                                let return_pct = if cost_basis > 0.0 { (pl / cost_basis) * 100.0 } else { 0.0 };
                                Some((sats_spent, cost_basis, pl, return_pct))
                            });

                            let (total_sats, _combined_cost_basis_usd, invested_usd, network_fees_sats, net_sats_opt, sats_spent_opt) = match self.summary_scope {
                                SummaryScope::Current => {
                                    let unspent: Vec<&Utxo> = filtered_utxos
                                        .iter()
                                        .filter(|u| utxo_held_for_summary(u, &self.spends))
                                        .copied()
                                        .collect();
                                    let ts = unspent.iter().map(|u| u.amount_sats).sum::<u64>();
                                    let cost_basis = unspent.iter().map(|u| utxo_cost_basis_usd(u, &self.purchases)).sum::<f64>();
                                    let inv = purchases_filtered.iter().map(|p| p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0)).sum::<f64>();
                                    let fees = unspent.iter().map(|u| u.fees_sats.unwrap_or(0)).sum::<u64>();
                                    (ts, cost_basis, inv, fees, Some(ts.saturating_sub(fees)), None)
                                }
                                SummaryScope::AllTime => {
                                    let ts = filtered_utxos.iter().map(|u| u.amount_sats).sum::<u64>();
                                    let cost_basis = filtered_utxos.iter().map(|u| utxo_cost_basis_usd(u, &self.purchases)).sum::<f64>();
                                    let inv = purchases_filtered.iter().map(|p| p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0)).sum::<f64>();
                                    let fees = filtered_utxos.iter().map(|u| u.fees_sats.unwrap_or(0)).sum::<u64>();
                                    let spent = self.spends.iter().map(|s| s.total_sats).sum::<u64>();
                                    (ts, cost_basis, inv, fees, None, Some(spent))
                                }
                            };

                            // When filtering by year: use purchase-based totals so all metrics refer to "purchases in this year"
                            let (total_sats, network_fees_sats, net_sats_opt) = if year_opt.is_some() {
                                let sats_from_purchases: u64 = purchases_filtered.iter().map(|p| p.btc_amount_sats).sum();
                                (sats_from_purchases, 0, Some(sats_from_purchases))
                            } else {
                                (total_sats, network_fees_sats, net_sats_opt)
                            };

                            let total_sats_display: String = total_sats
                                .to_string()
                                .as_bytes()
                                .rchunks(3)
                                .rev()
                                .map(|c| std::str::from_utf8(c).unwrap())
                                .collect::<Vec<_>>()
                                .join(",");
                            let btc_price = self.btc_price_display.unwrap_or(0.0);
                            let current_value_usd = total_sats as f64 * (btc_price / 100_000_000.0);
                            let pl = current_value_usd - invested_usd;
                            let return_pct = if invested_usd > 0.0 {
                                (pl / invested_usd) * 100.0
                            } else {
                                0.0
                            };
                            // Cost basis = ((amount*price)+(amount*price)+...) / (total amount bought) = avg $/BTC from purchases
                            let total_sats_bought: u64 = purchases_filtered.iter().map(|p| p.btc_amount_sats).sum();
                            let cost_basis_avg_per_btc = if total_sats_bought > 0 {
                                invested_usd * 100_000_000.0 / total_sats_bought as f64
                            } else {
                                0.0
                            };

                            let summary_font_size = 18.0;
                            let label_font_size = 13.0;
                            ui.add_space(24.0);
                            let layout = egui::Layout::top_down(egui::Align::Center).with_cross_justify(true);
                            ui.with_layout(layout, |ui| {
                                ui.heading("Summary");
                                ui.add_space(32.0);

                                if let (Some(yr), Some((sats_spent_yr, cost_basis_yr, pl_yr, return_pct_yr))) = (year_opt, spends_in_year_opt) {
                                    ui.heading(format!("Spends in {}", yr));
                                    ui.add_space(16.0);
                                    ui.label(egui::RichText::new("Sats spent").size(label_font_size).color(ui.visuals().weak_text_color()));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new(format_int_comma(sats_spent_yr)).size(summary_font_size));
                                    ui.add_space(20.0);
                                    ui.label(egui::RichText::new("Cost basis of spends (USD)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new(format_usd(cost_basis_yr)).size(summary_font_size));
                                    ui.add_space(20.0);
                                    ui.label(egui::RichText::new("P/L of spends (USD)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                    ui.add_space(4.0);
                                    let pl_color = if pl_yr >= 0.0 { Color32::GREEN } else { Color32::RED };
                                    ui.label(egui::RichText::new(format_usd(pl_yr)).size(summary_font_size).color(pl_color));
                                    ui.add_space(20.0);
                                    ui.label(egui::RichText::new("Return % of spends").size(label_font_size).color(ui.visuals().weak_text_color()));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new(format!("{:.1}%", return_pct_yr)).size(summary_font_size).color(pl_color));
                                    ui.add_space(32.0);
                                }

                                if year_opt.is_some() && self.summary_scope == SummaryScope::Current {
                                    ui.heading(format!("Unspent holdings from {}", year_opt.unwrap()));
                                    ui.add_space(16.0);
                                }

                                ui.label(egui::RichText::new("Total BTC (sats)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                ui.label(egui::RichText::new(&total_sats_display).size(summary_font_size));
                                ui.add_space(20.0);

                                ui.label(egui::RichText::new("Current value (USD)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                ui.label(egui::RichText::new(format_usd(current_value_usd)).size(summary_font_size));
                                ui.add_space(20.0);

                                ui.label(egui::RichText::new("Cost basis (avg $/BTC)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                ui.label(egui::RichText::new(format_usd(cost_basis_avg_per_btc)).size(summary_font_size));
                                ui.add_space(20.0);

                                ui.label(egui::RichText::new("Invested USD (total spent)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                ui.label(egui::RichText::new(format_usd(invested_usd)).size(summary_font_size));
                                ui.add_space(20.0);

                                if let Some(sats) = sats_spent_opt {
                                    ui.label(egui::RichText::new("Sats spent").size(label_font_size).color(ui.visuals().weak_text_color()));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new(format_int_comma(sats)).size(summary_font_size));
                                    ui.add_space(20.0);
                                }

                                ui.label(egui::RichText::new("Network fees (sats)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                ui.label(egui::RichText::new(format_int_comma(network_fees_sats)).size(summary_font_size));
                                ui.add_space(20.0);

                                if let Some(net) = net_sats_opt {
                                    ui.label(egui::RichText::new("Net BTC (sats)").size(label_font_size).color(ui.visuals().weak_text_color()));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new(format_int_comma(net)).size(summary_font_size));
                                    ui.add_space(20.0);
                                }

                                ui.label(egui::RichText::new("P/L USD").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                ui.label(egui::RichText::new(format_usd(pl)).size(summary_font_size));
                                ui.add_space(20.0);

                                ui.label(egui::RichText::new("Return").size(label_font_size).color(ui.visuals().weak_text_color()));
                                ui.add_space(4.0);
                                let return_color = if pl >= 0.0 { Color32::GREEN } else { Color32::RED };
                                ui.label(egui::RichText::new(format!("{:.1}%", return_pct)).size(summary_font_size).color(return_color));
                            });
                        }
                        MainTab::UTXO => {
                            // Refresh and errors: left-aligned, not full width
                            ui.horizontal(|ui| {
                                if ui.button("Refresh").clicked() {
                                    self.fetch_wallets();
                                    self.fetch_utxos();
                                    self.fetch_purchase_groups();
                                }
                            });
                            if !self.wallets_fetch_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.wallets_fetch_error);
                            }
                            if !self.utxos_fetch_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.utxos_fetch_error);
                            }
                            if !self.purchase_groups_fetch_error.is_empty() {
                                ui.colored_label(Color32::RED, &self.purchase_groups_fetch_error);
                            }
                            ui.add_space(12.0);
                            // Scrollable body: Unassigned purchases, Assign button, wallet/UTXO data
                            egui::ScrollArea::vertical().show(ui, |ui| {
                            let utxo_layout = egui::Layout::top_down(egui::Align::Center);
                            ui.with_layout(utxo_layout, |ui| {
                            // —— Unassigned purchases (group_id is None), oldest first ——
                            let mut unassigned: Vec<&Purchase> = self
                                .purchases
                                .iter()
                                .filter(|p| p.group_id.is_none())
                                .collect();
                            unassigned.sort_by(|a, b| cmp_purchase_date(&a.purchase_date, &b.purchase_date));
                            ui.label(
                                egui::RichText::new("Unassigned Purchases")
                                    .color(ACCENT)
                                    .size(20.0)
                                    .underline(),
                            );
                            if !unassigned.is_empty() && ui.small_button("Select all").clicked() {
                                for p in &unassigned {
                                    self.selected_unassigned_purchase_ids.insert(p.id.clone());
                                }
                            }
                            ui.add_space(8.0);
                            // Unassigned list + Assign button as one centered column (button directly under data)
                            ui.with_layout(egui::Layout::top_down(egui::Align::Center), |ui| {
                                egui::ScrollArea::vertical().max_height(120.0).show(ui, |ui| {
                                    for p in &unassigned {
                                        let mut checked = self.selected_unassigned_purchase_ids.contains(&p.id);
                                        let line = format!("{} — {} — {} sats", p.exchange, p.purchase_date, format_int_comma(p.btc_amount_sats));
                                        if ui.checkbox(&mut checked, egui::RichText::new(line).size(TAB_BODY_FONT_SIZE)).clicked() {
                                            if checked {
                                                self.selected_unassigned_purchase_ids.insert(p.id.clone());
                                            } else {
                                                self.selected_unassigned_purchase_ids.remove(&p.id);
                                            }
                                        }
                                    }
                                    if unassigned.is_empty() {
                                        ui.label(egui::RichText::new("No unassigned purchases. Add purchases in the Purchases tab.").size(TAB_BODY_FONT_SIZE).color(ui.visuals().weak_text_color()));
                                    }
                                });
                                ui.add_space(8.0);
                                if ui.button("Assign purchases").clicked() {
                                    if self.selected_unassigned_purchase_ids.is_empty() {
                                        self.assign_error = "Select at least one purchase".to_string();
                                    } else {
                                        self.assign_modal_open = true;
                                        self.assign_error.clear();
                                    }
                                }
                            });
                            ui.add_space(16.0);
                            ui.separator();
                            ui.add_space(8.0);

                            // Sort by date (per wallet)
                            ui.horizontal(|ui| {
                                ui.label(egui::RichText::new("Sort by date:").size(TAB_BODY_FONT_SIZE).color(ui.visuals().weak_text_color()));
                                let newest = self.utxo_sort_order == UtxoSortOrder::NewestFirst;
                                if ui.selectable_label(newest, "Newest first").clicked() {
                                    self.utxo_sort_order = UtxoSortOrder::NewestFirst;
                                }
                                if ui.selectable_label(!newest, "Oldest first").clicked() {
                                    self.utxo_sort_order = UtxoSortOrder::OldestFirst;
                                }
                            });
                            ui.add_space(8.0);

                            let utxo_edit_pending = RefCell::new(None::<String>);
                            let utxo_delete_pending = RefCell::new(None::<String>);
                            let utxo_toggle_pending = RefCell::new(None::<String>);
                            // —— Bottom: Per-wallet sections ——
                            let fund_id_opt = self.selected_utxo_fund_id.as_deref();
                            let wallets_to_show: Vec<&Wallet> = if let Some(ref wid) = self.selected_wallet_id {
                                self.wallets.iter().filter(|w| w.id == *wid).collect()
                            } else if let Some(fid) = fund_id_opt {
                                self.wallets
                                    .iter()
                                    .filter(|w| self.utxos.iter().any(|u| u.wallet_id.as_deref() == Some(&w.id) && u.fund_id.as_deref() == Some(fid)))
                                    .collect()
                            } else {
                                self.wallets.iter().collect()
                            };
                            for wallet in &wallets_to_show {
                                let mut utxos_in_wallet: Vec<&Utxo> = self
                                    .utxos
                                    .iter()
                                    .filter(|u| u.wallet_id.as_deref() == Some(&wallet.id))
                                    .filter(|u| fund_id_opt.map_or(true, |fid| u.fund_id.as_deref() == Some(fid)))
                                    .collect();
                                let empty_date = String::new();
                                utxos_in_wallet.sort_by(|a, b| {
                                    let da = a.received_at.as_deref().unwrap_or(&empty_date);
                                    let db = b.received_at.as_deref().unwrap_or(&empty_date);
                                    let cmp = da.cmp(db);
                                    match self.utxo_sort_order {
                                        UtxoSortOrder::OldestFirst => cmp,
                                        UtxoSortOrder::NewestFirst => cmp.reverse(),
                                    }
                                });
                                if utxos_in_wallet.is_empty() && (self.selected_wallet_id.is_some() || self.selected_utxo_fund_id.is_some()) {
                                    continue;
                                }
                                // Wrap wallet block so it stays content-width and centers with the heading
                                ui.horizontal(|ui| {
                                    ui.vertical(|ui| {
                                ui.label(egui::RichText::new(&wallet.name).color(ACCENT).size(HEADER_FONT_SIZE));
                                ui.add_space(4.0);
                                for u in &utxos_in_wallet {
                                    let expanded = self.expanded_utxo_ids.contains(&u.id);
                                    let arrow = if expanded { "▼" } else { "▶" };
                                    let label_display = u.label.as_deref().unwrap_or("—");
                                    let date_display = u.received_at.as_deref().unwrap_or("—");
                                    let u_id = u.id.clone();
                                    let row_response = ui.horizontal(|ui| {
                                        if ui.selectable_label(false, egui::RichText::new(arrow).size(TAB_BODY_FONT_SIZE)).clicked() {
                                            *utxo_toggle_pending.borrow_mut() = Some(u_id.clone());
                                        }
                                        ui.label(egui::RichText::new(label_display).size(TAB_BODY_FONT_SIZE));
                                        ui.label(egui::RichText::new(date_display).size(TAB_BODY_FONT_SIZE));
                                    });
                                    if row_response.response.clicked() {
                                        *utxo_toggle_pending.borrow_mut() = Some(u_id.clone());
                                    }
                                    if expanded {
                                        let address = u.address.as_deref().unwrap_or("—");
                                        let constituting: Vec<&Purchase> = match &u.group_id {
                                            Some(gid) => self
                                                .purchases
                                                .iter()
                                                .filter(|p| p.group_id.as_deref() == Some(gid.as_str()))
                                                .collect(),
                                            None => vec![],
                                        };
                                        const PURCHASES_SHOWN_MAX: usize = 10;
                                        let constituting_txt = if constituting.is_empty() {
                                            "—".to_string()
                                        } else {
                                            let parts: Vec<String> = constituting
                                                .iter()
                                                .take(PURCHASES_SHOWN_MAX)
                                                .map(|p| format!("{} {} sats", p.exchange, format_int_comma(p.btc_amount_sats)))
                                                .collect();
                                            let n = constituting.len();
                                            if n <= PURCHASES_SHOWN_MAX {
                                                parts.join(", ")
                                            } else {
                                                format!("{} … and {} more", parts.join(", "), n - PURCHASES_SHOWN_MAX)
                                            }
                                        };
                                        let value_btc = u.amount_sats;
                                        // Cost basis = volume-weighted avg USD per BTC (total USD spent / total sats * 100M)
                                        let cost_basis_per_btc = if constituting.is_empty() {
                                            u.cost_basis_usd.unwrap_or(0.0)
                                        } else {
                                            let total_usd: f64 = constituting
                                                .iter()
                                                .map(|p| p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0))
                                                .sum();
                                            let total_sats: u64 = constituting.iter().map(|p| p.btc_amount_sats).sum();
                                            if total_sats > 0 {
                                                total_usd / (total_sats as f64) * 100_000_000.0
                                            } else {
                                                0.0
                                            }
                                        };
                                        let fees_sats = u.fees_sats.unwrap_or_else(|| {
                                            let total_purchase: u64 = constituting.iter().map(|p| p.btc_amount_sats).sum();
                                            total_purchase.saturating_sub(u.amount_sats)
                                        });
                                        ui.indent("utxo_details", |ui| {
                                            let detail = |ui: &mut egui::Ui, label: &str, value: &str| {
                                                ui.horizontal(|ui| {
                                                    ui.label(egui::RichText::new(label).size(TAB_BODY_FONT_SIZE));
                                                    ui.label(egui::RichText::new(value).size(TAB_BODY_FONT_SIZE));
                                                });
                                            };
                                            detail(ui, "Address:", address);
                                            detail(ui, "Purchases:", &constituting_txt);
                                            detail(ui, "Value (BTC):", &format!("{} sats", format_int_comma(value_btc)));
                                            detail(ui, "Cost basis ($/BTC):", &format_usd(cost_basis_per_btc));
                                            detail(ui, "Wallet:", &wallet.name);
                                            let fund_display = u.fund_id.as_ref().and_then(|fid| self.funds.iter().find(|f| f.id == *fid).map(|f| f.name.clone())).unwrap_or_else(|| u.fund_id.as_deref().map(|fid| format!("Fund: {}", fid)).unwrap_or_else(|| "—".to_string()));
                                            detail(ui, "Fund:", &fund_display);
                                            detail(ui, "Network fees:", &format!("{} sats", format_int_comma(fees_sats)));
                                            let uid = u.id.clone();
                                            ui.horizontal(|ui| {
                                                if ui.small_button("Edit").clicked() {
                                                    *utxo_edit_pending.borrow_mut() = Some(uid.clone());
                                                }
                                                if ui.small_button("Delete").clicked() {
                                                    *utxo_delete_pending.borrow_mut() = Some(uid.clone());
                                                }
                                            });
                                        });
                                    }
                                    ui.add_space(4.0);
                                }
                                if utxos_in_wallet.is_empty() {
                                    ui.label(egui::RichText::new("No UTXOs in this wallet.").size(TAB_BODY_FONT_SIZE).color(ui.visuals().weak_text_color()));
                                }
                                ui.add_space(12.0);
                                    }); // vertical
                                }); // horizontal — keeps block content-width so it centers
                            }
                            let toggle_id = utxo_toggle_pending.borrow().clone();
                            if let Some(id) = toggle_id {
                                if self.expanded_utxo_ids.contains(&id) {
                                    self.expanded_utxo_ids.remove(&id);
                                } else {
                                    self.expanded_utxo_ids.insert(id);
                                }
                            }
                            if wallets_to_show.is_empty() {
                                ui.label(egui::RichText::new("No wallets. Add wallets on the relay to organize UTXOs.").size(TAB_BODY_FONT_SIZE).color(ui.visuals().weak_text_color()));
                            }
                            let edit_id = utxo_edit_pending.borrow().clone();
                            let delete_id = utxo_delete_pending.borrow().clone();
                            if let Some(id) = edit_id {
                                self.open_edit_utxo(&id);
                            }
                            if let Some(id) = delete_id {
                                self.delete_confirm_utxo_id = Some(id);
                            }
                            });
                            }); // ScrollArea::vertical
                        }
                    }
                }
            }
        });
    }
}
