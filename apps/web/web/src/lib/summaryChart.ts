import type { Purchase, Spend, Utxo } from "./appData";
import { purchasesByGroupId } from "./costBasis";
import {
  chartHistoryAcquisitionMs,
  parseDateToMs,
} from "./chartDates";
import type { SummaryFilterState } from "./summaryFilters";

export type BtcUsdHistoryPoint = {
  timestamp_millis: number;
  price_usd_per_btc: number;
};

export type ChartPlotPoint = {
  timestampMillis: number;
  usdValue: number;
  stackSatsAtTime: number;
};

export type SummaryChartContext = {
  filters: SummaryFilterState;
  purchases: Purchase[];
  utxos: Utxo[];
  spends: Spend[];
};

type SatsEvent = { tMillis: number; deltaSats: number };

function filterUtxosForChart(utxos: Utxo[], filters: SummaryFilterState): Utxo[] {
  let result = utxos;
  if (filters.fundId) {
    result = result.filter((utxo) => utxo.fund_id === filters.fundId);
  }
  if (filters.walletId) {
    result = result.filter((utxo) => utxo.wallet_id === filters.walletId);
  }
  return result;
}

function spendChartSatsDelta(
  spend: Spend,
  utxoById: Map<string, Utxo>,
): number {
  const inScope = spend.utxo_ids.filter((id) => utxoById.has(id));
  if (inScope.length === 0) return 0;
  if (spend.utxo_disposals?.length) {
    return spend.utxo_disposals
      .filter((d) => utxoById.has(d.utxo_id))
      .reduce((sum, d) => sum + d.sats_disposed, 0);
  }
  const weights = inScope.map((id) => Math.max(1, utxoById.get(id)!.amount_sats));
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (sumW <= 0) return 0;
  let allocated = 0;
  let total = 0;
  for (let i = 0; i < inScope.length; i++) {
    const share =
      i === inScope.length - 1
        ? Math.max(0, spend.total_sats - allocated)
        : Math.floor((spend.total_sats * weights[i]!) / sumW);
    allocated += share;
    total += share;
  }
  return total;
}

function buildScopedSatsEvents(ctx: SummaryChartContext): SatsEvent[] {
  const utxosForMetrics = filterUtxosForChart(ctx.utxos, ctx.filters);
  const utxoById = new Map(utxosForMetrics.map((u) => [u.id, u]));
  const byGroup = purchasesByGroupId(ctx.purchases);
  const events: SatsEvent[] = [];

  for (const utxo of utxosForMetrics) {
    const t = chartHistoryAcquisitionMs(utxo, byGroup);
    if (t == null) continue;
    events.push({ tMillis: t, deltaSats: utxo.amount_sats });
  }

  for (const spend of ctx.spends) {
    const delta = spendChartSatsDelta(spend, utxoById);
    if (delta <= 0) continue;
    const t = parseDateToMs(spend.spend_date);
    if (t == null) continue;
    events.push({ tMillis: t, deltaSats: -delta });
  }

  return events.sort((a, b) => a.tMillis - b.tMillis);
}

function mergeEventsToPlot(
  sortedPrices: BtcUsdHistoryPoint[],
  events: SatsEvent[],
): ChartPlotPoint[] {
  let i = 0;
  let balance = 0;
  const out: ChartPlotPoint[] = [];
  for (const price of sortedPrices) {
    const t = price.timestamp_millis;
    while (i < events.length && events[i]!.tMillis <= t) {
      balance += events[i]!.deltaSats;
      i++;
    }
    const usd = balance * (price.price_usd_per_btc / 100_000_000);
    out.push({ timestampMillis: t, usdValue: usd, stackSatsAtTime: balance });
  }
  return out;
}

export function buildHistoricalChartPlotPoints(
  prices: BtcUsdHistoryPoint[],
  ctx: SummaryChartContext,
): ChartPlotPoint[] {
  if (prices.length === 0) return [];
  const sorted = [...prices].sort(
    (a, b) => a.timestamp_millis - b.timestamp_millis,
  );
  const events = buildScopedSatsEvents(ctx);
  return mergeEventsToPlot(sorted, events);
}

/** UTC calendar-year window for chart zoom when a year filter is active. */
export function chartYearViewRangeMs(year: string): { start: number; end: number } {
  const y = Number.parseInt(year, 10);
  const start = Date.UTC(y, 0, 1);
  const yearEnd = Date.UTC(y, 11, 31, 23, 59, 59, 999);
  return { start, end: Math.min(Date.now(), yearEnd) };
}

/** True when the chart should show that year's purchase sats × BTC/USD (Summary year mode). */
export function chartUsesYearConstantStack(filters: SummaryFilterState): boolean {
  return filters.year != null;
}

/** Purchase sats in the active year, scoped by fund/wallet when set (matches Summary year metrics). */
export function chartYearPurchaseStackSats(ctx: SummaryChartContext): number {
  const year = ctx.filters.year;
  if (!year) return 0;

  const utxosForMetrics = filterUtxosForChart(ctx.utxos, ctx.filters);
  const noUtxoScopeFilter = !ctx.filters.fundId && !ctx.filters.walletId;
  const groupIdsInScope = new Set(
    utxosForMetrics
      .map((utxo) => utxo.group_id)
      .filter((groupId): groupId is string => Boolean(groupId)),
  );

  const purchasesFromYear = noUtxoScopeFilter
    ? ctx.purchases.filter((purchase) => purchase.purchase_date.startsWith(year))
    : ctx.purchases.filter(
        (purchase) =>
          purchase.group_id != null &&
          groupIdsInScope.has(purchase.group_id) &&
          purchase.purchase_date.startsWith(year),
      );

  return purchasesFromYear.reduce(
    (sum, purchase) => sum + purchase.btc_amount_sats,
    0,
  );
}

export function buildConstantStackChartPlotPoints(
  prices: BtcUsdHistoryPoint[],
  stackSats: number,
): ChartPlotPoint[] {
  if (prices.length === 0) return [];
  const sorted = [...prices].sort(
    (a, b) => a.timestamp_millis - b.timestamp_millis,
  );
  return sorted.map((price) => ({
    timestampMillis: price.timestamp_millis,
    usdValue: stackSats * (price.price_usd_per_btc / 100_000_000),
    stackSatsAtTime: stackSats,
  }));
}

export function buildSummaryChartPlotPoints(
  prices: BtcUsdHistoryPoint[],
  ctx: SummaryChartContext,
): ChartPlotPoint[] {
  if (chartUsesYearConstantStack(ctx.filters)) {
    return buildConstantStackChartPlotPoints(
      prices,
      chartYearPurchaseStackSats(ctx),
    );
  }
  return buildHistoricalChartPlotPoints(prices, ctx);
}

export function chartHistoryStartMs(ctx: SummaryChartContext): number | null {
  const utxosForMetrics = filterUtxosForChart(ctx.utxos, ctx.filters);
  if (utxosForMetrics.length === 0) return null;

  const utxoById = new Map(utxosForMetrics.map((u) => [u.id, u]));
  const byGroup = purchasesByGroupId(ctx.purchases);

  let minT = Number.MAX_SAFE_INTEGER;
  for (const utxo of utxosForMetrics) {
    const t = chartHistoryAcquisitionMs(utxo, byGroup);
    if (t != null) minT = Math.min(minT, t);
  }
  for (const spend of ctx.spends) {
    if (!spend.utxo_ids.some((id) => utxoById.has(id))) continue;
    const t = parseDateToMs(spend.spend_date);
    if (t != null) minT = Math.min(minT, t);
  }

  if (minT === Number.MAX_SAFE_INTEGER) return null;
  return minT - 86_400_000;
}

/** Price history fetch start: year window when zoomed to a year, else full scoped timeline. */
export function chartHistoryFetchStartMs(
  ctx: SummaryChartContext,
  showFullHistory: boolean,
): number | null {
  if (ctx.filters.year && !showFullHistory) {
    return chartYearViewRangeMs(ctx.filters.year).start - 86_400_000;
  }
  return chartHistoryStartMs(ctx);
}

/** True when scoped holdings have datable events worth charting. */
export function canBuildSummaryChart(ctx: SummaryChartContext): boolean {
  if (chartUsesYearConstantStack(ctx.filters)) {
    return true;
  }
  return chartHistoryStartMs(ctx) != null;
}
