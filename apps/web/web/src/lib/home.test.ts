import { expect, it } from "vitest";
import type { Purchase, PurchaseGroup, Utxo } from "./appData";
import { purchasesByGroupId } from "./costBasis";
import { formatUsd } from "./format";
import type { Watch } from "./server/watch";
import { attention, coinsToShow, compare, heldTerms, satsWithoutPurchase } from "./home";
import { computeSummaryMetrics, DEFAULT_SUMMARY_FILTERS as ALL } from "./summaryFilters";

const buy = (id: string, date: string, sats: number, usd: number): Purchase => ({ id, exchange: "Made up", purchase_date: `${date}T00:00:00Z`, btc_amount_sats: sats, btc_price_usd: usd });
const coin = (id: string, sats: number, group: string | null, wallet: string | null, fund: string | null = null): Utxo => ({ id, txid: "ab", vout: 0, amount_sats: sats, group_id: group, received_at: "2025-06-01T00:00:00Z", wallet_id: wallet, fund_id: fund });
const group = (id: string, ...lots: [string, number][]): PurchaseGroup => ({ id, name: id, purchase_ids: lots.map(([p]) => p), allocations: lots.map(([purchase_id, sats]) => ({ purchase_id, sats })) });
const M = 1_000_000;
const purchases = [buy("p1", "2020-01-01", 4 * M, 10_000), buy("p2", "2025-03-01", M, 40_000)];
const purchaseGroups = [group("g1", ["p1", 3 * M], ["p2", M]), group("g2", ["p1", M])];
const utxos = [coin("a", 4 * M, "g1", "w", "f"), coin("b", M, "g2", "v"), coin("c", M, null, null)];
const wallets = [{ id: "w", name: "Cold" }, { id: "v", name: "Spending" }];
const data = { purchases, purchaseGroups, utxos, wallets, funds: [{ id: "f", name: "House" }] };
const price = 50_000;

it("sets wallets, funds and years side by side, each with its own cost", () => {
  const rows = (by: "wallet" | "fund" | "year", filters = ALL) => compare(data, by, filters, price).map((r) => [r.id, r.label, r.sats, Math.round(r.costUsd), r.avgUsdPerBtc && Math.round(r.avgUsdPerBtc), Math.round(r.valueUsd!), Math.round(r.gainUsd!)]);
  expect(rows("wallet")).toEqual([["w", "Cold", 4 * M, 700, 17_500, 2000, 1300], ["v", "Spending", M, 100, 10_000, 500, 400], [null, "No wallet", M, 0, null, 500, 500]]);
  expect(rows("fund")).toEqual([["f", "House", 4 * M, 700, 17_500, 2000, 1300], [null, "No fund", 2 * M, 100, 5000, 1000, 900]]);
  expect(rows("year")).toEqual([["2025", "2025", M, 400, 40_000, 500, 100], ["2020", "2020", 4 * M, 400, 10_000, 2000, 1600], [null, "No purchase recorded", M, 0, null, 500, 500]]);
  // The filters narrow it, but its own one doesn't: the other rows stay there to compare with.
  expect(rows("year", { ...ALL, walletId: "v" })).toEqual([["2020", "2020", M, 100, 10_000, 500, 400]]);
  expect(rows("wallet", { ...ALL, walletId: "v", year: "2025" })).toEqual([["w", "Cold", M, 400, 40_000, 500, 100]]);
});

it("adds up to the figures on top", () => {
  const total = computeSummaryMetrics(purchases, utxos, ALL, price, purchaseGroups);
  for (const by of ["wallet", "fund", "year"] as const) {
    const rows = compare(data, by, ALL, price);
    expect(rows.reduce((n, r) => n + r.sats, 0)).toBeCloseTo(total.totalSats, 3);
    expect(rows.reduce((n, r) => n + r.costUsd, 0)).toBeCloseTo(total.investedUsd, 6);
    expect(rows.reduce((n, r) => n + r.share, 0)).toBeCloseTo(1, 9);
  }
  expect(compare({ ...data, utxos: [] }, "year", ALL, null)).toEqual([]);
});

it("tells what was held over a year, and when more will be", () => {
  const at = (d: string, filters = ALL) => heldTerms(data, filters, new Date(`${d}T00:00:00Z`));
  expect(at("2026-01-01")).toEqual({ long: { sats: 4 * M, costUsd: 400 }, short: { sats: M, costUsd: 400 }, unknownSats: M, next: { date: "2026-03-02", sats: M } });
  expect(at("2026-03-02")).toMatchObject({ long: { sats: 5 * M }, short: { sats: 0 }, next: null });
  expect(at("2026-01-01", { ...ALL, walletId: "v" })).toMatchObject({ long: { sats: M }, short: { sats: 0 }, unknownSats: 0, next: null });
  expect(at("2026-01-01", { ...ALL, year: "2025" })).toMatchObject({ long: { sats: 0 }, short: { sats: M }, unknownSats: 0 });
});

it("lists only what needs doing", () => {
  const f = (n: number) => `${n} sats`;
  const fine = { ...data, utxos: utxos.slice(0, 2) };
  expect(attention(fine, null, f)).toEqual([]);
  const list = attention({ ...data, purchases: [...purchases, buy("p3", "2026-01-01", 7, 1)], utxos: [...utxos, { ...coin("d", 5, "g2", "v"), txid: "pending" }] }, null, f);
  expect(list.map((x) => x.to)).toEqual(["/app/utxos", "/app/utxos?show=no-purchase", "/app/utxos/tools"]);
  expect(list.map((x) => x.text).join()).toMatch(/7 sats.*has 1000000 sats with no purchase.*1 coin has no transaction id/s);
});

it("a loss has its sign before the dollars", () => {
  expect([formatUsd(-682.06), formatUsd(5), formatUsd(null)]).toEqual(["-$682.06", "$5.00", "—"]);
});

it("names the coin that lacks a purchase, and the link shows just that one", () => {
  const f = (n: number) => `${n} sats`;
  // Its purchases explain all but 500 sats of it.
  const short = { ...coin("s", 4 * M + 500, "g1", "w"), label: "Vault" };
  const whole = coin("b", M, "g2", "v");
  const gift = { ...data, purchases: [buy("p1", "2020-01-01", 4 * M, 0), purchases[1]], utxos: [whole] };
  const by = purchasesByGroupId(purchases, purchaseGroups);
  expect([short, whole, utxos[2]].map((u) => satsWithoutPurchase(u, by))).toEqual([500, 0, M]);
  // A cost typed on the coin counts, and so does a purchase that cost nothing.
  expect(satsWithoutPurchase({ ...utxos[2], cost_basis_usd: 20_000 }, by)).toBe(0);
  expect(attention(gift, null, f)).toEqual([]);

  expect(attention({ ...data, utxos: [short, whole] }, null, f)).toEqual([{ text: "Vault has 500 sats with no purchase recorded. They count as costing nothing, so selling them would be all gain.", to: "/app/utxos?show=no-purchase" }]);
  expect(coinsToShow("no-purchase", [short, whole], by, null)!.ids).toEqual(new Set(["s"]));
  expect(coinsToShow("no-address", [short, whole], by, { on: true, unwatched: ["b", "gone"] } as unknown as Watch)!.ids).toEqual(new Set(["b"]));
  expect(coinsToShow(null, [short], by, null)).toBeNull();
  expect(coinsToShow("something else", [short], by, null)).toBeNull();
});
