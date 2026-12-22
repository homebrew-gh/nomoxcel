//! Resolve keys and relay URL from env or stored credentials. Shared by CLI and GUI.

use std::env;

use crate::credentials;
use crate::Keys;
use nostr::nips::nip19::ToBech32;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AuthError {
    #[error("Run 'nomoxcel-utxo login' first (or set NOSTR_SECRET_KEY)")]
    NoKeys,
    #[error("Invalid NOSTR_SECRET_KEY: {0}")]
    InvalidKeys(String),
    #[error("Run 'nomoxcel-utxo login' first (or set NOMOXCEL_RELAY_URL)")]
    NoRelayUrl,
    #[error("Credentials: {0}")]
    Credentials(#[from] credentials::CredentialsError),
}

/// Load keys from NOSTR_SECRET_KEY / NOSTR_PRIVATE_KEY env or stored credentials.
pub fn get_keys() -> Result<Keys, AuthError> {
    let secret_hex = env::var("NOSTR_SECRET_KEY")
        .or_else(|_| env::var("NOSTR_PRIVATE_KEY"))
        .or_else(|_| credentials::read_credentials().map(|(n, _)| n))
        .map_err(|_| AuthError::NoKeys)?;
    let keys = Keys::parse(secret_hex.trim()).map_err(|e| AuthError::InvalidKeys(e.to_string()))?;
    Ok(keys)
}

/// Generate a fresh Nostr keypair for a private NoMoXcel identity.
/// Returns `(keys, nsec, npub)`.
pub fn generate_identity_keys() -> (Keys, String, String) {
    let keys = Keys::generate();
    let nsec = keys.secret_key().to_bech32().expect("nsec bech32");
    let npub = keys.public_key().to_bech32().expect("npub bech32");
    (keys, nsec, npub)
}

/// Relay URL from argument, then env, then stored credentials.
pub fn get_relay_url(override_url: Option<String>) -> Result<String, AuthError> {
    override_url
        .or_else(|| env::var("NOMOXCEL_RELAY_URL").ok())
        .or_else(|| credentials::read_credentials().ok().map(|(_, r)| r))
        .ok_or(AuthError::NoRelayUrl)
}
