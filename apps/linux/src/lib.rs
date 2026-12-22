//! Core types and crypto for nomoxcel-utxo (Linux).
//! UTXO metadata is encrypted with NIP-44 (encrypt-to-self) and stored on a NIP-42 authenticated relay.

pub mod auth;
pub mod credentials;
pub mod crypto;
pub mod purchases;
pub mod relay;
mod relay_raw;
pub mod types;

pub use auth::{generate_identity_keys, get_keys, get_relay_url, AuthError};
pub use credentials::{
    credentials_path, is_safe_relay_url, logout_credentials, read_credentials, read_relays,
    relays_path, write_credentials, write_relays, CredentialsError,
};
pub use crypto::{
    decrypt_from_self, decrypt_payload, encrypt_payload, encrypt_to_self, CryptoError,
};
pub use nostr::Keys;
pub use purchases::{fetch_purchases_from_events, save_purchases_plan};
pub use relay::{fetch_app_data_events, fetch_events, send_deletion_event, send_event, RelayConnectOptions, RelayError};
pub use types::{
    Fund, FundListPayload, Purchase, PurchaseGroup, PurchaseGroupListPayload, PurchaseListChunk,
    PurchaseListManifest, PurchaseListPayload, Spend, SpendListPayload, Utxo, UtxoDisposal,
    UtxoListPayload, Wallet, WalletListPayload, D_TAG_FUNDS, D_TAG_PURCHASES,
    D_TAG_PURCHASE_GROUPS, D_TAG_SETTINGS, D_TAG_SPENDS, D_TAG_UTXOS, D_TAG_WALLETS, KIND_APP_DATA,
};
