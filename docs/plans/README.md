# Future feature plans

Design notes for work not yet implemented in code. These mirror the Cursor planning session for wallet HD addresses and on-chain transfers.

| Document | Feature |
|----------|---------|
| [wallet-xpub-derived-addresses.md](wallet-xpub-derived-addresses.md) | Optional xpub per wallet, derived Receive/Change viewer, skip/used/next address, guarded xpub & wallet removal, delete-wallet guard |
| [utxo-transfer.md](utxo-transfer.md) | **Transfer** flow: multi-select UTXOs, destination (manual or xpub-derived), network fees, consolidation; distinct from tax **Spend** records |

Both were written for the relay apps. Transfers are now in [SCHEMA.md](../../SCHEMA.md) §3, and watching a wallet by its public configuration in §6.3 (milestone M11).
