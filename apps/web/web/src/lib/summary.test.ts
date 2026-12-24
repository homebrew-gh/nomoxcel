import { describe, expect, it } from "vitest";
import type { Purchase, PurchaseGroup, Spend, Utxo } from "./appData";
import { computeSales } from "./sales";
import { buildHistoricalChartPlotPoints, chartHistoryStartMs, chartYearPurchaseStackSats, type SummaryChartContext } from "./summaryChart";
import { computeCagrPct, computeSummaryMetrics, DEFAULT_SUMMARY_FILTERS as ALL, filterableWallets } from "./summaryFilters";

const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
const buy = (id: string, date: string, sats: number, usd: number): Purchase => ({ id, exchange: "Made up", purchase_date: `${date}T00:00:00Z`, btc_amount_sats: sats, btc_price_usd: usd });
const coin = (id: string, sats: number, group: string | null, received: string, wallet = "w"): Utxo => ({ id, txid: "pending", vout: 0, amount_sats: sats, group_id: group, received_at: `${received}T00:00:00Z`, wallet_id: wallet });
const group = (id: string, ...lots: [string, number][]): PurchaseGroup => ({ id, name: id, purchase_ids: lots.map(([p]) => p), allocations: lots.map(([purchase_id, sats]) => ({ purchase_id, sats })) });

// One purchase split over two coins, and another; all moved to a new wallet in 2025.
const purchases = [buy("p1", "2020-01-01", 400, 10_000), buy("p2", "2022-01-01", 100, 40_000)];
const purchaseGroups = [group("g1", ["p1", 300], ["p2", 100]), group("g2", ["p1", 100])];
const utxos = [coin("a", 400, "g1", "2025-06-01"), coin("b", 100, "g2", "2025-06-01", "v")];
const chart = (more: Partial<SummaryChartContext> = {}): SummaryChartContext => ({ filters: ALL, purchases, purchaseGroups, utxos, spends: [], ...more });
const stack = (ctx: SummaryChartContext, ...dates: string[]) => buildHistoricalChartPlotPoints(dates.map((d) => ({ timestamp_millis: day(d), price_usd_per_btc: 1 })), ctx).map((p) => p.stackSatsAtTime);

const sale = (more: Partial<Spend> = {}): Spend => ({
  id: "s", utxo_ids: ["gone"], total_sats: 1_000_000, sell_price_usd: 50_000, exchange_vendor: "Made up", spend_date: "2024-03-01T00:00:00Z", sale_fees_usd: 10,
  utxo_disposals: [{ utxo_id: "gone", sats_disposed: 1_000_000, cost_basis_usd: 200, lots: [{ purchase_id: "p0", acquired_at: "2021-01-01T00:00:00Z", sats_disposed: 1_000_000, basis_usd: 200, is_fallback: false }] }],
  source_snapshots: [{ utxo: coin("gone", 1_000_000, null, "2021-01-02"), group_snapshot: null }],
  ...more,
});

describe("yearly return", () => {
  const now = day("2024-01-01");
  it("counts each purchase from its own day", () => {
    // $100 doubled over four years and $100 bought today: the whole of it did not take four years.
    const flows = [{ date: "2020-01-01", usd: 100 }, { date: "2024-01-01", usd: 100 }];
    expect(computeCagrPct(300, flows, now).cagrPct).toBeCloseTo((2 ** (1 / 4) - 1) * 100, 1);
    expect(computeCagrPct(200, [flows[0]!], now).cagrPct).toBeCloseTo((2 ** (1 / 4) - 1) * 100, 1);
    expect(computeCagrPct(50, [flows[0]!], now).cagrPct).toBeCloseTo((0.5 ** (1 / 4) - 1) * 100, 1);
  });
  it("says nothing without a price or a cost, or before a year has passed", () => {
    expect(computeCagrPct(null, [{ date: "2020-01-01", usd: 1 }], now).cagrPct).toBeNull();
    expect(computeCagrPct(5, [], now).cagrPct).toBeNull();
    const young = computeCagrPct(110, [{ date: "2023-12-01", usd: 100 }], now);
    expect([young.cagrPct, young.cagrSpanDays]).toEqual([null, 31]);
  });
});

describe("the chart", () => {
  it("follows each purchase from the day it was bought, also after a move and when split over coins", () => {
    expect(stack(chart(), "2019-12-31", "2020-01-02", "2022-01-02", "2025-07-01")).toEqual([0, 400, 500, 500]);
    expect(chartHistoryStartMs(chart())).toBe(day("2019-12-31"));
  });
  it("holds what was sold until its sale", () => {
    expect(stack(chart({ utxos: [], spends: [sale()] }), "2020-12-31", "2021-01-02", "2024-02-28", "2024-03-02")).toEqual([0, 1_000_000, 1_000_000, 0]);
    expect(stack(chart({ filters: { ...ALL, walletId: "v" }, spends: [sale()] }), "2021-01-02", "2025-07-01")).toEqual([100, 100]);
  });
  it("shows for a year the same sats as the card above it", () => {
    for (const filters of [{ ...ALL, year: "2020" }, { ...ALL, year: "2020", walletId: "v" }]) {
      const card = computeSummaryMetrics(purchases, utxos, filters, null, purchaseGroups).totalSats;
      expect(chartYearPurchaseStackSats(chart({ filters }))).toBeCloseTo(card, 6);
    }
    expect(chartYearPurchaseStackSats(chart({ filters: { ...ALL, year: "2020" } }))).toBeCloseTo(400, 6);
  });
});

describe("what was sold", () => {
  it("is worked out from the sales, by year and wallet", () => {
    expect(computeSales([sale()], ALL)).toEqual({ sats: 1_000_000, proceedsUsd: 490, basisUsd: 200, noBasisSats: 0 });
    expect(computeSales([sale()], { ...ALL, year: "2023" }).sats).toBe(0);
    expect(computeSales([sale()], { ...ALL, walletId: "v" }).sats).toBe(0);
    expect(computeSales([sale()], { ...ALL, walletId: "w" }).sats).toBe(1_000_000);
  });
  it("tells which sats have no cost recorded", () => {
    expect(computeSales([sale({ utxo_disposals: null, source_snapshots: null })], ALL)).toEqual({ sats: 1_000_000, proceedsUsd: 490, basisUsd: 0, noBasisSats: 1_000_000 });
  });
});

it("an archived wallet can be filtered by only while it holds coins", () => {
  const wallets = [{ id: "w", name: "W" }, { id: "v", name: "V", archived_at: "2025" }, { id: "x", name: "X", archived_at: "2025" }, { id: "y", name: "Y" }];
  expect(filterableWallets(wallets, utxos).map((w) => w.id)).toEqual(["w", "v", "y"]);
});
