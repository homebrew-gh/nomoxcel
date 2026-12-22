//! nomoxcel-utxo CLI: Bitcoin UTXO metadata synced to your NIP-42 Nostr relay (encrypted with NIP-44).

use anyhow::Result;
use clap::{Parser, Subcommand};
use nomoxcel_utxo::{
    credentials, decrypt_from_self, encrypt_to_self, fetch_app_data_events, fetch_events,
    fetch_purchases_from_events, generate_identity_keys, get_keys, get_relay_url,
    save_purchases_plan, send_deletion_event,
    send_event, Keys, Purchase, RelayConnectOptions, Utxo, UtxoListPayload, D_TAG_FUNDS,
    D_TAG_PURCHASES, D_TAG_PURCHASE_GROUPS, D_TAG_SETTINGS, D_TAG_SPENDS, D_TAG_UTXOS,
    D_TAG_WALLETS, KIND_APP_DATA,
};
use nostr::event::Tag;
use nostr::{Event, EventBuilder, Filter, Kind, ToBech32};
use nostr_sdk::Client;
use std::io::{self, Write};
use std::time::Duration;

#[derive(Parser)]
#[command(name = "nomoxcel-utxo")]
#[command(about = "Bitcoin UTXO manager (Nostr NIP-42 + NIP-44)", long_about = None)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Show config (relay URL from env; never prints secret key).
    Config,

    /// List UTXOs from relay (fetch, decrypt, print). Requires NOSTR_SECRET_KEY and relay.
    List {
        /// Relay URL (overrides NOMOXCEL_RELAY_URL env).
        #[arg(long, env = "NOMOXCEL_RELAY_URL")]
        relay_url: Option<String>,
    },

    /// Add a UTXO record and publish to relay.
    Add {
        /// Transaction ID (hex, 64 chars).
        #[arg(long)]
        txid: String,
        /// Output index.
        #[arg(long)]
        vout: u32,
        /// Amount in satoshis.
        #[arg(long, alias = "amount_sats")]
        amount_sats: u64,
        /// Optional label.
        #[arg(long)]
        label: Option<String>,
        #[arg(long, env = "NOMOXCEL_RELAY_URL")]
        relay_url: Option<String>,
    },

    /// Generate a new Nostr keypair (for first-time setup; backup the secret key securely).
    Keygen,

    /// Test if the relay receives and stores content (publish a kind 1 note, then fetch it back).
    TestRelay {
        #[arg(long, env = "NOMOXCEL_RELAY_URL")]
        relay_url: Option<String>,
        /// Prompt for the nsec to use for this test, ignoring env/stored CLI credentials.
        #[arg(long)]
        prompt_secret: bool,
        /// Accept self-signed LAN TLS (Start9 wss://). Prefer ws:// or installing the Start9 CA when possible.
        #[arg(long)]
        insecure_relay_tls: bool,
    },

    /// Copy NoMoXcel kind-30078 events from one relay to another without decrypting them.
    RelayCopy {
        /// Source relay URL, e.g. your NAS relay reachable over Tailscale.
        #[arg(long = "from")]
        from_relay: String,
        /// Destination relay URL, e.g. your Start9 relay reachable over Holesail/LAN.
        #[arg(long = "to")]
        to_relay: String,
        /// Show what would be copied without publishing to the destination.
        #[arg(long)]
        dry_run: bool,
        /// Also fetch recent events by this pubkey across all kinds to diagnose wrong relay/key/path.
        #[arg(long)]
        inspect_author: bool,
        /// Prompt for the nsec to use for this copy, ignoring env/stored CLI credentials.
        #[arg(long)]
        prompt_secret: bool,
        /// Accept self-signed LAN TLS (Start9 wss://). Prefer ws:// or installing the Start9 CA when possible.
        #[arg(long)]
        insecure_relay_tls: bool,
    },

    /// Log in: enter nsec and relay URL; stored for future runs. Same flow as Android.
    Login,

    /// Log out: remove stored credentials (nsec and relay URL). Env vars are not touched.
    Logout,

    /// Transaction / purchase records (exchange buys).
    Purchase {
        #[command(subcommand)]
        sub: PurchaseSub,
    },
}

#[derive(Subcommand)]
enum PurchaseSub {
    /// List all purchases from the relay.
    List {
        #[arg(long, env = "NOMOXCEL_RELAY_URL")]
        relay_url: Option<String>,
    },
    /// Add a purchase (exchange, date, amount, price, optional reference).
    Add {
        #[arg(long)]
        exchange: String,
        #[arg(long)]
        purchase_date: String,
        #[arg(long)]
        btc_amount_sats: u64,
        #[arg(long)]
        btc_price_usd: f64,
        #[arg(long)]
        reference_number: Option<String>,
        #[arg(long, env = "NOMOXCEL_RELAY_URL")]
        relay_url: Option<String>,
    },
}

fn relay_connect_opts(insecure_relay_tls: bool) -> RelayConnectOptions {
    RelayConnectOptions {
        insecure_tls: insecure_relay_tls,
    }
}

fn load_keys() -> Result<Keys> {
    get_keys().map_err(anyhow::Error::msg)
}

fn resolve_relay_url(override_url: Option<String>) -> Result<String> {
    get_relay_url(override_url).map_err(|e| anyhow::anyhow!("{}", e))
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    let cli = Cli::parse();
    match cli.command {
        Commands::Config => {
            let relay = resolve_relay_url(None).unwrap_or_else(|_| "(not set)".into());
            println!("NOMOXCEL_RELAY_URL = {}", relay);
            match load_keys() {
                Ok(keys) => {
                    println!("NOSTR_SECRET_KEY   = (set)");
                    println!("Public key (hex):  {}", keys.public_key());
                    println!(
                        "Public key (npub): {}",
                        keys.public_key().to_bech32().unwrap()
                    );
                }
                Err(_) => println!("NOSTR_SECRET_KEY   = (not set)"),
            }
        }
        Commands::List { relay_url } => {
            let relay = resolve_relay_url(relay_url)?;
            let keys = load_keys()?;
            list_utxos(&keys, &relay).await?;
        }
        Commands::Add {
            txid,
            vout,
            amount_sats,
            label,
            relay_url,
        } => {
            let relay = resolve_relay_url(relay_url)?;
            let keys = load_keys()?;
            add_utxo(&keys, &relay, &txid, vout, amount_sats, label).await?;
        }
        Commands::Login => run_login().await?,
        Commands::Logout => {
            credentials::logout_credentials()?;
            println!("Logged out. Stored credentials removed.");
        }
        Commands::Keygen => {
            let keys = Keys::generate();
            println!("Public key (hex):   {}", keys.public_key());
            println!(
                "Public key (npub):  {}",
                keys.public_key().to_bech32().unwrap()
            );
            println!("Secret key (hex):   {}", keys.secret_key().to_secret_hex());
            println!("\nStore the secret key securely. Set NOSTR_SECRET_KEY to the hex value (or nsec if you convert it).");
        }
        Commands::TestRelay {
            relay_url,
            prompt_secret,
            insecure_relay_tls,
        } => {
            let relay = resolve_relay_url(relay_url)?;
            let keys = if prompt_secret {
                prompt_keys_for_one_run()?
            } else {
                load_keys()?
            };
            let opts = relay_connect_opts(insecure_relay_tls);
            test_relay(&keys, &relay, opts).await?;
        }
        Commands::RelayCopy {
            from_relay,
            to_relay,
            dry_run,
            inspect_author,
            prompt_secret,
            insecure_relay_tls,
        } => {
            let keys = if prompt_secret {
                prompt_keys_for_one_run()?
            } else {
                load_keys()?
            };
            let opts = relay_connect_opts(insecure_relay_tls);
            copy_nomoxcel_events(&keys, &from_relay, &to_relay, dry_run, inspect_author, opts)
                .await?;
        }
        Commands::Purchase { sub } => {
            let relay = resolve_relay_url(match &sub {
                PurchaseSub::List { relay_url } => relay_url.clone(),
                PurchaseSub::Add { relay_url, .. } => relay_url.clone(),
            })?;
            let keys = load_keys()?;
            match sub {
                PurchaseSub::List { .. } => list_purchases(&keys, &relay).await?,
                PurchaseSub::Add {
                    exchange,
                    purchase_date,
                    btc_amount_sats,
                    btc_price_usd,
                    reference_number,
                    ..
                } => {
                    add_purchase(
                        &keys,
                        &relay,
                        &exchange,
                        &purchase_date,
                        btc_amount_sats,
                        btc_price_usd,
                        reference_number.as_deref(),
                    )
                    .await?
                }
            }
        }
    }
    Ok(())
}

fn is_valid_nsec_format(s: &str) -> bool {
    let s = s.trim();
    s.starts_with("nsec1") || (s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
}

fn prompt_keys_for_one_run() -> Result<Keys> {
    let nsec = rpassword::prompt_password("Secret key for this run (nsec1... or hex): ")
        .map_err(|e| anyhow::anyhow!("Failed to read secret key: {}", e))?;
    let nsec = nsec.trim();
    if nsec.is_empty() {
        anyhow::bail!("Secret key cannot be empty.");
    }
    if !is_valid_nsec_format(nsec) {
        anyhow::bail!("Invalid format. Use nsec1... or 64-character hex.");
    }
    Keys::parse(nsec).map_err(|e| anyhow::anyhow!("Invalid key: {}", e))
}

async fn run_login() -> Result<()> {
    println!("nomoxcel-utxo login");
    println!(
        "Enter your Nostr secret key (nsec), or generate a new private identity for NoMoXcel."
    );
    println!(
        "Credentials are stored in {} and used only to sign and decrypt your data.",
        credentials::credentials_path()
            .and_then(|p| p.parent().map(|q| q.display().to_string()))
            .unwrap_or_else(|| "~/.config/nomoxcel-utxo".into())
    );
    print!("Choice: [1] Enter existing nsec  [2] Generate new identity  (default 1): ");
    io::stdout().flush()?;
    let mut choice = String::new();
    io::stdin().read_line(&mut choice)?;
    let choice = choice.trim();

    let (keys, nsec) = if choice == "2" || choice.eq_ignore_ascii_case("new") {
        let (keys, nsec, npub) = generate_identity_keys();
        println!();
        println!("*** New identity generated. Save your secret key now — it cannot be recovered. ***");
        println!();
        println!("Public key (npub):  {}", npub);
        println!("Secret key (nsec):  {}", nsec);
        println!();
        print!("Type 'yes' after you have saved the nsec: ");
        io::stdout().flush()?;
        let mut confirm = String::new();
        io::stdin().read_line(&mut confirm)?;
        if confirm.trim() != "yes" {
            anyhow::bail!("Login cancelled. Save your nsec before continuing.");
        }
        (keys, nsec)
    } else {
        let nsec = rpassword::prompt_password("Secret key (nsec1... or hex): ")
            .map_err(|e| anyhow::anyhow!("Failed to read secret key: {}", e))?;
        let nsec = nsec.trim().to_string();
        if nsec.is_empty() {
            anyhow::bail!("Secret key cannot be empty.");
        }
        if !is_valid_nsec_format(&nsec) {
            anyhow::bail!("Invalid format. Use nsec1... or 64-character hex.");
        }
        let keys = Keys::parse(&nsec).map_err(|e| anyhow::anyhow!("Invalid key: {}", e))?;
        (keys, nsec)
    };

    println!(
        "Key OK (pubkey: {}...).",
        keys.public_key()
            .to_bech32()
            .unwrap()
            .chars()
            .take(12)
            .collect::<String>()
    );

    print!("Relay URL (wss://...): ");
    io::stdout().flush()?;
    let mut relay_url = String::new();
    io::stdin().read_line(&mut relay_url)?;
    let relay_url = relay_url.trim();
    if relay_url.is_empty() {
        anyhow::bail!("Relay URL cannot be empty.");
    }
    if !relay_url.starts_with("wss://") && !relay_url.starts_with("ws://") {
        anyhow::bail!("Relay URL must start with wss:// or ws://");
    }

    println!();
    println!("*** Do not use public relays for sensitive financial information. Use only a relay you control or trust. ***");
    println!();
    println!("Connecting to relay...");
    let client = Client::new(keys.clone());
    client.add_relay(relay_url).await?;
    client.connect().await;
    client.wait_for_connection(Duration::from_secs(15)).await;
    println!("Connected.");
    client.shutdown().await;

    credentials::write_credentials(&nsec, relay_url)?;
    println!("Credentials saved. You can now run list, add, etc.");
    Ok(())
}

async fn list_utxos(keys: &Keys, relay_url: &str) -> Result<()> {
    let events = fetch_app_data_events(keys, relay_url, RelayConnectOptions::default())
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    let event = events
        .iter()
        .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_UTXOS))
        .or_else(|| events.first());

    let event = match event {
        Some(e) => e,
        None => {
            if events.is_empty() {
                println!("No UTXO list on relay (empty or not found).");
                println!("  (Relay returned 0 events for your pubkey + kind 30078. Check: auth, whitelist, and that add actually succeeded on the relay.)");
            } else {
                println!("No UTXO list on relay (empty or not found).");
                println!(
                    "  (Relay returned {} event(s) for kind 30078 but none with d-tag {}.)",
                    events.len(),
                    D_TAG_UTXOS
                );
            }
            return Ok(());
        }
    };
    let payload = match decrypt_from_self::<UtxoListPayload>(keys, &event.content) {
        Ok(p) => p,
        Err(e) => {
            anyhow::bail!("Failed to decrypt UTXO list: {}", e);
        }
    };

    println!("Updated: {}", payload.updated_at);
    println!("UTXOs: {}", payload.utxos.len());
    for u in &payload.utxos {
        println!(
            "  {}  txid={} vout={}  amount_sats={}  label={:?}",
            u.id, u.txid, u.vout, u.amount_sats, u.label
        );
    }
    Ok(())
}

async fn add_utxo(
    keys: &Keys,
    relay_url: &str,
    txid: &str,
    vout: u32,
    amount_sats: u64,
    label: Option<String>,
) -> Result<()> {
    let id = Utxo::id_from(txid, vout);
    let new_utxo = Utxo {
        id: id.clone(),
        txid: txid.to_string(),
        vout,
        amount_sats,
        label,
        block_height: None,
        derivation_hint: None,
        wallet_id: None,
        address: None,
        cost_basis_usd: None,
        fees_sats: None,
        group_id: None,
        received_at: None,
        fund_id: None,
    };

    let events = fetch_app_data_events(keys, relay_url, RelayConnectOptions::default())
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    let utxo_event = events
        .iter()
        .find(|e| e.tags.identifier().as_deref() == Some(D_TAG_UTXOS));

    let mut utxos = if let Some(ev) = utxo_event {
        match decrypt_from_self::<UtxoListPayload>(keys, &ev.content) {
            Ok(p) => p.utxos,
            Err(_) => vec![],
        }
    } else {
        vec![]
    };

    if utxos.iter().any(|u| u.id == new_utxo.id) {
        anyhow::bail!("UTXO {} already in list", id);
    }
    utxos.push(new_utxo);

    let payload = UtxoListPayload {
        v: 1,
        updated_at: chrono::Utc::now().to_rfc3339(),
        utxos,
    };
    let ciphertext = encrypt_to_self(keys, &payload)?;

    let event = EventBuilder::new(Kind::Custom(KIND_APP_DATA), &ciphertext)
        .tag(Tag::identifier(D_TAG_UTXOS))
        .sign_with_keys(keys)?;

    send_event(keys, relay_url, &event, RelayConnectOptions::default())
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    println!("Published UTXO {} to relay.", id);
    Ok(())
}

async fn list_purchases(keys: &Keys, relay_url: &str) -> Result<()> {
    let events = fetch_app_data_events(keys, relay_url, RelayConnectOptions::default())
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    let purchases = match fetch_purchases_from_events(&events, keys) {
        Ok(p) => p,
        Err(e) => anyhow::bail!("Failed to load purchases: {}", e),
    };

    println!("Purchases: {}", purchases.len());
    for p in &purchases {
        let usd = p.btc_amount_sats as f64 * (p.btc_price_usd / 100_000_000.0);
        println!(
            "  {}  {}  {}  {} sats @ {} USD  ref={:?}  (≈{:.2} USD)",
            p.id,
            p.exchange,
            p.purchase_date,
            p.btc_amount_sats,
            p.btc_price_usd,
            p.reference_number,
            usd
        );
    }
    Ok(())
}

async fn add_purchase(
    keys: &Keys,
    relay_url: &str,
    exchange: &str,
    purchase_date: &str,
    btc_amount_sats: u64,
    btc_price_usd: f64,
    reference_number: Option<&str>,
) -> Result<()> {
    let events = fetch_app_data_events(keys, relay_url, RelayConnectOptions::default())
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    let mut purchases = match fetch_purchases_from_events(&events, keys) {
        Ok(p) => p,
        Err(_) => vec![],
    };

    let id = uuid::Uuid::new_v4().to_string();
    let new_purchase = Purchase {
        id: id.clone(),
        exchange: exchange.to_string(),
        purchase_date: purchase_date.to_string(),
        btc_amount_sats,
        btc_price_usd,
        reference_number: reference_number.map(String::from),
        group_id: None,
    };
    purchases.push(new_purchase.clone());

    let (new_events, to_delete) =
        save_purchases_plan(keys, &events, &purchases).map_err(|e| anyhow::anyhow!("{}", e))?;
    for ev in &new_events {
        send_event(keys, relay_url, ev, RelayConnectOptions::default())
            .await
            .map_err(|e| anyhow::anyhow!("{}", e))?;
    }
    for id in &to_delete {
        let _ = send_deletion_event(keys, relay_url, id, RelayConnectOptions::default()).await;
    }

    let usd = new_purchase.btc_amount_sats as f64 * (new_purchase.btc_price_usd / 100_000_000.0);
    println!(
        "Published purchase {} ({} sats @ {} USD, ≈{:.2} USD) to relay.",
        id, new_purchase.btc_amount_sats, new_purchase.btc_price_usd, usd
    );
    Ok(())
}

async fn test_relay(keys: &Keys, relay_url: &str, opts: RelayConnectOptions) -> Result<()> {
    println!("Connecting to {} ...", relay_url);
    if opts.insecure_tls && relay_url.starts_with("wss://") {
        println!("  (TLS: accepting self-signed / private LAN certificate)");
    }
    println!(
        "  pubkey: {}",
        keys.public_key().to_bech32().unwrap()
    );
    println!("  pubkey (hex): {}", keys.public_key());

    let msg = format!(
        "nomoxcel-utxo relay test at {}",
        chrono::Utc::now().to_rfc3339()
    );
    let event = EventBuilder::new(Kind::TextNote, &msg).sign_with_keys(keys)?;

    println!("Publishing test note ...");
    send_event(keys, relay_url, &event, opts)
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    println!("Publish accepted by relay.");

    tokio::time::sleep(Duration::from_secs(2)).await;

    let filter = Filter::new()
        .author(keys.public_key())
        .kind(Kind::TextNote)
        .limit(5);
    let events = match fetch_events(keys, relay_url, filter, opts).await {
        Ok(events) => events,
        Err(e) => {
            println!(
                "Publish worked, but fetch failed: {e}\n\
                 Check relay logs and that your pubkey hex is whitelisted for reads."
            );
            return Ok(());
        }
    };

    let found = events.iter().any(|e| e.content == msg);
    if found {
        println!("OK: Relay received and stored the event; fetched it back.");
    } else if events.is_empty() {
        println!("No events returned. Relay may require auth or may not be returning events.");
    } else {
        println!(
            "Received {} event(s) but not the one we just sent (content mismatch).",
            events.len()
        );
    }
    Ok(())
}

async fn copy_nomoxcel_events(
    keys: &Keys,
    from_relay: &str,
    to_relay: &str,
    dry_run: bool,
    inspect_author: bool,
    opts: RelayConnectOptions,
) -> Result<()> {
    println!("Fetching NoMoXcel app-data from source relay...");
    println!("  from: {}", from_relay);
    println!("  pubkey: {}", keys.public_key().to_bech32().unwrap());
    let events = fetch_nomoxcel_copy_source_events(keys, from_relay, opts).await?;
    let mut nomoxcel_events: Vec<&Event> = events
        .iter()
        .filter(|event| is_nomoxcel_app_data_event(event))
        .collect();
    nomoxcel_events.sort_by_key(|event| event.tags.identifier().unwrap_or(""));

    println!(
        "Found {} kind-30078 event(s), {} NoMoXcel event(s).",
        events.len(),
        nomoxcel_events.len()
    );
    if !events.is_empty() && nomoxcel_events.is_empty() {
        println!("Kind-30078 d-tags found on source relay:");
        for event in &events {
            println!("  {}", event.tags.identifier().unwrap_or("(missing d-tag)"));
        }
    }
    for event in &nomoxcel_events {
        println!(
            "  {}  {}",
            event.tags.identifier().unwrap_or("(missing d-tag)"),
            event.id
        );
    }

    if inspect_author {
        inspect_recent_author_events(keys, from_relay, opts).await?;
    } else if events.is_empty() {
        println!("Tip: rerun with --inspect-author to see whether this relay has any recent events for this pubkey.");
    }

    if dry_run {
        println!("Dry run only; nothing was published.");
        return Ok(());
    }
    if nomoxcel_events.is_empty() {
        println!("Nothing to copy.");
        return Ok(());
    }

    println!("Publishing signed events to destination relay...");
    println!("  to: {}", to_relay);
    let mut copied = 0usize;
    for event in nomoxcel_events {
        send_event(keys, to_relay, event, opts)
            .await
            .map_err(|e| anyhow::anyhow!("{}", e))?;
        copied += 1;
        println!(
            "  copied {} ({})",
            event.tags.identifier().unwrap_or("(missing d-tag)"),
            event.id
        );
    }

    println!("Copied {} NoMoXcel event(s).", copied);
    println!("Point NoMoXcel at the destination relay and refresh to verify.");
    Ok(())
}

async fn fetch_nomoxcel_copy_source_events(
    keys: &Keys,
    relay_url: &str,
    opts: RelayConnectOptions,
) -> Result<Vec<Event>> {
    let filter = Filter::new()
        .author(keys.public_key())
        .kind(Kind::Custom(KIND_APP_DATA))
        .limit(1024);
    fetch_events(keys, relay_url, filter, opts)
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))
}

async fn inspect_recent_author_events(
    keys: &Keys,
    relay_url: &str,
    opts: RelayConnectOptions,
) -> Result<()> {
    println!("Inspecting recent source relay events for this pubkey across all kinds...");
    let filter = Filter::new().author(keys.public_key()).limit(50);
    let events = fetch_events(keys, relay_url, filter, opts)
        .await
        .map_err(|e| anyhow::anyhow!("{}", e))?;

    if events.is_empty() {
        println!("  No recent events returned for this pubkey.");
        println!("  Likely causes: wrong nsec, wrong relay URL/path, relay auth/ACL, or data lives on a different relay.");
        return Ok(());
    }

    println!("  Recent events returned: {}", events.len());
    for event in events.iter().take(50) {
        println!(
            "  kind={} d-tag={} id={}",
            event.kind.as_u16(),
            event.tags.identifier().unwrap_or("-"),
            event.id
        );
    }
    Ok(())
}

fn is_nomoxcel_app_data_event(event: &Event) -> bool {
    if event.kind != Kind::Custom(KIND_APP_DATA) {
        return false;
    }
    let Some(d_tag) = event.tags.identifier() else {
        return false;
    };
    d_tag == D_TAG_PURCHASES
        || d_tag.starts_with("io.nomoxcel.utxo.purchases.s.")
        || d_tag.starts_with(&format!("{}.", D_TAG_PURCHASES))
        || d_tag == D_TAG_UTXOS
        || d_tag.starts_with("io.nomoxcel.utxo.utxos.s.")
        || d_tag == D_TAG_SPENDS
        || d_tag.starts_with("io.nomoxcel.utxo.spends.s.")
        || d_tag == D_TAG_WALLETS
        || d_tag == D_TAG_FUNDS
        || d_tag == D_TAG_PURCHASE_GROUPS
        || d_tag == D_TAG_SETTINGS
}
