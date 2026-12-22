//! Data types matching packages/spec and docs/DATA_MODEL.md.

use serde::{Deserialize, Serialize};

/// Single UTXO record (metadata only; no keys).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Utxo {
    pub id: String,
    pub txid: String,
    pub vout: u32,
    pub amount_sats: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub derivation_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wallet_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_basis_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fees_sats: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fund_id: Option<String>,
}

impl Utxo {
    /// Build `id` from txid and vout (safe format: txid#vout to avoid colons in txid).
    pub fn id_from(txid: &str, vout: u32) -> String {
        format!("{}#{}", txid, vout)
    }
}

/// Encrypted payload for d-tag io.nomoxcel.utxo.utxos (kind 30078).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UtxoListPayload {
    pub v: u32,
    pub updated_at: String,
    pub utxos: Vec<Utxo>,
}

/// Single purchase record (exchange buy).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Purchase {
    pub id: String,
    pub exchange: String,
    pub purchase_date: String,
    pub btc_amount_sats: u64,
    pub btc_price_usd: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

/// Encrypted payload for d-tag io.nomoxcel.utxo.purchases (kind 30078). Legacy: single event with full list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseListPayload {
    pub v: u32,
    pub updated_at: String,
    pub purchases: Vec<Purchase>,
}

/// Chunked mode: manifest event (d-tag io.nomoxcel.utxo.purchases) when list exceeds NIP-44 size limit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseListManifest {
    pub v: u32,
    pub updated_at: String,
    pub chunk_count: u32,
}

/// One chunk of purchases (d-tag io.nomoxcel.utxo.purchases.0, .1, ...).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseListChunk {
    pub v: u32,
    pub index: u32,
    pub purchases: Vec<Purchase>,
}

/// Target JSON size per chunk (stay under NIP-44 ~65 KB plaintext).
pub const PURCHASES_CHUNK_TARGET_JSON_BYTES: usize = 50_000;

/// Single wallet (for organizing UTXOs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Wallet {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

/// Encrypted payload for d-tag io.nomoxcel.utxo.wallets (kind 30078).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WalletListPayload {
    pub v: u32,
    pub updated_at: String,
    pub wallets: Vec<Wallet>,
}

/// Single fund (e.g. Emergency Fund, House Fund).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fund {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

/// Encrypted payload for d-tag io.nomoxcel.utxo.funds (kind 30078).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FundListPayload {
    pub v: u32,
    pub updated_at: String,
    pub funds: Vec<Fund>,
}

/// Single purchase group (purchases assigned together to a UTXO).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseGroup {
    pub id: String,
    pub name: String,
    pub purchase_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

/// Encrypted payload for d-tag io.nomoxcel.utxo.purchase_groups (kind 30078).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseGroupListPayload {
    pub v: u32,
    pub updated_at: String,
    pub groups: Vec<PurchaseGroup>,
}

/// One row of a spend: sats disposed from a logical UTXO/lot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UtxoDisposal {
    pub utxo_id: String,
    pub sats_disposed: u64,
    /// USD basis for this disposal at save time (proportional to sats / lot).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_basis_usd: Option<f64>,
}

/// Single spend record (sale/disposal of UTXOs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Spend {
    pub id: String,
    pub utxo_ids: Vec<String>,
    pub total_sats: u64,
    pub sell_price_usd: f64,
    pub exchange_vendor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spend_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sale_fees_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub utxo_disposals: Option<Vec<UtxoDisposal>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memo: Option<String>,
}

/// Encrypted payload for d-tag io.nomoxcel.utxo.spends (kind 30078).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpendListPayload {
    pub v: u32,
    pub updated_at: String,
    pub spends: Vec<Spend>,
}

/// d-tag for the UTXO list event (replaceable).
pub const D_TAG_UTXOS: &str = "io.nomoxcel.utxo.utxos";
/// d-tag for purchases event (replaceable).
pub const D_TAG_PURCHASES: &str = "io.nomoxcel.utxo.purchases";
/// d-tag for purchase groups event (replaceable).
pub const D_TAG_PURCHASE_GROUPS: &str = "io.nomoxcel.utxo.purchase_groups";
/// d-tag for wallets event (replaceable).
pub const D_TAG_WALLETS: &str = "io.nomoxcel.utxo.wallets";
/// d-tag for funds event (replaceable).
pub const D_TAG_FUNDS: &str = "io.nomoxcel.utxo.funds";
/// d-tag for spends event (replaceable).
pub const D_TAG_SPENDS: &str = "io.nomoxcel.utxo.spends";
/// d-tag for settings event (replaceable).
pub const D_TAG_SETTINGS: &str = "io.nomoxcel.utxo.settings";
/// Nostr kind for application data (NIP-78).
pub const KIND_APP_DATA: u16 = 30078;
