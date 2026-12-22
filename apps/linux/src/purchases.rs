//! Chunked purchase list: fetch (legacy or reassemble chunks) and save (legacy or split into chunks).
//! NIP-44 plaintext limit ~65 KB; we chunk by target 50 KB JSON per event.

use nostr::event::Tag;
use nostr::{Event, EventBuilder, EventId, Kind};
use serde_json;
use std::cmp::Ordering;

use crate::crypto::{decrypt_from_self, encrypt_to_self, CryptoError};
use crate::types::{
    Purchase, PurchaseListChunk, PurchaseListManifest, PurchaseListPayload, D_TAG_PURCHASES,
    KIND_APP_DATA, PURCHASES_CHUNK_TARGET_JSON_BYTES,
};
use crate::Keys;

/// Parse purchase_date string for comparison. Supports YYYY-MM-DD and YYYY/MM/DD so sorting
/// is correct regardless of which format was entered.
fn purchase_date_key(s: &str) -> Option<chrono::NaiveDate> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if trimmed.len() >= 10 {
        &trimmed[..10]
    } else {
        trimmed
    };
    const FMTS: &[&str] = &["%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y", "%m-%d-%Y"];
    for fmt in FMTS {
        if let Ok(d) = chrono::NaiveDate::parse_from_str(candidate, fmt) {
            return Some(d);
        }
    }
    None
}

fn cmp_purchase_date(a: &str, b: &str) -> Ordering {
    match (purchase_date_key(a), purchase_date_key(b)) {
        (Some(da), Some(db)) => da.cmp(&db),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.cmp(b),
    }
}

/// Normalize purchase_date to YYYY-MM-DD when parseable (e.g. strip "T00:00:00Z" from Android RFC3339).
fn normalize_purchase_date(s: &str) -> String {
    let trimmed = s.trim();
    if let Some(d) = purchase_date_key(trimmed) {
        d.format("%Y-%m-%d").to_string()
    } else {
        trimmed.to_string()
    }
}

fn sign_event(keys: &Keys, content: &str, d_tag: &str) -> Result<Event, CryptoError> {
    EventBuilder::new(Kind::Custom(KIND_APP_DATA), content)
        .tag(Tag::identifier(d_tag))
        .sign_with_keys(keys)
        .map_err(|e| CryptoError::Build(e.to_string()))
}

/// Read purchases from fetched events: either legacy single payload or manifest + chunks.
pub fn fetch_purchases_from_events(
    events: &[Event],
    keys: &Keys,
) -> Result<Vec<Purchase>, CryptoError> {
    let main = events
        .iter()
        .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_PURCHASES));
    let main = match main {
        Some(ev) => ev,
        None => return Ok(Vec::new()),
    };
    let plain = decrypt_from_self::<serde_json::Value>(keys, &main.content)?;
    if plain.get("chunk_count").and_then(|v| v.as_u64()).is_some() {
        let manifest: PurchaseListManifest =
            serde_json::from_value(plain).map_err(|e| CryptoError::Json(e))?;
        let n = manifest.chunk_count as usize;
        let mut all: Vec<Purchase> = Vec::new();
        for i in 0..n {
            let d_tag = format!("{}.{}", D_TAG_PURCHASES, i);
            let ev = events
                .iter()
                .find(|e| e.tags.identifier().as_deref() == Some(d_tag.as_str()));
            let ev = match ev {
                Some(e) => e,
                None => continue,
            };
            let chunk: PurchaseListChunk = decrypt_from_self(keys, &ev.content)?;
            for mut p in chunk.purchases {
                p.purchase_date = normalize_purchase_date(&p.purchase_date);
                all.push(p);
            }
        }
        all.sort_by(|a, b| cmp_purchase_date(&a.purchase_date, &b.purchase_date));
        Ok(all)
    } else {
        let mut payload: PurchaseListPayload =
            serde_json::from_value(plain).map_err(|e| CryptoError::Json(e))?;
        for p in &mut payload.purchases {
            p.purchase_date = normalize_purchase_date(&p.purchase_date);
        }
        payload
            .purchases
            .sort_by(|a, b| cmp_purchase_date(&a.purchase_date, &b.purchase_date));
        Ok(payload.purchases)
    }
}

/// Event ids that represent current purchase storage (main or main + chunks) for NIP-09 delete.
fn purchase_event_ids(events: &[Event]) -> Vec<EventId> {
    let main_tag = D_TAG_PURCHASES;
    let prefix = format!("{}.", D_TAG_PURCHASES);
    events
        .iter()
        .filter(|e| {
            let id = e.tags.identifier();
            let d = id.as_deref().unwrap_or("");
            d == main_tag || d.starts_with(prefix.as_str())
        })
        .map(|e| e.id)
        .collect()
}

/// Split purchases into chunks so each chunk's JSON is under target size.
fn chunk_purchases(purchases: &[Purchase]) -> Vec<Vec<Purchase>> {
    let target = PURCHASES_CHUNK_TARGET_JSON_BYTES;
    let mut chunks: Vec<Vec<Purchase>> = Vec::new();
    let mut current: Vec<Purchase> = Vec::new();
    let mut current_size: usize = 0;
    for p in purchases {
        let approx = serde_json::to_string(p).map(|s| s.len()).unwrap_or(200);
        if current_size + approx > target && !current.is_empty() {
            chunks.push(current);
            current = Vec::new();
            current_size = 0;
        }
        current_size += approx;
        current.push(p.clone());
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Build events to publish and event ids to delete. Caller sends new events then deletes old ids.
pub fn save_purchases_plan(
    keys: &Keys,
    current_events: &[Event],
    purchases: &[Purchase],
) -> Result<(Vec<Event>, Vec<EventId>), CryptoError> {
    let to_delete = purchase_event_ids(current_events);
    let updated_at = chrono::Utc::now().to_rfc3339();
    let payload_full = PurchaseListPayload {
        v: 1,
        updated_at: updated_at.clone(),
        purchases: purchases.to_vec(),
    };
    let json_size = serde_json::to_string(&payload_full)
        .map_err(CryptoError::Json)?
        .len();
    const LIMIT: usize = 60_000;
    if json_size <= LIMIT {
        let ciphertext = encrypt_to_self(keys, &payload_full)?;
        let event = sign_event(keys, &ciphertext, D_TAG_PURCHASES)?;
        Ok((vec![event], to_delete))
    } else {
        let chunks = chunk_purchases(purchases);
        let manifest = PurchaseListManifest {
            v: 2,
            updated_at: updated_at.clone(),
            chunk_count: chunks.len() as u32,
        };
        let manifest_ct = encrypt_to_self(keys, &manifest)?;
        let manifest_ev = sign_event(keys, &manifest_ct, D_TAG_PURCHASES)?;
        let mut events = vec![manifest_ev];
        for (i, chunk_purchases) in chunks.into_iter().enumerate() {
            let chunk = PurchaseListChunk {
                v: 1,
                index: i as u32,
                purchases: chunk_purchases,
            };
            let ct = encrypt_to_self(keys, &chunk)?;
            let d_tag = format!("{}.{}", D_TAG_PURCHASES, i);
            let ev = sign_event(keys, &ct, &d_tag)?;
            events.push(ev);
        }
        Ok((events, to_delete))
    }
}
