# Platform split and compatibility

Two applications share the same relay and data; they must stay **compatible** and offer the **same feature set**.

## Ownership

| Platform | Owner | Codebase |
|----------|--------|----------|
| **Linux** | Dedicated Linux app dev | `apps/linux/` (Rust CLI) |
| **Android** | Dedicated Android dev | `apps/android/` (Kotlin/Compose) |

## Single source of truth (both apps must follow)

- **Data model and events**: [DATA_MODEL.md](DATA_MODEL.md) — d-tags, payloads, schema versions.
- **Schemas**: `packages/spec/schemas/*.json` and `packages/spec/d-tags.md`.
- **Flows and UX**: [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) — login/relay onboarding, purchases, groups, wallets, UTXOs, summary metrics, by-year and by-wallet.

Both apps read/write the **same replaceable events** (kind 30078, NIP-44 encrypted to self) on the user’s relay(s). No platform-specific event shapes or d-tags.

## Compatibility rules

1. **Feature parity** — Every user-facing feature (login, relay setup, purchases, groups, wallets, UTXO list, summary, filters) exists on both Linux and Android with the same semantics.
2. **Same logic** — Android must implement the **same sync logic** as the Linux app: same way of fetching (subscribe/fetch kind 30078, find by d-tag, decrypt), same way of updating (fetch → decrypt → modify array → encrypt → publish replaceable). See [APPLICATION_DESIGN.md](APPLICATION_DESIGN.md) § 2 (core flows) and § 5 (sync logic).
3. **Schema adherence** — Both use the same payload versions and field names from `packages/spec` and DATA_MODEL.md.
4. **No divergence** — New features or schema changes are defined in the spec/docs first, then implemented on both platforms so they stay in sync.

## Where to look when adding a feature

- Add/change **data shapes or d-tags** → update `docs/DATA_MODEL.md` and `packages/spec/`.
- Add/change **user flows or screens** → update `docs/APPLICATION_DESIGN.md`.
- **Linux GUI reference and Android parity** (for cross-platform sync) → [docs/PLATFORM_PARITY.md](PLATFORM_PARITY.md).
- **Linux implementation** → `apps/linux/` only.
- **Android implementation** → `apps/android/` only.

This keeps the two applications compatible while developed by separate agents.
