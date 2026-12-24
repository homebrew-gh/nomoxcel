import { describe, expect, it } from "vitest";
import type { Purchase, PurchaseGroup, Utxo } from "./appData";
import {
  buildRecordSpendResult,
  buildSpendDisposals,
  reconcileSpendProjection,
} from "./spendMath";
import { buildTransferResult } from "./transferMath";
import { unassignedSatsForPurchase } from "./purchaseAllocations";

const purchases: Purchase[] = [
  {
    id: "p1",
    exchange: "A",
    purchase_date: "2021-01-02T00:00:00Z",
    btc_amount_sats: 60,
    btc_price_usd: 20_000_000,
  },
  {
    id: "p2",
    exchange: "B",
    purchase_date: "2022-03-04T00:00:00Z",
    btc_amount_sats: 40,
    btc_price_usd: 30_000_000,
  },
];
const group: PurchaseGroup = {
  id: "g",
  name: "Lots",
  purchase_ids: ["p1", "p2"],
  allocations: [
    { purchase_id: "p1", sats: 60, fees_sats: 0 },
    { purchase_id: "p2", sats: 40, fees_sats: 0 },
  ],
  created_at: "2023-01-01T00:00:00Z",
};
const utxo: Utxo = {
  id: "source#0",
  txid: "source",
  vout: 0,
  amount_sats: 100,
  group_id: group.id,
  received_at: "2023-01-01T00:00:00Z",
};

describe("spend lifecycle math", () => {
  it("sells a coin before its transaction id is known, and checks the amounts typed", () => {
    const pending = { ...utxo, id: "pending#op", txid: "pending" };
    const sold = buildRecordSpendResult([pending], [group], purchases, [], {
      disposals: [{ utxoId: pending.id, satsDisposed: 1 }],
      sellPriceUsd: 50_000,
      exchangeVendor: "Vendor",
    });
    expect(sold.nextUtxos.map((u) => u.amount_sats)).toEqual([99]);
    expect(() =>
      buildSpendDisposals([utxo], [utxo.id], { [utxo.id]: "0" }),
    ).toThrow(/between 1 and 100/);
    expect(buildSpendDisposals([utxo], [utxo.id], { [utxo.id]: "40" })).toEqual([
      { utxoId: utxo.id, satsDisposed: 40 },
    ]);
  });

  it("reconciles an intent idempotently without double applying", () => {
    const built = buildRecordSpendResult([utxo], [group], purchases, [], {
      disposals: [{ utxoId: utxo.id, satsDisposed: 40 }],
      sellPriceUsd: 50_000,
      exchangeVendor: "Vendor",
      spendDate: "2026-01-01T00:00:00Z",
    });
    const intent = { ...built.spend, status: "intent" as const };
    const first = reconcileSpendProjection(
      intent,
      [utxo],
      [group],
      purchases,
      [intent],
    );
    const second = reconcileSpendProjection(
      intent,
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      [intent],
    );
    expect(second.nextUtxos).toEqual(first.nextUtxos);
    expect(second.nextGroups).toEqual(first.nextGroups);
    expect(second.nextSpends).toHaveLength(1);
    expect(second.nextSpends[0].status).toBe("committed");
  });

  it("partially disposes a transferred multi-lot UTXO then transfers only its remainder", () => {
    const first = buildTransferResult([utxo], [group], purchases, {
      sourceUtxoIds: [utxo.id],
      networkFeesSats: 0,
      address: "bc1qfirst",
      walletId: "cold",
      transferDate: "2024-01-01T00:00:00Z",
      destinationTxid: "aa".repeat(32),
      destinationVout: 0,
    });
    const spent = buildRecordSpendResult(
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      [],
      {
        disposals: [{ utxoId: first.destinationUtxo.id, satsDisposed: 40 }],
        sellPriceUsd: 60_000,
        exchangeVendor: "Vendor",
        spendDate: "2026-01-01T00:00:00Z",
      },
    );
    expect(spent.nextUtxos[0].amount_sats).toBe(60);
    expect(
      spent.nextGroups[0].allocations?.reduce(
        (sum, allocation) => sum + allocation.sats,
        0,
      ),
    ).toBe(60);
    expect(
      spent.nextPurchases.map((purchase) =>
        unassignedSatsForPurchase(purchase, spent.nextGroups),
      ),
    ).toEqual([0, 0]);

    const onward = buildTransferResult(
      spent.nextUtxos,
      spent.nextGroups,
      spent.nextPurchases,
      {
        sourceUtxoIds: [spent.nextUtxos[0].id],
        networkFeesSats: 0,
        address: "bc1qsecond",
        walletId: "cold",
        transferDate: "2026-02-01T00:00:00Z",
        destinationTxid: "bb".repeat(32),
        destinationVout: 1,
      },
    );
    expect(onward.destinationUtxo.amount_sats).toBe(60);
    expect(
      onward.transfer.destination.allocations.reduce(
        (sum, allocation) => sum + allocation.sats,
        0,
      ),
    ).toBe(60);
    expect(
      onward.transfer.destination.allocations.map((allocation) =>
        allocation.acquired_at?.slice(0, 10),
      ),
    ).toEqual(["2021-01-02", "2022-03-04"]);
    const disposed =
      spent.spend.utxo_disposals?.[0].lots?.reduce(
        (sum, lot) => sum + lot.sats_disposed,
        0,
      ) ?? 0;
    expect(disposed + onward.destinationUtxo.amount_sats).toBe(100);
    expect(
      onward.nextPurchases.map((purchase) =>
        unassignedSatsForPurchase(purchase, onward.nextGroups),
      ),
    ).toEqual([0, 0]);
  });
});
