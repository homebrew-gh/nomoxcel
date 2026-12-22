//! NIP-44 encrypt-to-self for payloads. Key material must never be logged or written to disk in plaintext.

use nostr::nips::nip44;
use nostr::{Keys, PublicKey, SecretKey};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("NIP44: {0}")]
    Nip44(#[from] nip44::Error),
    #[error("JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Build: {0}")]
    Build(String),
}

/// Encrypt a payload to the given public key (typically your own).
pub fn encrypt_payload<T: Serialize>(
    secret_key: &SecretKey,
    to_pubkey: &PublicKey,
    payload: &T,
) -> Result<String, CryptoError> {
    let json = serde_json::to_string(payload)?;
    let ciphertext = nip44::encrypt(secret_key, to_pubkey, &json, nip44::Version::V2)?;
    Ok(ciphertext)
}

/// Decrypt event content (NIP-44 v2) and parse as payload.
pub fn decrypt_payload<T: DeserializeOwned>(
    secret_key: &SecretKey,
    from_pubkey: &PublicKey,
    ciphertext: &str,
) -> Result<T, CryptoError> {
    let plaintext = nip44::decrypt(secret_key, from_pubkey, ciphertext)?;
    let payload: T = serde_json::from_str(&plaintext)?;
    Ok(payload)
}

/// Encrypt-to-self: use the same keypair's public key as recipient.
pub fn encrypt_to_self<T: Serialize>(keys: &Keys, payload: &T) -> Result<String, CryptoError> {
    encrypt_payload(keys.secret_key(), &keys.public_key(), payload)
}

/// Decrypt content from self (same keypair).
pub fn decrypt_from_self<T: DeserializeOwned>(
    keys: &Keys,
    ciphertext: &str,
) -> Result<T, CryptoError> {
    decrypt_payload(keys.secret_key(), &keys.public_key(), ciphertext)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{Utxo, UtxoListPayload};

    #[test]
    fn roundtrip_encrypt_decrypt_to_self() {
        let keys = Keys::generate();
        let payload = UtxoListPayload {
            v: 1,
            updated_at: "2026-02-12T12:00:00Z".to_string(),
            utxos: vec![Utxo {
                id: "abc123#0".to_string(),
                txid: "a".repeat(64),
                vout: 0,
                amount_sats: 100_000,
                label: Some("savings".to_string()),
                block_height: Some(850_000),
                derivation_hint: None,
                wallet_id: None,
                address: None,
                cost_basis_usd: None,
                fees_sats: None,
                group_id: None,
                received_at: None,
                fund_id: None,
            }],
        };
        let ciphertext = encrypt_to_self(&keys, &payload).unwrap();
        assert!(!ciphertext.is_empty());
        let decrypted = decrypt_from_self::<UtxoListPayload>(&keys, &ciphertext).unwrap();
        assert_eq!(decrypted.v, payload.v);
        assert_eq!(decrypted.utxos.len(), 1);
        assert_eq!(decrypted.utxos[0].amount_sats, 100_000);
    }
}
