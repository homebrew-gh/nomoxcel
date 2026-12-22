import { describe, expect, it } from "vitest";
import {
  transferWalletDisplayName,
  walletDisplayName,
  type Purchase,
  type PurchaseGroup,
  type Utxo,
  type Wallet,
} from "./appData";
import {
  applyNetworkFeesToLots,
  buildTransferResult,
  canReverseTransfer,
  mergeLots,
  previewTransferLots,
  reconcileTransferProjection,
  resolveSourceLots,
  reverseTransfer,
  type TransferLot,
} from "./transferMath";
import { buildTaxLotsForUtxo } from "./taxLotMath";
import { purchasesByGroupId } from "./costBasis";
import { unassignedSatsForPurchase } from "./purchaseAllocations";

const purchases: Purchase[] = [
  {
    id: "p1",
    exchange: "Swan",
    purchase_date: "2024-01-10T00:00:00Z",
    btc_amount_sats: 500_000,
    btc_price_usd: 45_000,
  },
  {
    id: "p2",
    exchange: "Strike",
    purchase_date: "2024-06-15T00:00:00Z",
    btc_amount_sats: 500_000,
    btc_price_usd: 52_000,
  },
];

const groups: PurchaseGroup[] = [
  {
    id: "g1",
    name: "A",
    purchase_ids: ["p1"],
    allocations: [{ purchase_id: "p1", sats: 500_000, fees_sats: 0 }],
  },
  {
    id: "g2",
    name: "B",
    purchase_ids: ["p2"],
    allocations: [{ purchase_id: "p2", sats: 500_000, fees_sats: 0 }],
  },
];

const utxos: Utxo[] = [
  {
    id: "txidA#0",
    txid: "txidA",
    vout: 0,
    amount_sats: 500_000,
    wallet_id: "cold",
    address: "bc1qaaa",
    group_id: "g1",
    cost_basis_usd: 45_000,
    received_at: "2024-01-11T00:00:00Z",
  },
  {
    id: "txidB#0",
    txid: "txidB",
    vout: 0,
    amount_sats: 500_000,
    wallet_id: "cold",
    address: "bc1qbbb",
    group_id: "g2",
    cost_basis_usd: 52_000,
    received_at: "2024-06-16T00:00:00Z",
  },
];

describe("resolveSourceLots", () => {
  it("reads purchase-backed lots from groups", () => {
    const lots = resolveSourceLots(utxos[0], groups, purchases);
    expect(lots).toHaveLength(1);
    expect(lots[0].purchaseId).toBe("p1");
    expect(lots[0].sats).toBe(500_000);
    expect(lots[0].acquiredAt).toBe("2024-01-10T00:00:00Z");
  });

  it("creates a $0 fallback lot when unassigned", () => {
    const bare: Utxo = {
      id: "x#0",
      txid: "x",
      vout: 0,
      amount_sats: 10_000,
      received_at: "2025-01-01T00:00:00Z",
    };
    const lots = resolveSourceLots(bare, [], []);
    expect(lots).toHaveLength(1);
    expect(lots[0].isFallback).toBe(true);
    expect(lots[0].basisUsdTotal).toBe(0);
  });
});

describe("applyNetworkFeesToLots", () => {
  it("reduces sats proportionally and preserves purchase prices", () => {
    const lots: TransferLot[] = [
      {
        purchaseId: "p1",
        sats: 500_000,
        priceUsdPerBtc: 45_000,
        acquiredAt: "2024-01-10T00:00:00Z",
        basisUsdTotal: null,
        isFallback: false,
      },
      {
        purchaseId: "p2",
        sats: 500_000,
        priceUsdPerBtc: 52_000,
        acquiredAt: "2024-06-15T00:00:00Z",
        basisUsdTotal: null,
        isFallback: false,
      },
    ];
    const { remaining, feeAllocations } = applyNetworkFeesToLots(lots, 1_200);
    const totalOut = remaining.reduce((s, l) => s + l.sats, 0);
    const totalFees = feeAllocations.reduce((s, a) => s + (a.fees_sats ?? 0), 0);
    expect(totalOut).toBe(998_800);
    expect(totalFees).toBe(1_200);
    expect(remaining.find((l) => l.purchaseId === "p1")?.priceUsdPerBtc).toBe(45_000);
    expect(remaining.find((l) => l.purchaseId === "p2")?.priceUsdPerBtc).toBe(52_000);
  });

  it("allocates a 99 sat fee across 100 one-sat lots without overdraw", () => {
    const lots = Array.from({ length: 100 }, (_, index): TransferLot => ({
      purchaseId: `p${index}`,
      sats: 1,
      priceUsdPerBtc: 1,
      acquiredAt: "2024-01-01T00:00:00Z",
      basisUsdTotal: null,
      isFallback: false,
    }));
    const result = applyNetworkFeesToLots(lots, 99);
    expect(result.remaining.reduce((sum, lot) => sum + lot.sats, 0)).toBe(1);
    expect(
      result.feeAllocations.reduce(
        (sum, allocation) => sum + (allocation.fees_sats ?? 0),
        0,
      ),
    ).toBe(99);
    expect(
      result.feeAllocations.every(
        (allocation) => (allocation.fees_sats ?? 0) <= 1,
      ),
    ).toBe(true);
  });
});

describe("buildTransferResult", () => {
  it("allows consolidating purchase-assigned pending UTXOs", () => {
    const pendingA: Utxo = {
      ...utxos[0],
      id: "pending#lot-a",
      txid: "pending",
    };
    const pendingB: Utxo = {
      ...utxos[1],
      id: "pending#lot-b",
      txid: "pending",
    };
    const result = buildTransferResult(
      [pendingA, pendingB],
      groups,
      purchases,
      {
        sourceUtxoIds: [pendingA.id, pendingB.id],
        networkFeesSats: 200,
        address: "bc1qccc",
        walletId: "cold",
        transferDate: "2025-03-01T00:00:00Z",
        label: "Consolidate",
      },
    );
    expect(result.destinationUtxo.amount_sats).toBe(999_800);
    expect(result.removedUtxoIds).toEqual([pendingA.id, pendingB.id]);
  });

  it("blocks an unfinalized transfer destination from another hop", () => {
    const first = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0"],
      networkFeesSats: 0,
      address: "bc1qfirst",
      walletId: "cold",
      transferDate: "2025-03-01T00:00:00Z",
    });
    expect(() =>
      buildTransferResult(
        first.nextUtxos,
        first.nextGroups,
        first.nextPurchases,
        {
          sourceUtxoIds: [first.destinationUtxo.id],
          networkFeesSats: 0,
          address: "bc1qnext",
          walletId: "cold",
          transferDate: "2025-03-02T00:00:00Z",
        },
        [],
        [first.transfer],
      ),
    ).toThrow(/cannot be transferred.*finalized/i);
  });

  it("sends a test amount and keeps leftover sats as change", () => {
    const source: Utxo = {
      ...utxos[0],
      amount_sats: 5_000_000,
    };
    const group: PurchaseGroup = {
      ...groups[0],
      allocations: [{ purchase_id: "p1", sats: 5_000_000, fees_sats: 0 }],
    };
    const result = buildTransferResult(
      [source],
      [group],
      purchases,
      {
        sourceUtxoIds: [source.id],
        networkFeesSats: 200,
        sendAmountSats: 10_000,
        address: "bc1qtest",
        changeAddress: "bc1qchange",
        walletId: "hot",
        transferDate: "2025-03-01T00:00:00Z",
        label: "Test send",
      },
      [{ id: "hot", name: "Hot wallet" }, { id: "cold", name: "Cold" }],
    );
    expect(result.destinationUtxo.amount_sats).toBe(10_000);
    expect(result.destinationUtxo.wallet_id).toBe("hot");
    expect(result.destinationUtxo.address).toBe("bc1qtest");
    expect(result.changeUtxo?.amount_sats).toBe(4_989_800);
    expect(result.changeUtxo?.wallet_id).toBe("cold");
    expect(result.changeUtxo?.address).toBe("bc1qchange");
    expect(result.changeUtxo?.label).toBe("Change");
    expect(() =>
      buildTransferResult(
        [source],
        [group],
        purchases,
        {
          sourceUtxoIds: [source.id],
          networkFeesSats: 200,
          sendAmountSats: 10_000,
          address: "bc1qtest",
          walletId: "hot",
          transferDate: "2025-03-01T00:00:00Z",
        },
        [{ id: "hot", name: "Hot wallet" }, { id: "cold", name: "Cold" }],
      ),
    ).toThrow(/Change address is required/);
    expect(result.nextUtxos).toHaveLength(1 + 1);
    expect(
      result.destinationUtxo.amount_sats +
        (result.changeUtxo?.amount_sats ?? 0) +
        result.transfer.network_fees_sats,
    ).toBe(5_000_000);
    expect(
      (result.transfer.change?.allocations.reduce(
        (sum, allocation) => sum + allocation.sats,
        0,
      ) ?? 0) +
        result.transfer.destination.allocations.reduce(
          (sum, allocation) => sum + allocation.sats,
          0,
        ),
    ).toBe(4_999_800);
  });

  it("consolidates two UTXOs with fees and preserves purchase ids", () => {
    const result = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0", "txidB#0"],
      networkFeesSats: 1_200,
      address: "bc1qccc",
      walletId: "cold",
      transferDate: "2025-03-01T00:00:00Z",
      label: "Consolidate",
    });

    expect(result.destinationUtxo.amount_sats).toBe(998_800);
    expect(result.destinationUtxo.fees_sats).toBe(1_200);
    expect(result.destinationUtxo.wallet_id).toBe("cold");
    expect(result.removedUtxoIds).toEqual(["txidA#0", "txidB#0"]);
    expect(result.nextUtxos).toHaveLength(1);
    expect(result.nextGroups.some((group) => group.id === "g1" || group.id === "g2"))
      .toBe(false);

    const destAlloc = result.transfer.destination.allocations;
    const purchaseIds = destAlloc.map((a) => a.purchase_id).sort();
    expect(purchaseIds).toEqual(["p1", "p2"]);
    expect(destAlloc.reduce((s, a) => s + a.sats, 0)).toBe(998_800);
    expect(destAlloc.reduce((s, a) => s + (a.fees_sats ?? 0), 0)).toBe(1_200);

    const byGroup = purchasesByGroupId(result.nextPurchases, result.nextGroups);
    const lots = buildTaxLotsForUtxo(result.destinationUtxo, byGroup);
    expect(lots.some((l) => l.purchaseId === "p1")).toBe(true);
    expect(lots.some((l) => l.purchaseId === "p2")).toBe(true);
    const p1 = lots.find((l) => l.purchaseId === "p1");
    expect(p1?.acquiredAt?.toISOString().startsWith("2024-01-10")).toBe(true);
  });

  it("snapshots source and destination wallet names across rename and deletion", () => {
    const walletsAtTransfer: Wallet[] = [
      { id: "cold", name: "Cold then" },
      { id: "hot", name: "Hot then" },
    ];
    const result = buildTransferResult(
      [utxos[0]],
      [groups[0]],
      [purchases[0]],
      {
        sourceUtxoIds: [utxos[0].id],
        networkFeesSats: 0,
        address: "bc1qhistory",
        walletId: "hot",
        transferDate: "2025-03-01T00:00:00Z",
      },
      walletsAtTransfer,
    );
    expect(result.transfer.sources[0]).toMatchObject({
      wallet_id: "cold",
      wallet_name: "Cold then",
    });
    expect(result.transfer.destination).toMatchObject({
      wallet_id: "hot",
      wallet_name: "Hot then",
    });

    const renamed: Wallet[] = [{ id: "hot", name: "Hot now" }];
    expect(walletDisplayName(result.destinationUtxo.wallet_id, renamed)).toBe(
      "Hot now",
    );
    expect(
      transferWalletDisplayName(
        result.transfer.sources[0].wallet_id,
        result.transfer.sources[0].wallet_name,
        [],
      ),
    ).toBe("Cold then");
    expect(
      transferWalletDisplayName(
        result.transfer.destination.wallet_id,
        result.transfer.destination.wallet_name,
        renamed,
      ),
    ).toBe("Hot then");
  });

  it("rejects an archived destination wallet", () => {
    expect(() =>
      buildTransferResult(
        [utxos[0]],
        [groups[0]],
        [purchases[0]],
        {
          sourceUtxoIds: [utxos[0].id],
          networkFeesSats: 0,
          address: "bc1qarchived",
          walletId: "archived",
          transferDate: "2025-03-01T00:00:00Z",
        },
        [
          {
            id: "archived",
            name: "Old wallet",
            archived_at: "2025-01-01T00:00:00Z",
          },
        ],
      ),
    ).toThrow(/Archived wallets/);
  });

  it("rejects duplicate active group ownership before any transfer", () => {
    const duplicate = { ...utxos[1], group_id: "g1" };
    expect(() =>
      buildTransferResult([utxos[0], duplicate], groups, purchases, {
        sourceUtxoIds: [utxos[0].id],
        networkFeesSats: 0,
        address: "bc1qdest",
        walletId: "cold",
        transferDate: "2025-01-01T00:00:00Z",
      }),
    ).toThrow(/Corrupt active ownership/);
  });

  it("rejects a selected source whose group is also owned by an unselected source", () => {
    const shared = { ...utxos[1], group_id: "g1" };
    expect(() =>
      buildTransferResult([utxos[0], shared], groups, purchases, {
        sourceUtxoIds: [utxos[0].id],
        networkFeesSats: 0,
        address: "bc1qdest",
        walletId: "cold",
        transferDate: "2025-01-01T00:00:00Z",
      }),
    ).toThrow(/owned by both/);
  });

  it("moves active ownership while keeping a partial purchase assignable", () => {
    const partialPurchase = { ...purchases[0], btc_amount_sats: 1_000 };
    const partialGroup: PurchaseGroup = {
      id: "partial",
      name: "Partial",
      purchase_ids: ["p1"],
      allocations: [{ purchase_id: "p1", sats: 400, fees_sats: 0 }],
    };
    const partialUtxo = {
      ...utxos[0],
      amount_sats: 400,
      group_id: partialGroup.id,
    };
    const first = buildTransferResult(
      [partialUtxo],
      [partialGroup],
      [partialPurchase],
      {
        sourceUtxoIds: [partialUtxo.id],
        networkFeesSats: 0,
        address: "bc1qhop1",
        walletId: "cold",
        transferDate: "2025-01-01T00:00:00Z",
        destinationTxid: "11".repeat(32),
        destinationVout: 0,
      },
    );
    expect(first.nextGroups.some((group) => group.id === partialGroup.id)).toBe(false);
    expect(unassignedSatsForPurchase(first.nextPurchases[0], first.nextGroups)).toBe(600);

    const second = buildTransferResult(
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      {
        sourceUtxoIds: [first.destinationUtxo.id],
        networkFeesSats: 0,
        address: "bc1qhop2",
        walletId: "cold",
        transferDate: "2025-02-01T00:00:00Z",
      },
    );
    expect(unassignedSatsForPurchase(second.nextPurchases[0], second.nextGroups)).toBe(600);
    expect(second.nextGroups).toHaveLength(1);

    const reversed = reverseTransfer(
      second.transfer,
      second.nextUtxos,
      second.nextGroups,
      second.nextPurchases,
      [first.transfer, second.transfer],
      [],
    );
    expect(reversed.nextGroups).toContainEqual(first.destinationGroup);
    expect(unassignedSatsForPurchase(reversed.nextPurchases[0], reversed.nextGroups)).toBe(600);
  });

  it("preserves mixed purchase and fallback lots through two hops", () => {
    const fallback: Utxo = {
      id: "manual#0",
      txid: "manual",
      vout: 0,
      amount_sats: 100,
      wallet_id: "cold",
      address: "bc1qmanual",
      cost_basis_usd: 25_000,
      received_at: "2023-03-04T00:00:00Z",
    };
    const first = buildTransferResult(
      [utxos[0], fallback],
      [groups[0]],
      [purchases[0]],
      {
        sourceUtxoIds: [utxos[0].id, fallback.id],
        networkFeesSats: 0,
        address: "bc1qmixed",
        walletId: "cold",
        transferDate: "2025-01-01T00:00:00Z",
        destinationTxid: "22".repeat(32),
        destinationVout: 0,
      },
    );
    const second = buildTransferResult(
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      {
        sourceUtxoIds: [first.destinationUtxo.id],
        networkFeesSats: 0,
        address: "bc1qmixed2",
        walletId: "cold",
        transferDate: "2025-02-01T00:00:00Z",
      },
    );
    const fallbackLot = second.transfer.destination.allocations.find(
      (allocation) => allocation.purchase_id === null,
    );
    expect(fallbackLot).toMatchObject({
      acquired_at: "2023-03-04T00:00:00Z",
      sats: 100,
      is_fallback: true,
    });
    expect(fallbackLot?.basis_usd_total).toBeCloseTo(0.025);
    expect(
      second.destinationGroup.allocations?.some(
        (allocation) => allocation.purchase_id === null,
      ),
    ).toBe(true);
  });

  it("preserves distinct all-fallback dates and bases through two hops", () => {
    const manual = [
      {
        id: "manual-a#0",
        txid: "manual-a",
        vout: 0,
        amount_sats: 100,
        received_at: "2021-01-02T00:00:00Z",
        cost_basis_usd: 10_000,
      },
      {
        id: "manual-b#0",
        txid: "manual-b",
        vout: 0,
        amount_sats: 200,
        received_at: "2022-02-03T00:00:00Z",
        cost_basis_usd: 20_000,
      },
    ];
    const first = buildTransferResult(manual, [], [], {
      sourceUtxoIds: manual.map((utxo) => utxo.id),
      networkFeesSats: 0,
      address: "bc1qfallback1",
      walletId: "cold",
      transferDate: "2025-01-01T00:00:00Z",
      destinationTxid: "33".repeat(32),
      destinationVout: 0,
    });
    const second = buildTransferResult(
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      {
        sourceUtxoIds: [first.destinationUtxo.id],
        networkFeesSats: 0,
        address: "bc1qfallback2",
        walletId: "cold",
        transferDate: "2025-02-01T00:00:00Z",
      },
    );
    const fallback = second.transfer.destination.allocations
      .filter((allocation) => allocation.purchase_id === null)
      .sort((a, b) => (a.acquired_at ?? "").localeCompare(b.acquired_at ?? ""));
    expect(fallback.map((allocation) => allocation.acquired_at)).toEqual([
      "2021-01-02T00:00:00Z",
      "2022-02-03T00:00:00Z",
    ]);
    expect(fallback[0].basis_usd_total).toBeCloseTo(0.01);
    expect(fallback[1].basis_usd_total).toBeCloseTo(0.04);
  });

  it("round-trips reverse when destination is still active", () => {
    const applied = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0", "txidB#0"],
      networkFeesSats: 500,
      address: "bc1qccc",
      walletId: "hot",
      transferDate: "2025-03-01T00:00:00Z",
    });

    const transfers = [applied.transfer];
    const guard = canReverseTransfer(
      applied.transfer,
      applied.nextUtxos,
      transfers,
      [],
    );
    expect(guard.ok).toBe(true);

    const reversed = reverseTransfer(
      applied.transfer,
      applied.nextUtxos,
      applied.nextGroups,
      applied.nextPurchases,
      transfers,
      [],
    );
    expect(reversed.nextUtxos.map((u) => u.id).sort()).toEqual([
      "txidA#0",
      "txidB#0",
    ]);
    expect(reversed.nextTransfers).toHaveLength(0);
    expect(
      reversed.nextGroups.some((g) => g.id === applied.destinationGroup.id),
    ).toBe(false);
  });

  it("reconciles an intent idempotently after a partial projection publish", () => {
    const applied = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0"],
      networkFeesSats: 100,
      address: "bc1qrecover",
      walletId: "cold",
      transferDate: "2025-03-01T00:00:00Z",
    });
    const intent = { ...applied.transfer, status: "intent" as const };
    const recovered = reconcileTransferProjection(
      intent,
      applied.nextUtxos,
      groups,
      purchases,
    );
    expect(recovered.nextUtxos).toEqual(applied.nextUtxos);
    expect(recovered.nextGroups).toEqual(applied.nextGroups);
    expect(recovered.transfer.status).toBe("committed");
    expect(
      reconcileTransferProjection(
        recovered.transfer,
        recovered.nextUtxos,
        recovered.nextGroups,
        recovered.nextPurchases,
      ).nextGroups,
    ).toEqual(recovered.nextGroups);
  });
});

describe("mergeLots", () => {
  it("merges same purchase ids", () => {
    const merged = mergeLots([
      {
        purchaseId: "p1",
        sats: 100,
        priceUsdPerBtc: 40_000,
        acquiredAt: "a",
        basisUsdTotal: null,
        isFallback: false,
      },
      {
        purchaseId: "p1",
        sats: 50,
        priceUsdPerBtc: 40_000,
        acquiredAt: "a",
        basisUsdTotal: null,
        isFallback: false,
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sats).toBe(150);
  });
});

describe("previewTransferLots", () => {
  it("matches build destination amount", () => {
    const preview = previewTransferLots(
      utxos,
      groups,
      purchases,
      ["txidA#0", "txidB#0"],
      1_200,
    );
    expect(preview.destinationSats).toBe(998_800);
    expect(preview.lotsOut.reduce((s, l) => s + l.sats, 0)).toBe(998_800);
  });
});
