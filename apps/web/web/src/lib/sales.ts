/** What was sold, of the coins a filter covers: the same sums as the Android app's `computeSales`. */
import type { Spend, UtxoDisposal } from "./appData";
import type { SummaryFilterState } from "./summaryFilters";

export type Sales = {
  sats: number;
  /** After the sales' own fees. */
  proceedsUsd: number;
  basisUsd: number;
  /** Sats sold with no cost recorded. */
  noBasisSats: number;
};

type Scope = Pick<SummaryFilterState, "fundId" | "walletId">;

/** The coins of a sale that were in the fund and wallet picked when they were sold. */
export function disposalsInScope(spend: Spend, scope: Scope): UtxoDisposal[] {
  const all = spend.utxo_disposals ?? [];
  if (!scope.fundId && !scope.walletId) return all;
  const coins = new Map((spend.source_snapshots ?? []).map((s) => [s.utxo.id, s.utxo]));
  return all.filter((d) => {
    const coin = coins.get(d.utxo_id);
    return coin && (!scope.fundId || coin.fund_id === scope.fundId) && (!scope.walletId || coin.wallet_id === scope.walletId);
  });
}

export function computeSales(spends: Spend[], filters: SummaryFilterState): Sales {
  const out: Sales = { sats: 0, proceedsUsd: 0, basisUsd: 0, noBasisSats: 0 };
  for (const s of spends) {
    if (filters.year && !s.spend_date?.startsWith(filters.year)) continue;
    const net = s.total_sats * (s.sell_price_usd / 100_000_000) - (s.sale_fees_usd ?? 0);
    // An old sale that names no coins still counts while nothing is filtered.
    if (!s.utxo_disposals?.length && !filters.fundId && !filters.walletId) {
      out.sats += s.total_sats;
      out.noBasisSats += s.total_sats;
      out.proceedsUsd += net;
    }
    for (const d of disposalsInScope(s, filters)) {
      out.sats += d.sats_disposed;
      if (d.cost_basis_usd) out.basisUsd += d.cost_basis_usd;
      else out.noBasisSats += d.sats_disposed;
      if (s.total_sats > 0) out.proceedsUsd += (net * d.sats_disposed) / s.total_sats;
    }
  }
  return out;
}
