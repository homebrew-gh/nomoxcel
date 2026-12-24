//! The NoMoXcel server: bitcoin purchases, the coins they became, sales, moves and cost basis, on
//! the shared `homebrew-server` crate.
//!
//! What every app has (accounts, sign-in, tokens, the change feed, drafts, jobs, backups, MCP) is
//! the crate's; this crate adds what SCHEMA.md says NoMoXcel adds.

// SQL rows are read as tuples beside their query, as in the shared crate (its SPEC §7).
#![allow(clippy::type_complexity, clippy::too_many_arguments)]

use std::sync::Arc;

use homebrew_server::App;

pub mod cards;
pub mod catchup;
pub mod chain;
pub mod check;
pub mod coins;
pub mod exact;
pub mod import;
pub mod judge;
pub mod keys;
pub mod lots;
pub mod mcp;
pub mod moves;
pub mod ops;
pub mod prices;
pub mod routes;
pub mod schema;
pub mod setup;
pub mod summary;
pub mod trace;
pub mod types;
pub mod watch;
pub mod web;

/// The app description the crate runs.
pub fn app() -> App {
    app_on(prices::Prices::from_env("NOMOXCEL"), chain::Chain::from_env("NOMOXCEL"))
}

/// The same, with prices from where a test says, and no Mempool to look anything up on.
pub fn app_with(prices: prices::Prices) -> App {
    app_on(prices, chain::Chain::new(None, &[]))
}

/// The same, with lookups from where a test says too.
pub fn app_on(prices: prices::Prices, chain: chain::Chain) -> App {
    let mut a = App::new("nomoxcel", env!("CARGO_PKG_VERSION"), schema::MIGRATIONS);
    a.records = types::record_types();
    // Household records are shared work (SCHEMA §1.4).
    a.edit_policy = homebrew_server::records::EditPolicy::HouseholdContributors;
    let watching = chain.clone();
    a.routes = Some(Arc::new(move |t| {
        routes::register(t);
        import::register(t);
        prices::register(t);
        chain::register(t, &chain);
        catchup::register(t, &chain);
        watch::register(t, &chain);
    }));
    prices::add(&mut a, prices);
    watch::add(&mut a, watching);
    a.mcp_tools = mcp::tools();
    a.checks = vec![Arc::new(check::sats), Arc::new(check::sharing)];
    // A part's card opens what it belongs to (SCHEMA §4).
    a.card_url = Some(Arc::new(|_slug, rt, rec| match cards::parent(rt.name) {
        Some(("spend", k)) => format!("/spends/{}", rec.str(k).unwrap_or("")),
        Some(("transfer", k)) => format!("/transfers/{}", rec.str(k).unwrap_or("")),
        Some((_, k)) => format!("/purchase-groups/{}", rec.str(k).unwrap_or("")),
        None => format!("/{}/{}", rt.plural, rec.id),
    }));
    a
}
