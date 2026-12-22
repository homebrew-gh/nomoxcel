use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::time::Duration;

use anyhow::Context;
use rand::RngCore;

/// Runtime configuration. Pulled from environment variables at startup so the
/// same binary runs locally and inside the Start9 OCI image.
#[derive(Clone)]
pub struct Config {
    /// Where the encrypted state blob lives. Backed by the persistent volume
    /// in the Start9 package; `./data` locally.
    pub data_dir: PathBuf,
    /// Where the built frontend assets live. Backed by the OCI image at
    /// `/srv/dist` in production; `apps/web/web/dist` for local dev where the
    /// Vite proxy serves the SPA on a different origin anyway.
    pub static_dir: PathBuf,
    /// Address the HTTP server binds to.
    pub bind_addr: SocketAddr,
    /// Random key used to sign session cookies. Persisted to
    /// `$data_dir/cookie.key` so sessions survive restart of the package.
    pub cookie_signing_key: [u8; 64],
    /// Idle timeout — sessions whose `last_seen` is older than this are
    /// considered locked, and `/api/auth/status` will report `unlocked: false`.
    pub session_idle: Duration,
    /// Whether session cookies should carry the Secure attribute. Keep this
    /// enabled in StartOS/HTTPS; disable only for local http:// smoke tests.
    pub cookie_secure: bool,
    /// When set, forces insecure relay TLS on/off for all wss:// connections.
    /// When unset, `.local` and localhost relay hostnames auto-enable it.
    pub insecure_relay_tls: Option<bool>,
    /// Optional Bitbo Pro++ API key for long-range BTC/USD daily history (`NMX_BITBO_API_KEY`).
    pub bitbo_api_key: Option<String>,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let data_dir = std::env::var("NMX_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("./data"));
        let static_dir = std::env::var("NMX_STATIC_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("./dist"));
        let port: u16 = std::env::var("NMX_PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(3000);
        let bind = std::env::var("NMX_BIND")
            .ok()
            .and_then(|s| s.parse::<IpAddr>().ok())
            .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED));
        let bind_addr = SocketAddr::new(bind, port);

        let idle_minutes: u64 = std::env::var("NMX_IDLE_MINUTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(15);
        let cookie_secure = std::env::var("NMX_COOKIE_SECURE")
            .ok()
            .and_then(|s| match s.to_ascii_lowercase().as_str() {
                "1" | "true" | "yes" | "on" => Some(true),
                "0" | "false" | "no" | "off" => Some(false),
                _ => None,
            })
            .unwrap_or(true);

        let insecure_relay_tls = std::env::var("NMX_INSECURE_RELAY_TLS")
            .ok()
            .and_then(|s| match s.to_ascii_lowercase().as_str() {
                "1" | "true" | "yes" | "on" => Some(true),
                "0" | "false" | "no" | "off" => Some(false),
                _ => None,
            });

        let bitbo_api_key = std::env::var("NMX_BITBO_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        std::fs::create_dir_all(&data_dir)
            .with_context(|| format!("create_dir_all {}", data_dir.display()))?;
        let cookie_signing_key = load_or_create_cookie_key(&data_dir)?;

        Ok(Self {
            data_dir,
            static_dir,
            bind_addr,
            cookie_signing_key,
            session_idle: Duration::from_secs(idle_minutes * 60),
            cookie_secure,
            insecure_relay_tls,
            bitbo_api_key,
        })
    }

    pub fn ensure_dirs(&self) -> anyhow::Result<()> {
        std::fs::create_dir_all(&self.data_dir)
            .with_context(|| format!("create_dir_all {}", self.data_dir.display()))?;
        Ok(())
    }

    pub fn state_path(&self) -> PathBuf {
        self.data_dir.join("state.json")
    }

    pub fn relay_connect_options(&self, relay_url: &str) -> crate::relay_raw::RelayConnectOptions {
        let resolved = resolve_relay_url(relay_url);
        crate::relay_raw::RelayConnectOptions {
            insecure_tls: self
                .insecure_relay_tls
                .unwrap_or_else(|| should_auto_insecure_relay_tls(&resolved)),
        }
    }
}

/// Human-readable label for the StartOS `nostr-rs-relay` dependency when auto-detected.
pub const DETECTED_RELAY_LABEL: &str = "Nostr RS Relay";

/// When the Start9 package wires `NMX_INTERNAL_RELAY_URL`, expose it for setup UX and
/// as a fallback when no relay is stored in `state.json`.
pub fn detected_relay_url() -> Option<String> {
    let raw = std::env::var("NMX_INTERNAL_RELAY_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;
    let normalized = normalize_relay_url(&raw);
    if normalized.starts_with("ws://") && normalized.contains(".startos") {
        Some(normalized)
    } else {
        None
    }
}

/// Resolve a relay URL for outbound connections from a StartOS container.
///
/// Browser/LAN URLs use `*.local` (mDNS) and LAN-forwarded ports (e.g. `:64644`).
/// Sibling containers cannot resolve mDNS and must reach relays at
/// `<package-id>.startos:<internal-port>` (often `ws://`, not the LAN `wss://` URL).
/// When `NMX_INTERNAL_RELAY_URL` is set (StartOS dependency wiring), `.local` URLs
/// are replaced with that internal address.
pub fn resolve_relay_url(url: &str) -> String {
    normalize_relay_url(&resolve_relay_url_with(
        url,
        std::env::var("NMX_INTERNAL_RELAY_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .as_deref(),
        std::env::var("NMX_RELAY_HOST")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .as_deref(),
    ))
}

fn resolve_relay_url_with(
    url: &str,
    internal_relay_url: Option<&str>,
    relay_host_override: Option<&str>,
) -> String {
    use nostr::Url;

    if let Some(internal) = internal_relay_url {
        if let Ok(parsed) = Url::parse(url) {
            if parsed
                .host_str()
                .is_some_and(|host| host.ends_with(".local"))
            {
                tracing::info!(
                    configured = %url,
                    internal = %internal,
                    "using StartOS internal relay URL for LAN-configured relay"
                );
                return internal.to_string();
            }
        }
    }

    if let Some(custom) = relay_host_override {
        if let Ok(mut parsed) = Url::parse(url) {
            if parsed.set_host(Some(custom)).is_ok() {
                return parsed.to_string();
            }
        }
    }

    url.to_string()
}

/// StartOS internal relay addresses use plain `ws://` on the container network.
/// Accept `wss://*.startos` from the UI and normalize before store/connect.
pub fn normalize_relay_url(url: &str) -> String {
    use nostr::Url;

    let trimmed = url.trim();
    let Ok(mut parsed) = Url::parse(trimmed) else {
        return trimmed.to_string();
    };
    if parsed.scheme() == "wss" {
        if parsed.host_str().is_some_and(|host| host.ends_with(".startos")) {
            let _ = parsed.set_scheme("ws");
            return parsed.to_string();
        }
    }
    trimmed.to_string()
}

fn should_auto_insecure_relay_tls(relay_url: &str) -> bool {
    use nostr::Url;
    use std::net::IpAddr;

    let Ok(parsed) = Url::parse(relay_url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    if matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]") {
        return true;
    }
    if host.ends_with(".local") || host.ends_with(".startos") {
        return true;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_private() || v4.is_loopback(),
            IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local(),
        };
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{normalize_relay_url, resolve_relay_url, resolve_relay_url_with, should_auto_insecure_relay_tls};

    #[test]
    fn normalize_relay_url_downgrades_wss_startos_to_ws() {
        assert_eq!(
            normalize_relay_url("wss://nostr-rs-relay.startos:8080"),
            "ws://nostr-rs-relay.startos:8080/"
        );
        assert_eq!(
            normalize_relay_url("wss://relay.damus.io"),
            "wss://relay.damus.io"
        );
    }

    #[test]
    fn resolve_relay_url_uses_internal_for_local_when_configured() {
        assert_eq!(
            resolve_relay_url_with(
                "wss://your-start9.local:64644",
                Some("ws://nostr-rs-relay.startos:8080"),
                None,
            ),
            "ws://nostr-rs-relay.startos:8080"
        );
    }

    #[test]
    fn resolve_relay_url_leaves_package_and_external_urls_unchanged() {
        assert_eq!(
            resolve_relay_url("ws://nostr-rs-relay.startos:8080"),
            "ws://nostr-rs-relay.startos:8080"
        );
        assert_eq!(
            resolve_relay_url("wss://relay.damus.io"),
            "wss://relay.damus.io"
        );
    }

    #[test]
    fn detected_relay_url_requires_startos_internal_ws() {
        assert_eq!(
            detected_relay_url_with("ws://nostr-rs-relay.startos:8080"),
            Some("ws://nostr-rs-relay.startos:8080".into())
        );
        assert_eq!(detected_relay_url_with("wss://relay.damus.io"), None);
        assert_eq!(detected_relay_url_with(""), None);
    }

    fn detected_relay_url_with(value: &str) -> Option<String> {
        if value.trim().is_empty() {
            return None;
        }
        let normalized = normalize_relay_url(value);
        if normalized.starts_with("ws://") && normalized.contains(".startos") {
            Some(normalized)
        } else {
            None
        }
    }

    #[test]
    fn auto_insecure_relay_tls_for_self_hosted_hosts() {
        assert!(should_auto_insecure_relay_tls("wss://your-start9.local:64644"));
        assert!(should_auto_insecure_relay_tls("wss://strfry.startos:7777"));
        assert!(should_auto_insecure_relay_tls("wss://192.168.1.50:64644"));
        assert!(should_auto_insecure_relay_tls("ws://127.0.0.1:38443"));
        assert!(!should_auto_insecure_relay_tls("wss://relay.damus.io"));
    }
}

fn load_or_create_cookie_key(data_dir: &std::path::Path) -> anyhow::Result<[u8; 64]> {
    let path = data_dir.join("cookie.key");
    if path.exists() {
        let bytes = std::fs::read(&path).with_context(|| format!("read {}", path.display()))?;
        if bytes.len() == 64 {
            let mut out = [0u8; 64];
            out.copy_from_slice(&bytes);
            return Ok(out);
        }
        // Wrong length: regenerate. Existing sessions will be invalidated,
        // which is fine — we only get here if the file was truncated.
        tracing::warn!("{} has unexpected length, regenerating", path.display());
    }
    let mut out = [0u8; 64];
    rand::rngs::OsRng.fill_bytes(&mut out);
    std::fs::write(&path, &out[..]).with_context(|| format!("write {}", path.display()))?;
    set_owner_only(&path)?;
    Ok(out)
}

#[cfg(unix)]
fn set_owner_only(path: &std::path::Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let perm = std::fs::Permissions::from_mode(0o600);
    std::fs::set_permissions(path, perm)
        .with_context(|| format!("chmod 0600 {}", path.display()))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_owner_only(_path: &std::path::Path) -> anyhow::Result<()> {
    Ok(())
}
