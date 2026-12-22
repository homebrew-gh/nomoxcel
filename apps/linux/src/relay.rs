//! Relay fetch and send helpers. Shared by CLI and GUI.

use std::time::Duration;

use nostr::message::RelayMessage;
use nostr::{Event, EventBuilder, EventId, Filter, Keys, Kind, Tag};
use nostr_sdk::Client;

use crate::relay_raw;
pub use crate::relay_raw::RelayConnectOptions;

use crate::types::KIND_APP_DATA;

/// Time to wait for the WebSocket handshake to complete.
const RELAY_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Pause after connect so NIP-42 AUTH can round-trip before REQ/EVENT.
const RELAY_AUTH_SETTLE: Duration = Duration::from_secs(3);

/// Add relay, block until connected, then wait briefly for NIP-42 auth setup.
async fn prepare_relay_client(
    keys: &Keys,
    relay_url: &str,
    opts: RelayConnectOptions,
) -> Result<Client, RelayError> {
    if opts.insecure_tls && relay_url.starts_with("wss://") {
        return Err(RelayError::Build(
            "internal: prepare_relay_client called for insecure wss".into(),
        ));
    }
    let client = Client::new(keys.clone());
    client.add_relay(relay_url).await?;
    client
        .try_connect_relay(relay_url, RELAY_CONNECT_TIMEOUT)
        .await?;
    tokio::time::sleep(RELAY_AUTH_SETTLE).await;
    Ok(client)
}

/// NIP-09: kind 5 event deletion. Asks the relay to delete the given event (same author).
pub async fn send_deletion_event(
    keys: &Keys,
    relay_url: &str,
    event_id: &EventId,
    opts: RelayConnectOptions,
) -> Result<(), RelayError> {
    let deletion = EventBuilder::new(Kind::Custom(5), "")
        .tag(Tag::event(*event_id))
        .sign_with_keys(keys)
        .map_err(|e| RelayError::Build(e.to_string()))?;
    send_event(keys, relay_url, &deletion, opts).await
}

/// Fetch kind 30078 events from relay (auth-aware subscription). Returns raw events; caller picks by d-tag.
pub async fn fetch_app_data_events(
    keys: &Keys,
    relay_url: &str,
    opts: RelayConnectOptions,
) -> Result<Vec<Event>, RelayError> {
    if opts.insecure_tls && relay_url.starts_with("wss://") {
        let filter = Filter::new()
            .author(keys.public_key())
            .kind(Kind::Custom(KIND_APP_DATA))
            .limit(200);
        return relay_raw::fetch_events(keys, relay_url, filter, opts).await;
    }

    let client = prepare_relay_client(keys, relay_url, opts).await?;

    let filter = Filter::new()
        .author(keys.public_key())
        .kind(Kind::Custom(KIND_APP_DATA))
        .limit(200);

    let sub_output = client.subscribe_to([relay_url], filter, None).await?;
    let sub_id = sub_output.val;
    let mut notifications = client.notifications();
    let mut events = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(25);

    while tokio::time::Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        let Ok(notification) = tokio::time::timeout(remaining, notifications.recv()).await else {
            break;
        };
        match notification {
            Ok(nostr_sdk::RelayPoolNotification::Event {
                subscription_id,
                event,
                ..
            }) if subscription_id == sub_id => events.push(*event),
            Ok(nostr_sdk::RelayPoolNotification::Message { message, .. }) => {
                if let RelayMessage::EndOfStoredEvents(eose_id) = &message {
                    if eose_id.as_ref() == &sub_id {
                        break;
                    }
                }
            }
            Ok(nostr_sdk::RelayPoolNotification::Shutdown) => break,
            Err(_) => break,
            _ => {}
        }
    }

    client.unsubscribe(&sub_id).await;
    client.shutdown().await;
    Ok(events)
}

/// Fetch events matching a filter (used by test-relay and relay-copy diagnostics).
pub async fn fetch_events(
    keys: &Keys,
    relay_url: &str,
    filter: Filter,
    opts: RelayConnectOptions,
) -> Result<Vec<Event>, RelayError> {
    if opts.insecure_tls && relay_url.starts_with("wss://") {
        return relay_raw::fetch_events(keys, relay_url, filter, opts).await;
    }
    let client = prepare_relay_client(keys, relay_url, opts).await?;
    let events = client
        .fetch_events(filter, Duration::from_secs(25))
        .await?;
    client.shutdown().await;
    Ok(events.into_iter().collect())
}

/// Connect to relay, send one event, then shut down. Used for publishing replaceable app-data events.
pub async fn send_event(
    keys: &Keys,
    relay_url: &str,
    event: &Event,
    opts: RelayConnectOptions,
) -> Result<(), RelayError> {
    if opts.insecure_tls && relay_url.starts_with("wss://") {
        return relay_raw::send_event(keys, relay_url, event, opts).await;
    }

    let client = prepare_relay_client(keys, relay_url, opts).await?;
    let output = client.send_event_to([relay_url], event).await?;
    if output.success.is_empty() {
        let detail = output
            .failed
            .values()
            .next()
            .cloned()
            .unwrap_or_else(|| "relay rejected event (no OK)".into());
        client.shutdown().await;
        return Err(RelayError::Rejected(detail));
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    client.shutdown().await;
    Ok(())
}

#[derive(Debug, thiserror::Error)]
pub enum RelayError {
    #[error("Relay: {0}")]
    Sdk(#[from] nostr_sdk::client::Error),
    #[error("Build: {0}")]
    Build(String),
    #[error("Relay rejected event: {0}")]
    Rejected(String),
}
