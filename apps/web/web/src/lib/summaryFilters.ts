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

export function availableSummaryYears(
  purchases: Purchase[],
  utxos: Utxo[],
): string[] {
  const years = new Set<string>();
  for (const purchase of purchases) {
    const year = purchase.purchase_date.slice(0, 4);
    if (year.length === 4) years.add(year);
  }
  for (const utxo of utxos) {
    const year = utxo.received_at?.slice(0, 4);
    if (year && year.length === 4) years.add(year);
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


function filterUtxosForSummary(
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

/** Sats available to spend: each UTXO output amount minus its on-chain fees. */
export function spendableSatsFromUtxos(utxos: Utxo[]): number {
  return utxos.reduce(
    (sum, utxo) =>
      sum + Math.max(0, utxo.amount_sats - (utxo.fees_sats ?? 0)),
    0,
  );
}

function earliestPurchaseMs(purchases: Purchase[]): number | null {
  let earliest: number | null = null;
  for (const purchase of purchases) {
    const purchaseMs = parseDateToMs(purchase.purchase_date);
    if (purchaseMs == null) continue;
    if (earliest == null || purchaseMs < earliest) earliest = purchaseMs;
  }
  return earliest;
}

/**
 * CAGR from earliest purchase in scope to now:
 * (current value / invested)^(1 / years) − 1.
 */
export function computeCagrPct(
  currentValueUsd: number | null,
  investedUsd: number,
  purchases: Purchase[],
  asOfMs = Date.now(),
): { cagrPct: number | null; cagrSpanDays: number | null } {
  if (currentValueUsd == null || investedUsd <= 0 || purchases.length === 0) {
    return { cagrPct: null, cagrSpanDays: null };
  }
  const firstMs = earliestPurchaseMs(purchases);
  if (firstMs == null) return { cagrPct: null, cagrSpanDays: null };

  const spanDays = Math.max(1, (asOfMs - firstMs) / MS_PER_DAY);
  const years = spanDays / DAYS_PER_YEAR;
  const growthFactor = currentValueUsd / investedUsd;
  if (growthFactor <= 0) {
    return { cagrPct: null, cagrSpanDays: spanDays };
  }

  return {
    cagrPct: (Math.pow(growthFactor, 1 / years) - 1) * 100,
    cagrSpanDays: spanDays,
  };
}

function returnMetricsForPurchases(
  purchases: Purchase[],
  investedUsd: number,
  currentValueUsd: number | null,
) {
  return computeCagrPct(currentValueUsd, investedUsd, purchases);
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
    const { cagrPct, cagrSpanDays } = returnMetricsForPurchases(
      purchasesFromYear,
      investedUsd,
      currentValueUsd,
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
  const { cagrPct, cagrSpanDays } = returnMetricsForPurchases(
    purchasesFiltered,
    investedUsd,
    currentValueUsd,
  );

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
