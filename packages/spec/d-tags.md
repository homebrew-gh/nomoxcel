# d-tag registry

All Nostr events use **kind 30078**. The `d` tag identifies the record type (NIP-78 replaceable events).

| d tag | Description |
|-------|-------------|
| `io.nomoxcel.utxo.settings` | App settings (relay URL, etc.) |
| `io.nomoxcel.utxo.utxos` | Full UTXO list (single replaceable event) |
| `io.nomoxcel.utxo.purchases` | Full list of exchange purchase records |
| `io.nomoxcel.utxo.purchase_groups` | Groups of purchases (assignable to UTXOs) |
| `io.nomoxcel.utxo.wallets` | Wallet definitions, including additive archival state (archived wallets remain resolvable in history) |
| `io.nomoxcel.utxo.funds` | Fund definitions (UTXOs assignable to funds for summary filtering) |
| `io.nomoxcel.utxo.spends` | Spend records (sales/disposals of UTXOs with price, vendor, reference) |
| `io.nomoxcel.utxo.transfers` | Non-sale UTXO moves/consolidations (preserve cost basis lots and wallet id/name snapshots; not a tax disposal) |
| `io.nomoxcel.utxo.tax_profile` | Tax profile for Insights calculators (filing status, income, state, optional user-entered state/local rates, optional MD 2% cap gains surtax flag; payload v3) |
| `io.nomoxcel.utxo.savings_goals` | Savings goal targets for Insights (USD or BTC targets scoped to overall portfolio, fund, or wallet; payload v1) |

Namespace: `io.nomoxcel.utxo.*` – do not use other prefixes for official app data.
