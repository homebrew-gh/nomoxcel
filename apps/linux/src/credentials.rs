//! Stored credentials (nsec + relay URL) under XDG config. Shared by CLI and GUI.

use std::fs;
use std::path::PathBuf;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum CredentialsError {
    #[error("No config directory")]
    NoConfigDir,
    #[error("IO: {0}")]
    Io(#[from] std::io::Error),
    #[error("Credentials file empty")]
    Empty,
    #[error("Relay URL missing in credentials")]
    NoRelayUrl,
}

/// Path to the credentials file (~/.config/nomoxcel-utxo/credentials).
pub fn credentials_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("nomoxcel-utxo").join("credentials"))
}

/// Read (nsec, relay_url) from disk.
pub fn read_credentials() -> Result<(String, String), CredentialsError> {
    let path = credentials_path().ok_or(CredentialsError::NoConfigDir)?;
    let s = fs::read_to_string(&path)?;
    let lines: Vec<&str> = s.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let nsec = lines.first().ok_or(CredentialsError::Empty)?.to_string();
    let relay_url = lines
        .get(1)
        .ok_or(CredentialsError::NoRelayUrl)?
        .to_string();
    Ok((nsec, relay_url))
}

/// Write nsec and relay_url; on Unix set file mode 0600.
pub fn write_credentials(nsec: &str, relay_url: &str) -> Result<(), CredentialsError> {
    let path = credentials_path().ok_or(CredentialsError::NoConfigDir)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, format!("{}\n{}\n", nsec.trim(), relay_url.trim()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&path)?.permissions();
        perms.set_mode(0o600);
        fs::set_permissions(&path, perms)?;
    }
    Ok(())
}

/// Remove the credentials file and relays list.
pub fn logout_credentials() -> Result<(), CredentialsError> {
    if let Some(p) = credentials_path() {
        if p.exists() {
            fs::remove_file(p)?;
        }
    }
    if let Some(p) = relays_path() {
        if p.exists() {
            fs::remove_file(p)?;
        }
    }
    Ok(())
}

/// Path to the relays list file (~/.config/nomoxcel-utxo/relays). One wss:// URL per line.
pub fn relays_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("nomoxcel-utxo").join("relays"))
}

/// Read list of relay URLs. If the relays file exists, use it (wss:// only); otherwise
/// return the primary URL from credentials as the only entry.
pub fn read_relays() -> Result<Vec<String>, CredentialsError> {
    let path = relays_path().ok_or(CredentialsError::NoConfigDir)?;
    if path.exists() {
        let s = fs::read_to_string(&path)?;
        let urls: Vec<String> = s
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && l.starts_with("wss://"))
            .map(String::from)
            .collect();
        return Ok(urls);
    }
    let (_, primary) = read_credentials()?;
    Ok(vec![primary])
}

/// Write the list of relay URLs (one per line). Only wss:// URLs are written.
pub fn write_relays(relays: &[String]) -> Result<(), CredentialsError> {
    let path = relays_path().ok_or(CredentialsError::NoConfigDir)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let content = relays
        .iter()
        .filter(|u| u.starts_with("wss://"))
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    let body = if content.is_empty() {
        String::new()
    } else {
        format!("{}\n", content)
    };
    fs::write(&path, body)?;
    Ok(())
}

/// Returns true if the URL is allowed for user data (wss:// only).
pub fn is_safe_relay_url(url: &str) -> bool {
    let u = url.trim();
    !u.is_empty() && u.starts_with("wss://")
}
