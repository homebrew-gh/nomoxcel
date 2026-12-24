import type { Fund, Purchase, PurchaseGroup, Utxo, Wallet } from "./appData";
import { fundDisplayName, walletDisplayName } from "./appData";
import {
  investedUsdFromSlices,
  investedUsdFromUtxos,
  proportionalPurchaseSlicesForUtxos,
  purchasesByGroupId,
  purchasesFromSlices,
} from "./costBasis";
import { parseDateToMs } from "./chartDates";
import { buildTaxLotsForUtxo, type TaxLotSlice } from "./taxLotMath";

const MS_PER_DAY = 86_400_000;
const DAYS_PER_YEAR = 365.25;

export type SummaryFilterState = {
  fundId: string | null;
  walletId: string | null;
  year: string | null;
};

export const DEFAULT_SUMMARY_FILTERS: SummaryFilterState = {
  fundId: null,
  walletId: null,
  year: null,
};

export type SummaryMetrics = {
  mode: "all_time" | "year";
  totalSats: number;
  investedUsd: number;
  costBasisAvgPerBtc: number | null;
  purchaseCount: number;
  networkFeesSats: number;
  utxoCount: number;
  currentValueUsd: number | null;
  unrealizedPlUsd: number | null;
  returnPct: number | null;
  cagrPct: number | null;
  cagrSpanDays: number | null;
};

/** An archived wallet is out of the way unless it still holds something. */
export function filterableWallets(wallets: Wallet[], utxos: Utxo[]): Wallet[] {
  return wallets.filter((w) => !w.archived_at || utxos.some((u) => u.wallet_id === w.id));
}

/** The years something was bought in, the newest first. */
export function availableSummaryYears(
  purchases: Purchase[],
): string[] {
  const years = new Set<string>();
  for (const purchase of purchases) {
    const year = purchase.purchase_date.slice(0, 4);
    if (year.length === 4) years.add(year);
  }
  return [...years].sort((a, b) => b.localeCompare(a));
}

export function hasActiveSummaryFilters(filters: SummaryFilterState): boolean {
  return (
    filters.fundId != null ||
    filters.walletId != null ||
    filters.year != null
  );
}

export function summaryFilterLabel(
  filters: SummaryFilterState,
  funds: Fund[],
  wallets: Wallet[],
): string {
  const fundPart = filters.fundId
    ? fundDisplayName(filters.fundId, funds)
    : "All funds";
  const walletPart = filters.walletId
    ? walletDisplayName(filters.walletId, wallets)
    : "All wallets";
  const yearPart = filters.year ?? "All years";
  return `${fundPart} · ${walletPart} · ${yearPart}`;
}


export function filterUtxosForSummary(
  utxos: Utxo[],
  filters: SummaryFilterState,
): Utxo[] {
  let result = utxos;
  if (filters.fundId) {
    result = result.filter((utxo) => utxo.fund_id === filters.fundId);
  }
  if (filters.walletId) {
    result = result.filter((utxo) => utxo.wallet_id === filters.walletId);
  }
  return result;
}

/**
 * The sats the app shows as yours: every sat held. A coin's amount is already what arrived, so its
 * fee isn't taken off a second time (SCHEMA Q6).
 */
export function spendableSatsFromUtxos(utxos: Utxo[]): number {
  return utxos.reduce((sum, utxo) => sum + utxo.amount_sats, 0);
}

export type CostFlow = { date: string | null | undefined; usd: number };

/** What each lot of these coins cost, and when it was bought. */
export function costFlows(lots: TaxLotSlice[]): CostFlow[] {
  return lots.filter((l) => l.basisUsd > 0).map((l) => ({ date: l.acquiredAt?.toISOString(), usd: l.basisUsd }));
}

/**
 * The yearly return: the one rate at which every purchase, each growing from its own day, makes up
 * today's value. Under a year it would blow a few weeks up into a year, so then there is none.
 */
export function computeCagrPct(
  currentValueUsd: number | null,
  flows: CostFlow[],
  asOfMs = Date.now(),
): { cagrPct: number | null; cagrSpanDays: number | null } {
  const dated = flows.map((f) => ({ usd: f.usd, ms: parseDateToMs(f.date) }));
  if (currentValueUsd == null || currentValueUsd <= 0 || !dated.length || dated.some((f) => f.ms == null)) {
    return { cagrPct: null, cagrSpanDays: null };
  }
  const paid = dated.map((f) => ({ usd: f.usd, years: Math.max(0, (asOfMs - f.ms!) / MS_PER_DAY / DAYS_PER_YEAR) }));
  const longest = Math.max(...paid.map((f) => f.years));
  const cagrSpanDays = Math.round(longest * DAYS_PER_YEAR);
  if (cagrSpanDays < 365) return { cagrPct: null, cagrSpanDays };
  const worth = (growth: number) => paid.reduce((sum, f) => sum + f.usd * growth ** f.years, 0);
  let [low, high] = [0, 2];
  if (worth(low) >= currentValueUsd) return { cagrPct: null, cagrSpanDays };
  while (worth(high) < currentValueUsd) high *= 2;
  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    if (worth(mid) < currentValueUsd) low = mid;
    else high = mid;
  }
  return { cagrPct: (high - 1) * 100, cagrSpanDays };
}

/** Portfolio metrics for Summary (matches Android fund/wallet/year filter semantics). */
export function computeSummaryMetrics(
  purchases: Purchase[],
  utxos: Utxo[],
  filters: SummaryFilterState,
  btcUsd: number | null,
  purchaseGroups: PurchaseGroup[] = [],
): SummaryMetrics {
  const utxosForMetrics = filterUtxosForSummary(utxos, filters);
  const pricePerSat = btcUsd != null ? btcUsd / 100_000_000 : null;
  const purchasesByGroup = purchasesByGroupId(purchases, purchaseGroups);

  if (filters.year) {
    const year = filters.year;
    const slicesFromYear = proportionalPurchaseSlicesForUtxos(
      utxosForMetrics,
      purchasesByGroup,
    ).filter((slice) => slice.purchase.purchase_date.startsWith(year));
    const purchasesFromYear = purchasesFromSlices(slicesFromYear);

    const totalSats = slicesFromYear.reduce(
      (sum, slice) => sum + slice.receivedSats,
      0,
    );
    const investedUsd = investedUsdFromSlices(slicesFromYear);
    const costBasisAvgPerBtc =
      totalSats > 0 ? (investedUsd / totalSats) * 100_000_000 : null;
    const currentValueUsd =
      pricePerSat != null ? totalSats * pricePerSat : null;
    const unrealizedPlUsd =
      currentValueUsd != null ? currentValueUsd - investedUsd : null;
    const returnPct =
      investedUsd > 0 && unrealizedPlUsd != null
        ? (unrealizedPlUsd / investedUsd) * 100
        : null;
    const { cagrPct, cagrSpanDays } = computeCagrPct(
      currentValueUsd,
      slicesFromYear.map((slice) => ({ date: slice.purchase.purchase_date, usd: investedUsdFromSlices([slice]) })),
    );

    return {
      mode: "year",
      totalSats,
      investedUsd,
      costBasisAvgPerBtc,
      purchaseCount: purchasesFromYear.length,
      networkFeesSats: 0,
      utxoCount: utxosForMetrics.length,
      currentValueUsd,
      unrealizedPlUsd,
      returnPct,
      cagrPct,
      cagrSpanDays,
    };
  }

  const scopedSlices = proportionalPurchaseSlicesForUtxos(
    utxosForMetrics,
    purchasesByGroup,
  );
  const purchasesFiltered = purchasesFromSlices(scopedSlices);
  const lots = utxosForMetrics.flatMap((utxo) => buildTaxLotsForUtxo(utxo, purchasesByGroup));
  const networkFeesSats = utxosForMetrics.reduce(
    (sum, utxo) => sum + (utxo.fees_sats ?? 0),
    0,
  );
  const totalSats = spendableSatsFromUtxos(utxosForMetrics);
  const investedUsd = investedUsdFromUtxos(utxosForMetrics, purchasesByGroup);
  const grossSatsHeld = utxosForMetrics.reduce(
    (sum, utxo) => sum + utxo.amount_sats,
    0,
  );
  const costBasisAvgPerBtc =
    grossSatsHeld > 0 ? (investedUsd / grossSatsHeld) * 100_000_000 : null;
  const currentValueUsd = pricePerSat != null ? totalSats * pricePerSat : null;
  const unrealizedPlUsd =
    currentValueUsd != null ? currentValueUsd - investedUsd : null;
  const returnPct =
    investedUsd > 0 && unrealizedPlUsd != null
      ? (unrealizedPlUsd / investedUsd) * 100
      : null;
  const { cagrPct, cagrSpanDays } = computeCagrPct(currentValueUsd, costFlows(lots));

  return {
    mode: "all_time",
    totalSats,
    investedUsd,
    costBasisAvgPerBtc,
    purchaseCount: purchasesFiltered.length,
    networkFeesSats,
    utxoCount: utxosForMetrics.length,
    currentValueUsd,
    unrealizedPlUsd,
    returnPct,
    cagrPct,
    cagrSpanDays,
  };
}
