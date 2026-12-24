/**
 * What the screens show from NoMoXcel's own server, next to what the relay app showed from the same
 * made-up records (`server/tests/golden/export.zip`). `records.json` is that app's own reading of them.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HouseholdRecords } from "../src/lib/appData";
import { unassignedSatsForPurchase } from "../src/lib/purchaseAllocations";
import { loadRecords, type Loaded } from "../src/lib/server/records";
import { computeSummaryMetrics } from "../src/lib/summaryFilters";
import { availableTaxYears, form8949Csv, runTaxFilingExport, scheduleDSummaryCsv, turbotaxCapitalGainsCsv } from "../src/lib/taxFilingExport";
import { canReverseTransfer, isPendingUtxo } from "../src/lib/transferMath";
import { GOLDEN, startServer, type Sender, type TestServer } from "./server";

const ALL = { fundId: null, walletId: null, year: null };
let server: TestServer;
let owner: Sender;
let now: Loaded;
let before: HouseholdRecords;

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn();
  now = await loadRecords(owner, "home");
  before = JSON.parse(readFileSync(GOLDEN.replace("export.zip", "records.json"), "utf8")) as HouseholdRecords;
});
afterAll(() => server.stop());

/** The same record in both apps, by its place in the old one's list. */
const byOldId = (type: string, id: string) => [...now.rows.values()].find((r) => r.external_id === `nostr:${type}:${id}`)!.id;

describe("the same records", () => {
  it("as many of each", () => {
    const count = (d: HouseholdRecords) => ({
      purchases: d.purchases.length, utxos: d.utxos.length, wallets: d.wallets.length, funds: d.funds.length,
      spends: d.spends.length, transfers: d.transfers.length, goals: d.savingsGoals.length,
    });
    expect(count(now.data)).toEqual(count(before));
    expect(now.data.utxos.length).toBeGreaterThan(15);
    expect(now.data.spends.length).toBeGreaterThan(5);
  });

  it("each purchase reads the same", () => {
    for (const p of before.purchases) {
      const mine = now.data.purchases.find((x) => x.id === byOldId("purchases", p.id))!;
      expect({ ...mine, id: "", group_id: null, used_elsewhere_sats: 0 }).toEqual({
        id: "", exchange: p.exchange, purchase_date: p.purchase_date, btc_amount_sats: p.btc_amount_sats, btc_price_usd: p.btc_price_usd,
        reference_number: p.reference_number, group_id: null, used_elsewhere_sats: 0,
      });
    }
  });

  it("each coin reads the same, and is known by the server's id", () => {
    const names = (d: HouseholdRecords) => (u: HouseholdRecords["utxos"][number]) => ({
      txid: u.txid, vout: u.vout, sats: u.amount_sats, label: u.label ?? null, address: u.address ?? null, received: u.received_at ?? null, basis: u.cost_basis_usd ?? null, fees: u.fees_sats ?? null,
      wallet: d.wallets.find((w) => w.id === u.wallet_id)?.name ?? null, fund: d.funds.find((f) => f.id === u.fund_id)?.name ?? null,
    });
    const sorted = (d: HouseholdRecords) => d.utxos.map(names(d)).map((x) => JSON.stringify(x)).sort();
    expect(sorted(now.data)).toEqual(sorted(before));
    expect(now.data.utxos.every((u) => now.rows.has(u.id))).toBe(true);
  });

  it("archived wallets, goals and the tax profile", () => {
    expect(now.data.wallets.filter((w) => w.archived_at).map((w) => [w.name, w.archived_at])).toEqual(before.wallets.filter((w) => w.archived_at).map((w) => [w.name, w.archived_at]));
    const goals = (d: HouseholdRecords) => d.savingsGoals.map((g) => [g.name, g.scope, g.target_unit, g.target_value, d.funds.find((f) => f.id === g.fund_id)?.name]).sort();
    expect(goals(now.data)).toEqual(goals(before));
    expect(now.data.taxProfile).toEqual(before.taxProfile);
  });
});

describe("the same figures", () => {
  it("what is left to assign of each purchase, here and on the server", () => {
    for (const p of before.purchases) {
      const mine = now.data.purchases.find((x) => x.id === byOldId("purchases", p.id))!;
      const left = unassignedSatsForPurchase(mine, now.data.purchaseGroups);
      expect(left).toBe(unassignedSatsForPurchase(p, before.purchaseGroups));
      expect(left).toBe(now.rows.get(mine.id)!.unassigned_sats);
    }
  });

  it("the Summary, for everything and by wallet, fund and year", () => {
    const filters = [
      [ALL, ALL],
      ...before.wallets.map((w) => [{ ...ALL, walletId: w.id }, { ...ALL, walletId: byOldId("wallets", w.id) }]),
      ...before.funds.map((f) => [{ ...ALL, fundId: f.id }, { ...ALL, fundId: byOldId("funds", f.id) }]),
      ...["2019", "2021", "2023"].map((year) => [{ ...ALL, year }, { ...ALL, year }]),
    ] as const;
    for (const [old, mine] of filters) {
      const a = computeSummaryMetrics(before.purchases, before.utxos, old!, null, before.purchaseGroups);
      const b = computeSummaryMetrics(now.data.purchases, now.data.utxos, mine!, null, now.data.purchaseGroups);
      expect([b.utxoCount, b.purchaseCount, b.networkFeesSats, b.totalSats]).toEqual([a.utxoCount, a.purchaseCount, a.networkFeesSats, a.totalSats]);
      expect(b.investedUsd).toBeCloseTo(a.investedUsd, 6);
    }
  });

  it("the Summary says what the server says", async () => {
    const p = await owner<Record<string, unknown>>("/households/home/portfolio");
    const m = computeSummaryMetrics(now.data.purchases, now.data.utxos, ALL, null, now.data.purchaseGroups);
    expect([m.totalSats, m.networkFeesSats, m.utxoCount, m.purchaseCount]).toEqual([p.held_sats, p.network_fee_sats, p.utxo_count, p.purchase_count]);
    expect(m.investedUsd.toFixed(2)).toBe(p.invested_usd);
    expect(m.costBasisAvgPerBtc!.toFixed(2)).toBe(p.basis_usd_per_btc);
    expect(now.data.utxos.filter(isPendingUtxo)).toHaveLength(p.without_txid_count as number);
  });

  it("the tax files, line for line", () => {
    const files = (d: HouseholdRecords) =>
      availableTaxYears(d.spends).map((taxYear) => {
        const r = runTaxFilingExport({ ...d, taxYear });
        const lines = (csv: string) => csv.split("\n").sort();
        return { taxYear, warnings: r.warnings, form: lines(form8949Csv(r.rows)), turbotax: lines(turbotaxCapitalGainsCsv(r.rows)), scheduleD: scheduleDSummaryCsv(r.summary, taxYear) };
      });
    expect(files(now.data)).toEqual(files(before));
    expect(files(now.data)[0]!.form.length).toBeGreaterThan(20);
  });
});

describe("history", () => {
  it("each move has its coins, amounts and wallets", () => {
    const moves = (d: HouseholdRecords) =>
      d.transfers.map((t) => JSON.stringify([
        t.transfer_date, t.label, t.network_fees_sats,
        t.sources.map((s) => [s.txid, s.vout, s.amount_sats, s.wallet_name, s.allocations.map((a) => [a.sats, a.fees_sats])]),
        [t.destination, t.change].map((o) => o && [o.txid, o.vout, o.amount_sats, o.wallet_name, o.address, o.allocations.map((a) => [a.sats, a.fees_sats])]),
      ])).sort();
    expect(moves(now.data)).toEqual(moves(before));
  });

  it("the moves that can be undone are the same ones", () => {
    const open = (d: HouseholdRecords) => d.transfers.filter((t) => canReverseTransfer(t, d.utxos, d.transfers, d.spends).ok).map((t) => [t.transfer_date, t.destination.amount_sats]).sort();
    expect(open(now.data)).toEqual(open(before));
  });

  it("coins sold or moved away are kept apart from those held", () => {
    expect(now.gone.length).toBeGreaterThan(10);
    expect(now.gone.some((g) => now.data.utxos.some((u) => u.id === g.id))).toBe(false);
  });
});
