//! HTTP routes. The skeleton keeps the feature UI narrow, while the backend now
//! has real Nostr key handling, NIP-44 helpers, and auth-aware kind-30078 relay
//! endpoints for the next feature tabs to build on.

use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use axum_extra::extract::{
    cookie::{Cookie, Key, SameSite},
    SignedCookieJar,
};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;

use crate::btc_price::BtcPriceService;
use crate::config::{detected_relay_url, normalize_relay_url, Config, DETECTED_RELAY_LABEL};
use crate::crypto::{open as crypto_open, seal};
use crate::error::{AppError, AppResult};
use crate::nostr_support::{
    decrypt_from_self, encrypt_to_self, parse_nsec, publish_app_data_plaintext,
};
use crate::session::{SessionStore, SESSION_COOKIE};
use crate::state::{dedupe_relay_urls, PersistentState, SealedRecord};

#[derive(Clone)]
pub struct AppState {
    pub cfg: Config,
    pub sessions: SessionStore,
    pub persistent: Arc<Mutex<PersistentState>>,
    pub cookie_key: Key,
    pub btc_price: Arc<BtcPriceService>,
}

pub async fn build_router(cfg: Config) -> anyhow::Result<Router> {
    let persistent = PersistentState::load(&cfg.state_path())?;
    let cookie_key = Key::from(&cfg.cookie_signing_key);
    let sessions = SessionStore::new(cfg.session_idle);

    let btc_price_svc = Arc::new(BtcPriceService::new(
        cfg.bitbo_api_key.clone(),
        cfg.data_dir.clone(),
    )?);

    let state = AppState {
        cfg: cfg.clone(),
        sessions,
        persistent: Arc::new(Mutex::new(persistent)),
        cookie_key,
        btc_price: btc_price_svc,
    };

    // Serve built Vite assets directly. Everything else falls through to
    // `spa_fallback`, which returns index.html so client-side routing works
    // on hard refresh / deep link.
    let assets_service = ServeDir::new(cfg.static_dir.join("assets"));

    let api = Router::new()
        .route("/health", get(health))
        .route("/auth/status", get(auth_status))
        .route("/auth/setup", post(auth_setup))
        .route("/auth/unlock", post(auth_unlock))
        .route("/auth/lock", post(auth_lock))
        .route("/auth/wipe", post(auth_wipe))
        .route("/settings/relay", get(get_relay).put(put_relay))
        .route("/crypto/nip44/encrypt-self", post(nip44_encrypt_self))
        .route("/crypto/nip44/decrypt-self", post(nip44_decrypt_self))
        .route("/nostr/app-data", get(list_app_data).post(publish_app_data))
        .route("/btc/price", get(btc_price))
        .route("/btc/history", get(btc_history));

    let app = Router::new()
        .nest("/api", api)
        .nest_service("/assets", assets_service)
        .fallback(spa_fallback)
        .with_state(state)
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        // Do not set X-Frame-Options: DENY — StartOS embeds service UIs in an iframe.
        .layer(SetResponseHeaderLayer::if_not_present(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(TraceLayer::new_for_http());

    Ok(app)
}

// -------- handlers --------

#[derive(Serialize)]
struct Health {
    ok: bool,
}

async fn health() -> Json<Health> {
    Json(Health { ok: true })
}

#[derive(Serialize)]
pub struct AuthStatus {
    has_state: bool,
    unlocked: bool,
    npub: Option<String>,
    /// Primary relay (first in the list).
    relay_url: Option<String>,
    relay_urls: Vec<String>,
    /// StartOS auto-detected local relay (`NMX_INTERNAL_RELAY_URL`), if any.
    detected_relay_url: Option<String>,
    detected_relay_label: Option<String>,
}

fn auth_status_from(p: &PersistentState, unlocked: bool) -> AuthStatus {
    let detected = detected_relay_url();
    AuthStatus {
        has_state: p.sealed.is_some(),
        unlocked,
        npub: p.npub.clone(),
        relay_url: p.primary_relay_url().map(str::to_string),
        relay_urls: p.relay_urls().to_vec(),
        detected_relay_label: detected.as_ref().map(|_| DETECTED_RELAY_LABEL.to_string()),
        detected_relay_url: detected,
    }
}

/// When StartOS wires `NMX_INTERNAL_RELAY_URL`, persist it on first unlock if setup
/// left `state.json` without a stored relay (older packages or manual wipe of relay only).
fn persist_detected_relay_if_empty(
    p: &mut PersistentState,
    state_path: &std::path::Path,
) -> AppResult<()> {
    if !p.relay_urls().is_empty() {
        return Ok(());
    }
    let Some(detected) = detected_relay_url() else {
        return Ok(());
    };
    p.set_relay_urls(vec![detected]);
    p.save(state_path).map_err(AppError::Internal)
}

async fn auth_status(State(s): State<AppState>, jar: SignedCookieJar) -> Json<AuthStatus> {
    let p = s.persistent.lock().await;
    let unlocked = match jar.get(SESSION_COOKIE) {
        Some(c) => s.sessions.touch_unlocked(c.value()).await,
        None => false,
    };
    Json(auth_status_from(&p, unlocked))
}

#[derive(Deserialize)]
pub struct SetupBody {
    nsec: String,
    passphrase: String,
    #[serde(default)]
    relay_url: String,
}

async fn auth_setup(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<SetupBody>,
) -> AppResult<(SignedCookieJar, Json<AuthStatus>)> {
    let (_, identity) = parse_nsec(&body.nsec).map_err(|e| AppError::BadRequest(e.to_string()))?;
    if body.passphrase.len() < 8 {
        return Err(AppError::BadRequest(
            "passphrase must be at least 8 characters".into(),
        ));
    }
    let relay_url = resolve_setup_relay_url(&body.relay_url)?;

    let mut p = s.persistent.lock().await;
    if p.sealed.is_some() {
        return Err(AppError::Conflict(
            "state already initialized; unlock or log out and remove the key from Settings".into(),
        ));
    }

    let blob = seal(&body.passphrase, body.nsec.as_bytes()).map_err(AppError::Internal)?;
    p.sealed = Some(SealedRecord::from_blob(&blob));
    p.set_relay_urls(vec![relay_url]);
    p.npub = Some(identity.npub.clone());
    p.save(&s.cfg.state_path()).map_err(AppError::Internal)?;

    // Open a session right away — UX win, otherwise the user would have to
    // type the passphrase a second time on the next screen.
    let secret = zeroize::Zeroizing::new(body.nsec.clone().into_bytes());
    let sid = s.sessions.open(secret, identity).await;
    let jar = jar.add(session_cookie(sid, s.cfg.cookie_secure));

    Ok((jar, Json(auth_status_from(&p, true))))
}

#[derive(Deserialize)]
pub struct UnlockBody {
    passphrase: String,
}

async fn auth_unlock(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<UnlockBody>,
) -> AppResult<(SignedCookieJar, Json<AuthStatus>)> {
    let p = s.persistent.lock().await;
    let sealed = p
        .sealed
        .as_ref()
        .ok_or_else(|| AppError::BadRequest("no state to unlock; run setup first".into()))?;
    let blob = sealed.to_blob().map_err(AppError::Internal)?;
    drop(p);

    let plaintext = crypto_open(&body.passphrase, &blob).map_err(|_| AppError::Unauthorized)?;
    let nsec = std::str::from_utf8(plaintext.as_slice())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("stored nsec is not utf-8: {e}")))?;
    let (_, identity) = parse_nsec(nsec).map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    let sid = s.sessions.open(plaintext, identity).await;
    let jar = jar.add(session_cookie(sid, s.cfg.cookie_secure));

    let mut p = s.persistent.lock().await;
    persist_detected_relay_if_empty(&mut p, &s.cfg.state_path())?;
    Ok((jar, Json(auth_status_from(&p, true))))
}

#[derive(Serialize)]
struct OkBody {
    ok: bool,
}

async fn auth_lock(
    State(s): State<AppState>,
    jar: SignedCookieJar,
) -> (SignedCookieJar, Json<OkBody>) {
    if let Some(c) = jar.get(SESSION_COOKIE) {
        s.sessions.close(c.value()).await;
    }
    let jar = jar.remove(Cookie::from(SESSION_COOKIE));
    (jar, Json(OkBody { ok: true }))
}

#[derive(Deserialize)]
struct WipeBody {
    passphrase: String,
    confirmation: String,
}

/// Remove the sealed nsec from disk. Requires passphrase + typing DELETE.
async fn auth_wipe(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<WipeBody>,
) -> AppResult<(SignedCookieJar, Json<OkBody>)> {
    if body.confirmation.trim() != "DELETE" {
        return Err(AppError::BadRequest(
            "type DELETE in the confirmation field to remove the key".into(),
        ));
    }

    let mut p = s.persistent.lock().await;
    if let Some(sealed) = p.sealed.as_ref() {
        let blob = sealed.to_blob().map_err(AppError::Internal)?;
        crypto_open(&body.passphrase, &blob).map_err(|_| AppError::Unauthorized)?;
    }

    *p = PersistentState::default();
    p.save(&s.cfg.state_path()).map_err(AppError::Internal)?;
    drop(p);

    if let Some(c) = jar.get(SESSION_COOKIE) {
        s.sessions.close(c.value()).await;
    }
    s.sessions.close_all().await;
    let jar = jar.remove(Cookie::from(SESSION_COOKIE));
    Ok((jar, Json(OkBody { ok: true })))
}

#[derive(Serialize, Deserialize)]
pub struct RelayBody {
    /// Primary relay (legacy single-url clients).
    #[serde(default)]
    relay_url: String,
    #[serde(default)]
    relay_urls: Vec<String>,
}

async fn get_relay(State(s): State<AppState>, jar: SignedCookieJar) -> AppResult<Json<RelayBody>> {
    require_unlocked(&s, &jar).await?;
    let p = s.persistent.lock().await;
    Ok(Json(RelayBody {
        relay_url: p.primary_relay_url().unwrap_or("").to_string(),
        relay_urls: p.relay_urls().to_vec(),
    }))
}

async fn put_relay(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<RelayBody>,
) -> AppResult<Json<RelayBody>> {
    require_unlocked(&s, &jar).await?;
    let urls = normalize_relay_urls_from_body(&body)?;
    let mut p = s.persistent.lock().await;
    p.set_relay_urls(urls);
    p.save(&s.cfg.state_path()).map_err(AppError::Internal)?;
    Ok(Json(RelayBody {
        relay_url: p.primary_relay_url().unwrap_or("").to_string(),
        relay_urls: p.relay_urls().to_vec(),
    }))
}

#[derive(Serialize)]
struct BtcPrice {
    usd: Option<f64>,
}

async fn btc_price(State(s): State<AppState>) -> Json<BtcPrice> {
    Json(BtcPrice {
        usd: s.btc_price.spot_usd().await,
    })
}

#[derive(Deserialize)]
struct BtcHistoryQuery {
    from: Option<i64>,
}

#[derive(Serialize)]
struct BtcHistoryResponse {
    points: Vec<crate::btc_price::BtcUsdHistoryPoint>,
}

async fn btc_history(
    State(s): State<AppState>,
    Query(query): Query<BtcHistoryQuery>,
) -> AppResult<Json<BtcHistoryResponse>> {
    let from = query.from.ok_or_else(|| {
        AppError::BadRequest("Query parameter `from` (epoch ms) is required.".into())
    })?;
    if from < 0 {
        return Err(AppError::BadRequest("Invalid `from` timestamp.".into()));
    }
    let points = s
        .btc_price
        .market_history_from(from)
        .await
        .ok_or_else(|| {
            AppError::BadRequest(
                "Could not load BTC price history for the requested date range.".into(),
            )
        })?;
    Ok(Json(BtcHistoryResponse { points }))
}

#[derive(Deserialize)]
struct Nip44EncryptBody {
    plaintext: String,
}

#[derive(Serialize)]
struct Nip44EncryptResponse {
    ciphertext: String,
}

async fn nip44_encrypt_self(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<Nip44EncryptBody>,
) -> AppResult<Json<Nip44EncryptResponse>> {
    let (keys, _) = require_keys(&s, &jar).await?;
    let ciphertext = encrypt_to_self(&keys, &body.plaintext).map_err(AppError::Internal)?;
    Ok(Json(Nip44EncryptResponse { ciphertext }))
}

#[derive(Deserialize)]
struct Nip44DecryptBody {
    ciphertext: String,
}

#[derive(Serialize)]
struct Nip44DecryptResponse {
    plaintext: String,
}

async fn nip44_decrypt_self(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<Nip44DecryptBody>,
) -> AppResult<Json<Nip44DecryptResponse>> {
    let (keys, _) = require_keys(&s, &jar).await?;
    let plaintext = decrypt_from_self(&keys, &body.ciphertext)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    Ok(Json(Nip44DecryptResponse { plaintext }))
}

async fn list_app_data(
    State(s): State<AppState>,
    jar: SignedCookieJar,
) -> AppResult<Json<Vec<crate::nostr_support::AppDataRecord>>> {
    let (keys, _) = require_keys(&s, &jar).await?;
    let relay_urls = configured_relay_urls(&s).await?;
    tracing::info!(
        relay_count = relay_urls.len(),
        primary = relay_urls.first().map(String::as_str),
        "fetching app-data from relays (merge by d-tag)"
    );
    let cfg = s.cfg.clone();
    let records = crate::nostr_support::fetch_decrypted_app_data(&keys, &relay_urls, |url| {
        cfg.relay_connect_options(url)
    })
    .await
    .map_err(|e| AppError::BadRequest(format!("relay fetch failed: {e}")))?;
    tracing::info!(count = records.len(), decrypted = records.iter().filter(|r| r.plaintext.is_some()).count(), "app-data fetch complete");
    Ok(Json(records))
}

#[derive(Deserialize)]
struct PublishAppDataBody {
    d_tag: String,
    plaintext: String,
}

#[derive(Serialize)]
struct PublishAppDataResponse {
    event_id: String,
}

async fn publish_app_data(
    State(s): State<AppState>,
    jar: SignedCookieJar,
    Json(body): Json<PublishAppDataBody>,
) -> AppResult<Json<PublishAppDataResponse>> {
    let (keys, _) = require_keys(&s, &jar).await?;
    let relay_urls = configured_relay_urls(&s).await?;
    let cfg = s.cfg.clone();
    let event_id = publish_app_data_plaintext(
        &keys,
        &relay_urls,
        &body.d_tag,
        &body.plaintext,
        |url| cfg.relay_connect_options(url),
    )
    .await
    .map_err(|e| AppError::BadRequest(format!("relay publish failed: {e}")))?;
    Ok(Json(PublishAppDataResponse { event_id }))
}

// -------- helpers --------

async fn require_unlocked(s: &AppState, jar: &SignedCookieJar) -> AppResult<()> {
    let sid = jar.get(SESSION_COOKIE).ok_or(AppError::Unauthorized)?;
    if !s.sessions.touch_unlocked(sid.value()).await {
        return Err(AppError::Unauthorized);
    }
    Ok(())
}

async fn require_keys(
    s: &AppState,
    jar: &SignedCookieJar,
) -> AppResult<(nostr::Keys, crate::nostr_support::KeyIdentity)> {
    let sid = jar.get(SESSION_COOKIE).ok_or(AppError::Unauthorized)?;
    s.sessions
        .keys_for(sid.value())
        .await
        .map_err(AppError::Internal)?
        .ok_or(AppError::Unauthorized)
}

async fn configured_relay_urls(s: &AppState) -> AppResult<Vec<String>> {
    let p = s.persistent.lock().await;
    let urls = stored_or_detected_relay_urls(p.relay_urls());
    if urls.is_empty() {
        return Err(AppError::BadRequest("relay url is not configured".into()));
    }
    Ok(urls)
}

fn stored_or_detected_relay_urls(stored: &[String]) -> Vec<String> {
    let urls: Vec<String> = stored
        .iter()
        .filter(|url| is_allowed_relay_url(url))
        .cloned()
        .collect();
    if !urls.is_empty() {
        return urls;
    }
    detected_relay_url().into_iter().collect()
}

fn resolve_setup_relay_url(user_url: &str) -> AppResult<String> {
    let trimmed = user_url.trim();
    if !trimmed.is_empty() {
        if !is_allowed_relay_url(trimmed) {
            return Err(AppError::BadRequest(relay_url_policy_message()));
        }
        return Ok(normalize_relay_url(trimmed));
    }
    detected_relay_url()
        .ok_or_else(|| AppError::BadRequest(relay_url_policy_message()))
}

fn normalize_relay_urls_from_body(body: &RelayBody) -> AppResult<Vec<String>> {
    let mut urls = if !body.relay_urls.is_empty() {
        body.relay_urls.clone()
    } else if !body.relay_url.trim().is_empty() {
        vec![body.relay_url.clone()]
    } else {
        Vec::new()
    };
    urls = dedupe_relay_urls(urls);
    if urls.is_empty() {
        if let Some(detected) = detected_relay_url() {
            return Ok(vec![detected]);
        }
        return Err(AppError::BadRequest("at least one relay url is required".into()));
    }
    for url in &urls {
        if !is_allowed_relay_url(url) {
            return Err(AppError::BadRequest(relay_url_policy_message()));
        }
    }
    Ok(urls.into_iter().map(|u| normalize_relay_url(&u)).collect())
}

fn is_allowed_relay_url(url: &str) -> bool {
    if url.starts_with("wss://") {
        return true;
    }
    let Some(rest) = url.strip_prefix("ws://") else {
        return false;
    };
    let host_port_path = rest.split('/').next().unwrap_or_default();
    let host_with_port = host_port_path
        .rsplit_once('@')
        .map(|(_, host)| host)
        .unwrap_or(host_port_path);
    let host = if let Some(rest) = host_with_port.strip_prefix('[') {
        rest.split(']').next().unwrap_or_default()
    } else {
        host_with_port.split(':').next().unwrap_or_default()
    };
    if host.ends_with(".startos") {
        return true;
    }
    matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1")
}

fn relay_url_policy_message() -> String {
    "relay url must be wss://, ws://<package>.startos (StartOS internal relay), or ws://127.0.0.1 / ws://localhost for a local encrypted tunnel".into()
}

fn session_cookie(sid: String, secure: bool) -> Cookie<'static> {
    let mut c = Cookie::new(SESSION_COOKIE, sid);
    c.set_http_only(true);
    c.set_same_site(SameSite::Strict);
    c.set_path("/");
    c.set_secure(secure);
    c
}

// `with_state` requires the cookie key be reachable via FromRef so that
// `SignedCookieJar` can pull it out of the app state on each request.
impl axum::extract::FromRef<AppState> for Key {
    fn from_ref(state: &AppState) -> Self {
        state.cookie_key.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::{is_allowed_relay_url, resolve_setup_relay_url, stored_or_detected_relay_urls};

    #[test]
    fn stored_or_detected_relay_urls_prefers_stored() {
        assert_eq!(
            stored_or_detected_relay_urls(&["wss://relay.example.com".into()]),
            vec!["wss://relay.example.com"]
        );
    }

    #[test]
    fn resolve_setup_relay_url_accepts_empty_when_detected_configured() {
        // Without NMX_INTERNAL_RELAY_URL in test env, empty input fails.
        assert!(resolve_setup_relay_url("").is_err());
        assert!(resolve_setup_relay_url("wss://relay.example.com").is_ok());
    }

    #[test]
    fn relay_url_policy_allows_secure_relays_and_loopback_tunnels() {
        assert!(is_allowed_relay_url("wss://relay.example.com"));
        assert!(is_allowed_relay_url("ws://127.0.0.1:38443"));
        assert!(is_allowed_relay_url("ws://localhost:38443"));
        assert!(is_allowed_relay_url("ws://[::1]:38443"));
        assert!(is_allowed_relay_url("ws://nostr-rs-relay.startos:8080"));
    }

    #[test]
    fn relay_url_policy_rejects_plaintext_non_loopback_relays() {
        assert!(!is_allowed_relay_url("ws://10.0.0.5:64644"));
        assert!(!is_allowed_relay_url("ws://relay.example.com"));
        assert!(!is_allowed_relay_url("http://127.0.0.1:38443"));
    }
}

/// Last-resort fallback for SPA deep links (e.g. /app/home on hard refresh).
/// We serve `index.html` from the static dir; ServeDir already handled real
/// asset URLs above.
async fn spa_fallback(State(s): State<AppState>, uri: Uri) -> Response {
    // /api/* must never fall through to the SPA — return JSON 404 instead.
    if uri.path().starts_with("/api/") {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"error":"not found"})),
        )
            .into_response();
    }
    let index = s.cfg.static_dir.join("index.html");
    match tokio::fs::read(&index).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], bytes).into_response(),
        Err(_) => (
            StatusCode::NOT_FOUND,
            "frontend assets missing; build apps/web/web/ and set NMX_STATIC_DIR",
        )
            .into_response(),
    }
}
