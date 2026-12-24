/**
 * Rule N6: the app's own arithmetic, which it uses for previews and insights only, says what the
 * server says. Both are held to the same made-up portfolios in `docs/vectors/`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Purchase, PurchaseAllocation, PurchaseGroup, Utxo, Wallet } from "../src/lib/appData";
import { purchasesByGroupId, utxoCostBasisUsdTotal } from "../src/lib/costBasis";
import { allocateConstrainedLargestRemainder, splitGrossWithFees, unassignedSatsForPurchase } from "../src/lib/purchaseAllocations";
import { computeAssignPurchasesResult } from "../src/lib/purchaseMath";
import { buildRecordSpendResult } from "../src/lib/spendMath";
import { computeSummaryMetrics, type SummaryFilterState } from "../src/lib/summaryFilters";
import { buildTaxLotsForUtxo } from "../src/lib/taxLotMath";
import { buildTransferResult } from "../src/lib/transferMath";

type Portfolio = { purchases: Purchase[]; groups: PurchaseGroup[]; utxos: Utxo[]; wallets: Wallet[] };
type Lot = { purchase_id: string | null; acquired: string | null; sats: number; fees_sats?: number; basis_usd: number | null };
type Out = { amount_sats: number; fees_sats: number; received: string; lots: Lot[] } | null;

const MONEY = new Set(["btc_price_usd", "cost_basis_usd", "basis_usd_total", "basis_usd", "invested_usd", "basis_usd_per_btc"]);
/** Figures that aren't whole are written as text in the files. */
const read = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`../../../../docs/vectors/${file}.json`, import.meta.url), "utf8"), (k, v: unknown) =>
    (MONEY.has(k) && typeof v === "string") ? Number(v) : k === "basis" && Array.isArray(v) ? v.map(Number) : v) as T;

const lots = (rows: PurchaseAllocation[] | null | undefined): Lot[] =>
  (rows ?? []).map((a) => ({
    purchase_id: a.purchase_id,
    acquired: a.purchase_id === null ? (a.acquired_at?.slice(0, 10) ?? null) : null,
    sats: a.sats,
    fees_sats: a.fees_sats ?? 0,
    basis_usd: a.purchase_id === null ? (a.basis_usd_total ?? 0) : null,
  }));

describe("shares and splits", () => {
  const v = read<{ shares: { capacities: number[]; total: number; keys: string[]; shares: number[] }[]; splits: { gross: { purchaseId: string; grossSats: number }[]; fees: number; allocations: unknown }[] }>("lots");
  it("shares", () => {
    expect(v.shares.length).toBeGreaterThan(50);
    for (const x of v.shares) expect(allocateConstrainedLargestRemainder(x.capacities, x.total, x.keys)).toEqual(x.shares);
  });
  it("fees over purchases", () => {
    expect(v.splits.length).toBeGreaterThan(30);
    for (const x of v.splits) expect(splitGrossWithFees(x.gross, x.fees)).toEqual(x.allocations);
  });
});

describe("previews of what an operation makes", () => {
  const v = read<{
    assigns: { purchases: Purchase[]; take: { purchase_id: string; gross_sats: number }[]; fees_sats: number; amount_sats: number; coin_fees_sats: number; lots: Lot[]; refused?: boolean }[];
    spends: { portfolio: Portfolio; inputs: { coin: number; sats: number; basis_usd: number; lots: Lot[]; remaining: Lot[]; disposed: Lot[] }[]; total_sats: number }[];
    transfers: { portfolio: Portfolio; coins: number[]; network_fees_sats: number; send_sats: number | null; destination: Out; change: Out }[];
  }>("operations");

  it("assigning purchases", () => {
    let refused = 0;
    for (const x of v.assigns) {
      const gross = x.take.reduce((n, t) => n + t.gross_sats, 0);
      const run = () => computeAssignPurchasesResult(x.purchases, { allocations: x.take.map((t) => ({ purchaseId: t.purchase_id, sats: t.gross_sats })), amountReceivedSats: gross - x.fees_sats, feesSats: x.fees_sats, walletId: "wallet-0000" });
      if (x.refused) {
        refused += 1;
        expect(run).toThrow();
        continue;
      }
      const made = run();
      expect([made.utxo.amount_sats, made.utxo.fees_sats, lots(made.group.allocations)]).toEqual([x.amount_sats, x.coin_fees_sats, x.lots]);
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("selling", () => {
    expect(v.spends.length).toBeGreaterThan(20);
    for (const x of v.spends) {
      const p = x.portfolio;
      const made = buildRecordSpendResult(p.utxos, p.groups, p.purchases, [], { disposals: x.inputs.map((i) => ({ utxoId: p.utxos[i.coin]!.id, satsDisposed: i.sats })), sellPriceUsd: 90000, exchangeVendor: "Exchange 1" });
      expect(made.spend.total_sats).toBe(x.total_sats);
      x.inputs.forEach((i, n) => {
        const d = made.spend.utxo_disposals![n]!;
        expect(d.cost_basis_usd).toBe(i.basis_usd);
        expect(d.lots!.map((l) => ({ purchase_id: l.purchase_id, acquired: l.acquired_at?.slice(0, 10) ?? null, sats: l.sats_disposed, basis_usd: l.basis_usd }))).toEqual(i.lots);
        const group = p.utxos[i.coin]!.group_id;
        expect(lots(group ? made.nextGroups.find((g) => g.id === group)?.allocations : [])).toEqual(i.remaining);
      });
    }
  });

  it("moving", () => {
    expect(v.transfers.length).toBeGreaterThan(20);
    const out = (coin: Utxo | null, group: PurchaseGroup | null): Out => coin && { amount_sats: coin.amount_sats, fees_sats: coin.fees_sats!, received: coin.received_at!.slice(0, 10), lots: lots(group!.allocations) };
    for (const x of v.transfers) {
      const p = x.portfolio;
      const made = buildTransferResult(p.utxos, p.groups, p.purchases, { sourceUtxoIds: x.coins.map((n) => p.utxos[n]!.id), networkFeesSats: x.network_fees_sats, address: "made-up-address-1", changeAddress: "made-up-address-2", walletId: p.wallets[0]!.id, transferDate: "2025-06-01T00:00:00.000Z", sendAmountSats: x.send_sats });
      expect([out(made.destinationUtxo, made.destinationGroup), out(made.changeUtxo, made.changeGroup)]).toEqual([x.destination, x.change]);
    }
  });
});

describe("the Summary", () => {
  const v = read<{ name: string; portfolio: Portfolio; unassigned: number[]; basis: number[]; lots: unknown[]; summaries: { filter: SummaryFilterState; total_sats: number; invested_usd: number; basis_usd_per_btc: number | null; purchase_count: number; network_fee_sats: number; utxo_count: number }[] }[]>("summary");
  it.each(v.map((x) => [x.name, x] as const))("%s", (_, x) => {
    const p = x.portfolio;
    const byGroup = purchasesByGroupId(p.purchases, p.groups);
    expect(p.purchases.map((r) => unassignedSatsForPurchase(r, p.groups))).toEqual(x.unassigned);
    expect(p.utxos.map((u) => utxoCostBasisUsdTotal(u, byGroup))).toEqual(x.basis);
    expect(p.utxos.map((u) => buildTaxLotsForUtxo(u, byGroup).map((l) => ({ purchase_id: l.purchaseId, acquired: l.acquiredAt?.toISOString().slice(0, 10) ?? null, sats: l.sats, basis_usd: l.basisUsd, is_fallback: l.isFallbackEstimate })))).toEqual(x.lots);
    for (const s of x.summaries) {
      const m = computeSummaryMetrics(p.purchases, p.utxos, s.filter, null, p.groups);
      expect([m.investedUsd, m.costBasisAvgPerBtc, m.purchaseCount, m.networkFeesSats, m.utxoCount]).toEqual([s.invested_usd, s.basis_usd_per_btc, s.purchase_count, s.network_fee_sats, s.utxo_count]);
      // The one figure that differs on purpose: every sat held, where the old app took the fee off again (Q6).
      const held = p.utxos.filter((u) => (!s.filter.walletId || u.wallet_id === s.filter.walletId) && (!s.filter.fundId || u.fund_id === s.filter.fundId)).reduce((n, u) => n + u.amount_sats, 0);
      expect(m.totalSats).toBe(s.filter.year ? Number(s.total_sats) : held);
    }
  });
});
