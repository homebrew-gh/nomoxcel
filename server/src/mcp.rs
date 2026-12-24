//! NoMoXcel's MCP tools (SCHEMA §5), each a thin call to its route with the agent's own token.

use std::sync::Arc;

use axum::http::Method;
use serde_json::{json, Map, Value};

use homebrew_server::mcp::{arg, enc, McpTool, RouteMap};

/// Each type's route plural and the list filters SCHEMA §3.1 gives it (`owner` goes with all).
pub const LIST_FILTERS: &[(&str, &str, &[&str])] = &[
    ("wallet", "wallets", &["include_archived"]),
    ("fund", "funds", &[]),
    ("purchase", "purchases", &["exchange", "year", "unassigned"]),
    ("purchase_group", "purchase-groups", &["role"]),
    ("allocation", "allocations", &["purchase_group_id", "purchase_id"]),
    ("utxo", "utxos", &["status", "wallet_id", "fund_id", "without_txid", "include_archived"]),
    ("spend", "spends", &["year"]),
    ("spend_input", "spend-inputs", &["spend_id", "utxo_id"]),
    ("spend_lot", "spend-lots", &["spend_id", "purchase_id"]),
    ("transfer", "transfers", &["year"]),
    ("transfer_input", "transfer-inputs", &["transfer_id", "utxo_id"]),
    ("transfer_output", "transfer-outputs", &["transfer_id", "utxo_id"]),
    ("savings_goal", "savings-goals", &[]),
    ("tax_profile", "tax-profiles", &[]),
];

fn s(d: &str) -> Value {
    json!({"type": "string", "description": d})
}

fn tool(name: &'static str, description: &'static str, props: Value, required: &[&str], route: RouteMap) -> McpTool {
    McpTool { name, description, input_schema: json!({"type": "object", "properties": props, "required": required}), route }
}

fn text(v: &Value) -> Option<String> {
    match v {
        Value::String(x) => Some(x.clone()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn route(a: &Map<String, Value>, tail: &str, q: &[String]) -> Result<String, String> {
    let path = format!("/api/v1/households/{}/{tail}", enc(arg(a, "household")?));
    Ok(if q.is_empty() { path } else { format!("{path}?{}", q.join("&")) })
}

pub fn tools() -> Vec<McpTool> {
    vec![
        tool(
            "list_records",
            "List records of one type (wallet, fund, purchase, utxo, spend, transfer, savings_goal, tax_profile; and their parts: purchase_group, allocation, spend_input, spend_lot, transfer_input, transfer_output), with that type's filters and owner (me, a user id, or all). Coins that were sold or moved are listed only when status asks for them, or with include_archived true. Amounts are in sats, prices in USD per BTC.",
            json!({
                "household": s("household slug"),
                "type": s("record type"),
                "filters": {"type": "object", "description": "filters for the type: purchase exchange, year, unassigned; utxo status, wallet_id, fund_id, without_txid; spend and transfer year; or the id of what a part belongs to"},
                "limit": {"type": "integer"},
                "cursor": s("next_cursor from the previous page"),
            }),
            &["household", "type"],
            Arc::new(|a| {
                let t = arg(a, "type")?;
                let (_, plural, allowed) = LIST_FILTERS.iter().find(|(n, _, _)| *n == t).ok_or("unknown type")?;
                let mut q = vec![];
                if let Some(f) = a.get("filters").filter(|f| !f.is_null()) {
                    for (k, v) in f.as_object().ok_or("filters must be an object")? {
                        if k != "owner" && !allowed.contains(&k.as_str()) {
                            return Err(format!("unknown filter {k}"));
                        }
                        let v = text(v).ok_or_else(|| format!("filter {k} must be a string, number or boolean"))?;
                        q.push(format!("{}={}", enc(k), enc(&v)));
                        // Asking for sold or moved coins means wanting to see them.
                        if k == "status" && v != "held" && !f.as_object().is_some_and(|f| f.contains_key("include_archived")) {
                            q.push("include_archived=true".into());
                        }
                    }
                }
                if let Some(l) = a.get("limit").filter(|l| !l.is_null()) {
                    q.push(format!("limit={}", l.as_i64().ok_or("limit must be a whole number")?));
                }
                if let Some(c) = a.get("cursor").and_then(Value::as_str) {
                    q.push(format!("cursor={}", enc(c)));
                }
                Ok((Method::GET, route(a, plural, &q)?, None))
            }),
        ),
        tool(
            "btc_price",
            "The last bitcoin price the server fetched, in USD, with its time and source.",
            json!({}),
            &[],
            Arc::new(|_| Ok((Method::GET, "/api/v1/btc/price".into(), None))),
        ),
        tool(
            "portfolio",
            "Bitcoin held, what it cost, what it is worth now, and how many coins have no txid yet: in total, by wallet, by fund and by person.",
            json!({
                "household": s("household slug"),
                "wallet_id": s("one wallet, or none for coins without one"),
                "fund_id": s("one fund, or none for coins without one"),
                "year": s("only what was bought that year, YYYY"),
                "owner": s("me, a user id, or all"),
            }),
            &["household"],
            Arc::new(|a| {
                let q: Vec<String> = ["wallet_id", "fund_id", "year", "owner"].iter().filter_map(|k| a.get(*k).and_then(text).map(|v| format!("{k}={}", enc(&v)))).collect();
                Ok((Method::GET, route(a, "portfolio", &q)?, None))
            }),
        ),
    ]
}
