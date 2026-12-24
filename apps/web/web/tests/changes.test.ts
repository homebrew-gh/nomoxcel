/** Everything a person can change, through the calls the screens make, against a real server. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Purchase, Utxo } from "../src/lib/appData";
import { parsePurchaseCsv } from "../src/lib/purchaseCsvImport";
import { decimal, makeChanges, type Changes } from "../src/lib/server/changes";
import { loadRecords, type Loaded } from "../src/lib/server/records";
import { unassignedSatsForPurchase } from "../src/lib/purchaseAllocations";
import { buildSpendDisposals, buildRecordSpendResult } from "../src/lib/spendMath";
import { canReverseTransfer, isPendingUtxo, previewTransferLots } from "../src/lib/transferMath";
import { send, type Send } from "../src/lib/server/http";
import { signInWithPassword } from "../src/lib/server/session";
import { OWNER, PASSWORD, startServer, type Sender, type TestServer } from "./server";

let server: TestServer;
let owner: Sender;
let now: Loaded;
let changes: Changes;
let calls: { method: string; path: string; json: Record<string, unknown> }[] = [];
/** Set to make the next write go through and lose its answer, as a dropped connection does. */
let loseAnswer = false;

const reload = async () => { now = await loadRecords(owner, "home"); };
const did = async (work: Promise<unknown>) => { await work; await reload(); };

beforeAll(async () => {
  server = await startServer();
  // The app's own client, as in a browser on the server's page.
  vi.stubGlobal("fetch", server.browser());
  await signInWithPassword(OWNER, PASSWORD);
  owner = send;
  const watched = async <T>(path: string, opts: Send = {}): Promise<T> => {
    calls.push({ method: opts.method ?? (opts.json ? "POST" : "GET"), path, json: (opts.json ?? {}) as Record<string, unknown> });
    const answer = await owner<T>(path, opts);
    if (loseAnswer) {
      loseAnswer = false;
      throw new Error("connection lost");
    }
    return answer;
  };
  changes = makeChanges(watched as Sender, "home", () => now);
  await reload();
});
beforeEach(() => { calls = []; });
afterAll(() => { vi.unstubAllGlobals(); server.stop(); });

const wallet = (name: string) => now.data.wallets.find((w) => w.name === name)!.id;
const purchase = (reference: string) => now.data.purchases.find((p) => p.reference_number === reference)!;
const coin = (label: string) => now.data.utxos.find((u) => u.label === label)!;
const left = (p: Purchase) => unassignedSatsForPurchase(p, now.data.purchaseGroups);

async function buy(reference: string, sats: number, price = 50000.25, date = "2024-03-05T00:00:00Z") {
  await did(changes.addPurchase({ exchange: "Exchange 1", purchaseDate: date, btcAmountSats: sats, btcPriceUsd: price, referenceNumber: reference }));
  return purchase(reference);
}
async function assigned(label: string, sats: number, fees = 0): Promise<Utxo> {
  const p = await buy(`for ${label}`, sats);
  await did(changes.assignPurchasesToUtxo({ allocations: [{ purchaseId: p.id, sats }], amountReceivedSats: sats - fees, feesSats: fees, label, address: `made-up-${label}`, receivedAt: "2024/03/06", walletId: wallet("Cold"), fundId: null }));
  return coin(label);
}
const move = (from: Utxo[], send: number | null, more = {}) =>
  changes.applyTransfer({ sourceUtxoIds: from.map((u) => u.id), networkFeesSats: 100, address: "made-up-there", walletId: wallet("Savings"), fundId: null, label: "Moved", transferDate: "2025-01-02T00:00:00Z", sendAmountSats: send, changeAddress: null, ...more });

describe("dollars", () => {
  it("are written as plain decimals, never with an exponent", () => {
    expect([58295, 0.1, 103268.5, 1e-7, 58815.69029018283, 1e21, 0].map(decimal)).toEqual(["58295", "0.1", "103268.5", "0.0000001", "58815.69029018283", "1000000000000000000000", "0"]);
    expect(() => decimal(NaN)).toThrow();
  });
  it("cross as text in everything the app sends", async () => {
    const p = await buy("text", 1000, 61234.56);
    expect(calls[0]!.json).toMatchObject({ price_usd_per_btc: "61234.56", amount_sats: 1000, purchase_date: "2024-03-05", visibility: "household" });
    expect(now.rows.get(p.id)!.price_usd_per_btc).toBe("61234.56");
  });
});

describe("purchases", () => {
  it("are added, changed and deleted, one call each, sending only what changed", async () => {
    const p = await buy("one", 250000);
    expect(p).toMatchObject({ btc_amount_sats: 250000, btc_price_usd: 50000.25, purchase_date: "2024-03-05T00:00:00.000Z" });
    await did(changes.updatePurchase({ id: p.id, exchange: "Exchange 1", purchaseDate: p.purchase_date, btcAmountSats: 250000, btcPriceUsd: 50001, referenceNumber: "one" }));
    expect(calls[1]).toMatchObject({ method: "PATCH", json: { price_usd_per_btc: "50001", expected_version: 1 } });
    expect(Object.keys(calls[1]!.json)).toHaveLength(2);
    expect(purchase("one").btc_price_usd).toBe(50001);
    await did(changes.deletePurchase(p.id));
    expect(purchase("one")).toBeUndefined();
    expect(calls).toHaveLength(3);
  });

  it("saving with nothing changed sends nothing", async () => {
    const p = await buy("same", 1000);
    calls = [];
    await changes.updatePurchase({ id: p.id, exchange: p.exchange, purchaseDate: p.purchase_date, btcAmountSats: 1000, btcPriceUsd: p.btc_price_usd, referenceNumber: "same" });
    expect(calls).toEqual([]);
  });

  it("one that a coin came from can't be deleted, and the message says why", async () => {
    await assigned("kept", 5000);
    await expect(changes.deletePurchase(purchase("for kept").id)).rejects.toThrow(/coin/);
  });

  it("a file of purchases goes in with one call, and again after a lost answer adds nothing twice", async () => {
    const csv = "exchange,date,sats,price,reference\nExchange 1,2024-01-02,1000,42000.5,csv-1\nExchange 1,2024-01-02,1000,42000.5,csv-1\nExchange 2,2024-02-03,2000,43000,csv-2\n";
    const parsed = parsePurchaseCsv(csv);
    if (!parsed.ok) throw new Error(parsed.error);
    const rows = parsed.rows.map((r) => ({ exchange: r.exchange, purchaseDate: r.purchaseDate, btcAmountSats: r.btcAmountSats, btcPriceUsd: r.btcPriceUsd, referenceNumber: r.referenceNumber }));
    expect(rows).toHaveLength(3);
    loseAnswer = true;
    await expect(changes.addPurchasesBulk(rows)).rejects.toThrow("connection lost");
    await did(changes.addPurchasesBulk(rows));
    expect(now.data.purchases.filter((p) => p.reference_number?.startsWith("csv-")).map((p) => [p.exchange, p.purchase_date.slice(0, 10), p.btc_amount_sats, p.btc_price_usd]).sort()).toEqual([
      ["Exchange 1", "2024-01-02", 1000, 42000.5], ["Exchange 1", "2024-01-02", 1000, 42000.5], ["Exchange 2", "2024-02-03", 2000, 43000],
    ]);
    expect(calls.map((c) => c.path)).toEqual(Array(2).fill("/households/home/purchases/batch"));
  });

  it("the same purchase entered twice on purpose is two purchases", async () => {
    await buy("twice", 700);
    await buy("twice", 700);
    expect(now.data.purchases.filter((p) => p.reference_number === "twice")).toHaveLength(2);
  });
});

describe("assigning purchases to a coin", () => {
  it("is one call, and stores what the preview said", async () => {
    const a = await buy("a", 100001);
    const b = await buy("b", 50000);
    calls = [];
    await did(changes.assignPurchasesToUtxo({ allocations: [{ purchaseId: a.id, sats: 100001 }, { purchaseId: b.id, sats: 20000 }], amountReceivedSats: 119001, feesSats: 1000, address: " made-up ", label: "two", receivedAt: "2024-03-07", walletId: wallet("Cold"), fundId: null }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe("/households/home/utxos/assign");
    expect(coin("two")).toMatchObject({ amount_sats: 119001, fees_sats: 1000, address: "made-up", received_at: "2024-03-07T00:00:00.000Z" });
    expect([left(purchase("a")), left(purchase("b"))]).toEqual([0, 30000]);
    expect(isPendingUtxo(coin("two"))).toBe(true);
  });

  it("refuses more than is left, in words", async () => {
    const p = await buy("short", 1000);
    await expect(changes.assignPurchasesToUtxo({ allocations: [{ purchaseId: p.id, sats: 1001 }], amountReceivedSats: 1001, feesSats: 0, walletId: wallet("Cold") })).rejects.toThrow(/left/);
  });

  it("deleting the coin gives its purchases their sats back", async () => {
    const u = await assigned("gone", 9000, 10);
    expect(left(purchase("for gone"))).toBe(0);
    await did(changes.deleteUtxo(u.id));
    expect(left(purchase("for gone"))).toBe(9000);
  });

  it("a coin's label, wallet, fund and date can change, and its amount can't", async () => {
    const u = await assigned("edit", 9000);
    calls = [];
    const same = { id: u.id, address: u.address, label: "edited", amountSats: 9000, receivedAt: "2024-04-01T00:00:00Z", walletId: wallet("Savings"), fundId: now.data.funds[0]!.id };
    await did(changes.updateUtxo(same));
    expect(coin("edited")).toMatchObject({ wallet_id: wallet("Savings"), received_at: "2024-04-01T00:00:00.000Z", fund_id: now.data.funds[0]!.id });
    expect(Object.keys(calls[0]!.json).sort()).toEqual(["expected_version", "fund_id", "label", "received_date", "wallet_id"]);
    await expect(changes.updateUtxo({ ...same, amountSats: 1 })).rejects.toThrow(/amount/);
  });
});

describe("a coin's transaction id", () => {
  const txid = "ab".repeat(32);
  it("is added, corrected and taken away again", async () => {
    const u = await assigned("linked", 4000);
    await did(changes.linkUtxo(u.id, txid.toUpperCase(), 1));
    expect(coin("linked")).toMatchObject({ id: u.id, txid, vout: 1 });
    await did(changes.linkUtxo(u.id, null, null));
    expect(isPendingUtxo(coin("linked"))).toBe(true);
  });
  it("can't be the one another coin has", async () => {
    const [a, b] = [await assigned("first", 4000), await assigned("second", 4000)];
    await did(changes.linkUtxo(a.id, txid, 7));
    await expect(changes.linkUtxo(b.id, txid, 7)).rejects.toThrow(/another coin/);
  });
  it("can be added to a coin that was sold, for the proof", async () => {
    const u = await assigned("sold first", 4000);
    await did(changes.recordSpend({ disposals: [{ utxoId: u.id, satsDisposed: 4000 }], sellPriceUsd: 60000, exchangeVendor: "Exchange 1", referenceNumber: "late proof" }));
    expect(now.gone.find((g) => g.id === u.id)).toMatchObject({ txid: "pending", status: "spent" });
    await did(changes.linkUtxo(u.id, "cd".repeat(32), 0));
    expect(now.data.spends.find((s) => s.reference_number === "late proof")!.source_snapshots![0]!.utxo.txid).toBe("cd".repeat(32));
  });
});

describe("selling", () => {
  it("part of a coin without a transaction id is one call, stores what the preview said, and can be undone", async () => {
    const u = await assigned("sell", 90001, 77);
    const input = {
      disposals: buildSpendDisposals(now.data.utxos, [u.id], { [u.id]: "30000" }),
      sellPriceUsd: 71234.5, exchangeVendor: "Exchange 1", saleFeesUsd: 1.25, spendDate: "2025-02-03T00:00:00Z", referenceNumber: "sale", memo: null,
    };
    const preview = buildRecordSpendResult(now.data.utxos, now.data.purchaseGroups, now.data.purchases, [], input).spend.utxo_disposals![0]!;
    calls = [];
    await did(changes.recordSpend(input));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.json).toMatchObject({ sell_price_usd_per_btc: "71234.5", sale_fees_usd: "1.25", spend_date: "2025-02-03" });
    const sale = now.data.spends.find((s) => s.reference_number === "sale")!;
    expect(sale.utxo_disposals![0]!.sats_disposed).toBe(30000);
    expect(sale.utxo_disposals![0]!.cost_basis_usd).toBeCloseTo(preview.cost_basis_usd!, 8);
    expect(sale.utxo_disposals![0]!.lots!.map((l) => l.sats_disposed)).toEqual(preview.lots!.map((l) => l.sats_disposed));
    expect(coin("sell").amount_sats).toBe(89924 - 30000);

    await did(changes.updateSpend({ id: sale.id, sellPriceUsd: 71234.5, saleFeesUsd: null, exchangeVendor: "Exchange 1", referenceNumber: "sale", spendDate: "2025-02-04T00:00:00Z", memo: "note" }));
    expect(now.data.spends.find((s) => s.id === sale.id)).toMatchObject({ spend_date: "2025-02-04T00:00:00.000Z", sale_fees_usd: null, memo: "note" });

    calls = [];
    await did(changes.deleteSpend(sale.id));
    expect(calls.map((c) => c.path)).toEqual([`/households/home/spends/${sale.id}/undo`]);
    expect(coin("sell").amount_sats).toBe(89924);
    expect(now.data.spends.some((s) => s.id === sale.id)).toBe(false);
  });

  it("a coin changed elsewhere since is refused, and nothing is sold", async () => {
    const u = await assigned("stale", 5000);
    await owner(`/households/home/utxos/${u.id}`, { method: "PATCH", json: { label: "stale", address: "made-up-elsewhere", expected_version: 1 } });
    const sales = now.data.spends.length;
    await expect(changes.recordSpend({ disposals: [{ utxoId: u.id, satsDisposed: 5000 }], sellPriceUsd: 1, exchangeVendor: "x" })).rejects.toThrow(/changed/);
    await reload();
    expect(now.data.spends).toHaveLength(sales);
  });

  it("a lost answer and a second try make one sale", async () => {
    const u = await assigned("once", 5000);
    const input = { disposals: [{ utxoId: u.id, satsDisposed: 2000 }], sellPriceUsd: 60000, exchangeVendor: "Exchange 1", referenceNumber: "once" };
    loseAnswer = true;
    await expect(changes.recordSpend(input)).rejects.toThrow();
    await reload(); // As the screen does after any failure: the coin has a new version now.
    await did(changes.recordSpend(input));
    expect(now.data.spends.filter((s) => s.reference_number === "once")).toHaveLength(1);
    expect(coin("once").amount_sats).toBe(3000);
  });
});

describe("moving", () => {
  it("part of two coins is one call, stores what the preview said, and can be undone", async () => {
    const from = [await assigned("m1", 70001), await assigned("m2", 30000)];
    const p = previewTransferLots(from, now.data.purchaseGroups, now.data.purchases, from.map((u) => u.id), 100, 60000);
    calls = [];
    await did(move(from, 60000, { changeAddress: "made-up-back" }));
    expect(calls.map((c) => c.path)).toEqual(["/households/home/transfers"]);
    const there = coin("Moved");
    const back = now.data.utxos.find((u) => u.address === "made-up-back")!;
    expect([there.amount_sats, back.amount_sats, back.wallet_id]).toEqual([p.destinationSats, p.changeSats, wallet("Cold")]);
    const lots = (u: Utxo) => now.data.purchaseGroups.find((g) => g.id === u.group_id)!.allocations!.map((a) => a.sats).sort();
    expect(lots(there)).toEqual(p.lotsOut.map((l) => l.sats).sort());

    const t = now.data.transfers.find((x) => x.destination.utxo_id === there.id)!;
    expect(canReverseTransfer(t, now.data.utxos, now.data.transfers, now.data.spends).ok).toBe(true);
    await did(changes.reverseTransferById(t.id));
    expect([coin("m1").amount_sats, coin("m2").amount_sats]).toEqual([70001, 30000]);
    expect(now.data.transfers.some((x) => x.id === t.id)).toBe(false);
  });

  it("everything, with nothing coming back", async () => {
    const u = await assigned("all", 8000);
    await did(move([u], null, { label: "All moved" }));
    expect(coin("All moved").amount_sats).toBe(7900);
    expect(now.gone.find((g) => g.id === u.id)!.status).toBe("moved");
  });

  it("a coin moved again before its transaction id is known", async () => {
    const u = await assigned("hop", 8000);
    await did(move([u], null, { label: "Hop 1" }));
    expect(isPendingUtxo(coin("Hop 1"))).toBe(true);
    await did(move([coin("Hop 1")], null, { label: "Hop 2" }));
    expect(coin("Hop 2").amount_sats).toBe(7800);
    const first = now.data.transfers.find((t) => t.label === "Hop 1")!;
    await expect(changes.reverseTransferById(first.id)).rejects.toThrow(/since/);
  });

  it("the move's transaction id lands on the coin it made", async () => {
    const u = await assigned("fin", 8000);
    await did(move([u], null, { label: "Fin" }));
    const t = now.data.transfers.find((x) => x.label === "Fin")!;
    await did(changes.linkUtxo(t.destination.utxo_id, "ef".repeat(32), 2));
    expect(coin("Fin")).toMatchObject({ txid: "ef".repeat(32), vout: 2 });
    expect(now.data.transfers.find((x) => x.id === t.id)!.destination.txid).toBe("ef".repeat(32));
  });
});

describe("goals, tax profile, wallets and funds", () => {
  it("a goal is added, changed and removed", async () => {
    const before = now.data.savingsGoals;
    const goal = { id: crypto.randomUUID(), name: "Boat", scope: "overall" as const, fund_id: null, wallet_id: null, target_unit: "btc" as const, target_value: 0.5 };
    calls = [];
    await did(changes.saveSavingsGoals([...before, goal]));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.json.target_value).toBe("0.5");
    const saved = now.data.savingsGoals.find((g) => g.name === "Boat")!;
    await did(changes.saveSavingsGoals(now.data.savingsGoals.map((g) => (g.id === saved.id ? { ...g, target_value: 0.75 } : g))));
    expect(now.data.savingsGoals.find((g) => g.id === saved.id)!.target_value).toBe(0.75);
    await did(changes.saveSavingsGoals(now.data.savingsGoals.filter((g) => g.id !== saved.id)));
    expect(now.data.savingsGoals).toEqual(before);
  });

  it("the tax profile is changed, and made when there is none", async () => {
    const mine = now.data.taxProfile!;
    await did(changes.saveTaxProfile({ ...mine, taxable_ordinary_income_usd: 54321.5, state: "VA" }));
    expect(now.data.taxProfile).toEqual({ ...mine, taxable_ordinary_income_usd: 54321.5, state: "VA" });

    const pat = await server.join(owner, "pat");
    let theirs = await loadRecords(pat, "home");
    expect(theirs.data.taxProfile).toBeNull();
    await makeChanges(pat, "home", () => theirs).saveTaxProfile(mine);
    theirs = await loadRecords(pat, "home");
    expect(theirs.data.taxProfile).toEqual(mine);
    await reload();
    expect(now.data.taxProfile!.state).toBe("VA");
  });

  it("wallets and funds are added, renamed, archived and deleted", async () => {
    await did(changes.addNamed("wallets", "New"));
    const id = wallet("New");
    await did(changes.renameNamed("wallets", id, "Newer"));
    await did(changes.archiveWallet(id, true));
    expect(now.data.wallets.find((w) => w.id === id)).toMatchObject({ name: "Newer", archived_at: expect.any(String) });
    await did(changes.archiveWallet(id, false));
    expect(now.data.wallets.find((w) => w.id === id)!.archived_at).toBeNull();
    await did(changes.deleteNamed("wallets", id));
    expect(now.rows.has(id)).toBe(false);
    await expect(changes.deleteNamed("wallets", wallet("Cold"))).rejects.toThrow(/used/);
    await did(changes.addNamed("funds", "Trip"));
    await did(changes.deleteNamed("funds", now.data.funds.find((f) => f.name === "Trip")!.id));
    expect(now.data.funds.some((f) => f.name === "Trip")).toBe(false);
  });
});
