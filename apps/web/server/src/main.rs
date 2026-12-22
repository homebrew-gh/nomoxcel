//! NoMoXcel web backend.
//!
//! Architecture in one paragraph: the user's nsec is stored encrypted at rest
//! at `$NMX_DATA_DIR/state.json` (Argon2id-derived KEK + XChaCha20-Poly1305).
//! At unlock the plaintext key is held in memory inside a `Zeroizing` buffer,
//! tied to a signed-cookie session, and zeroed on lock, idle timeout, or
//! process exit. Static frontend assets are served from `$NMX_STATIC_DIR`
//! (defaults to `./dist`) with an SPA fallback to `index.html`. NIP-44
//! encrypt/decrypt and auth-aware kind-30078 relay helpers are available for
//! the feature tabs that follow the skeleton UI.

mod btc_price;
mod config;
mod crypto;
mod error;
mod nostr_support;
mod relay_raw;
mod routes;
mod session;
mod state;

use std::net::SocketAddr;

use anyhow::Context;
use axum::Router;
use tokio::net::TcpListener;
use tokio::signal;
use tracing::info;
use tracing_subscriber::EnvFilter;

use crate::config::Config;
use crate::routes::build_router;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_env("NMX_LOG").unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_target(false)
        .compact()
        .init();

    let cfg = Config::from_env().context("loading config from env")?;
    cfg.ensure_dirs().context("ensuring data dir exists")?;

    let app: Router = build_router(cfg.clone()).await?;

    let addr: SocketAddr = cfg.bind_addr;
    let listener = TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    info!(?addr, data_dir = %cfg.data_dir.display(), static_dir = %cfg.static_dir.display(), "nomoxcel-utxo-web listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .context("axum::serve")?;

    info!("shutdown complete");
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        signal::ctrl_c().await.expect("install SIGINT handler");
    };

    #[cfg(unix)]
    let terminate = async {
        signal::unix::signal(signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
