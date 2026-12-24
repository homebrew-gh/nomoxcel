import type { Purchase, PurchaseGroup, Spend, Utxo } from "./appData";
import { proportionalPurchaseSlicesForUtxos, purchasesByGroupId } from "./costBasis";
import {
  chartHistoryAcquisitionMs,
  parseDateToMs,
} from "./chartDates";
import { disposalsInScope } from "./sales";
import type { SummaryFilterState } from "./summaryFilters";
import { buildTaxLotsForUtxo } from "./taxLotMath";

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
  purchaseGroups: PurchaseGroup[];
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

/** Each lot from the day it was bought, whichever coin holds it now, and what was sold until its sale. */
function buildScopedSatsEvents(ctx: SummaryChartContext): SatsEvent[] {
  const byGroup = purchasesByGroupId(ctx.purchases, ctx.purchaseGroups);
  const events: SatsEvent[] = [];
  for (const utxo of filterUtxosForChart(ctx.utxos, ctx.filters)) {
    for (const lot of buildTaxLotsForUtxo(utxo, byGroup)) {
      const t = lot.acquiredAt?.getTime() ?? chartHistoryAcquisitionMs(utxo, byGroup);
      if (t != null) events.push({ tMillis: t, deltaSats: lot.sats });
    }
  }
  for (const spend of ctx.spends) {
    const sold = parseDateToMs(spend.spend_date);
    if (sold == null) continue;
    for (const d of disposalsInScope(spend, ctx.filters)) {
      const received = spend.source_snapshots?.find((s) => s.utxo.id === d.utxo_id)?.utxo.received_at;
      const lots = d.lots?.length ? d.lots : [{ acquired_at: null, sats_disposed: d.sats_disposed }];
      for (const lot of lots) {
        const bought = parseDateToMs(lot.acquired_at ?? received);
        if (bought == null || bought > sold) continue;
        events.push({ tMillis: bought, deltaSats: lot.sats_disposed }, { tMillis: sold, deltaSats: -lot.sats_disposed });
      }
    }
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

  return proportionalPurchaseSlicesForUtxos(filterUtxosForChart(ctx.utxos, ctx.filters), purchasesByGroupId(ctx.purchases, ctx.purchaseGroups))
    .filter((slice) => slice.purchase.purchase_date.startsWith(year))
    .reduce((sum, slice) => sum + slice.receivedSats, 0);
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
  const first = buildScopedSatsEvents(ctx)[0];
  return first ? first.tMillis - 86_400_000 : null;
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
